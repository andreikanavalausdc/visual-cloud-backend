import { z } from 'zod';

import { stateMachineArn } from '../../../apps/runs/src/configs/schema.config';
import type { Operation } from '../../../apps/runs/src/domain/run/contracts/operation.types';
import { operation, operationReference } from '../../../apps/runs/src/domain/run/contracts/operation.types';
import { runStatus } from '../../../apps/runs/src/domain/run/contracts/run-status.types';
import { workflowGraph } from '../../../apps/runs/src/domain/run/contracts/source-snapshots';
import {
  predictedCostPattern,
  runtimeEnvironment,
} from '../../../apps/runs/src/domain/selection/contracts/selection.types';
import { httpOrigin } from '../../../libs/shared/src/configs/env-schema';
import { credentialsSchema, publicUserSchema } from '../../../libs/shared/src/contracts/users.contract';
import type { Fixture, Mode, Plan } from './study-protocol';
import { modeDefinition } from './study-protocol';

export const researchEnvironment = z.object({
  APP_ORIGIN: httpOrigin,
  AUTH_ORIGIN: httpOrigin,
  WORKFLOWS_ORIGIN: httpOrigin,
  UPLOADS_ORIGIN: httpOrigin,
  RESEARCH_RUNS_ORIGIN: httpOrigin,
  AWS_STATE_MACHINE_ARN: stateMachineArn,
  RESEARCH_EMAIL: credentialsSchema.shape.email,
  RESEARCH_PASSWORD: credentialsSchema.shape.password,
});
type ResearchEnvironment = z.infer<typeof researchEnvironment>;

const published = z.object({ version: z.object({ id: z.uuid() }), graph: workflowGraph });
const catalog = z.object({
  items: z
    .object({
      id: z.uuid(),
      input_kind: z.enum(['CSV', 'IMAGE']),
      code: operationReference.shape.code,
      version: z.literal(1),
    })
    .array(),
});
const id = z.object({ id: z.uuid() });
const launch = z.looseObject({ run_id: z.uuid() });
export const forecastEvidence = z.looseObject({
  id: z.uuid(),
  policy_version_id: z.uuid(),
  cost_model_id: z.uuid(),
  alternatives: z
    .looseObject({ priority: z.string(), launch_allowed: z.boolean(), blocking_reason: z.string().nullable() })
    .array(),
});
const runFile = z.looseObject({ upload: id, source_attempt_id: z.uuid().optional() });
export const runEvidence = z.looseObject({
  run: z.looseObject({ id: z.uuid(), status: runStatus, policy_version_id: z.uuid().nullable() }),
  nodes: z.looseObject({ node_id: z.uuid() }).array(),
  results: runFile.array(),
  intermediate_files: runFile.array().optional(),
  workflow: z.object({ version: id, graph: workflowGraph }).optional(),
  measurements: z
    .looseObject({
      end_to_end_ms: z.int().nonnegative().nullable(),
      modeled_cost: z.string().regex(predictedCostPattern).nullable(),
      cost_model: z.looseObject({ id: z.uuid(), version: z.int(), currency: z.string() }).nullable(),
    })
    .nullable(),
});
export type RunEvidence = z.infer<typeof runEvidence>;

const upload = z.looseObject({
  id: z.uuid(),
  size_bytes: z.int().positive(),
  width: z.int().positive().optional(),
  height: z.int().positive().optional(),
  image_format: z.enum(['PNG', 'JPEG']).optional(),
});
export const nodeEvidence = z.looseObject({
  node_id: z.uuid(),
  operation,
  decisions: z
    .looseObject({
      id: z.uuid(),
      policy_version: z.looseObject({ id: z.uuid() }),
      selected_candidate_id: z.uuid().nullable(),
      is_fallback: z.boolean(),
      candidates: z
        .looseObject({
          id: z.uuid(),
          runtime_configuration: z.looseObject({ id: z.uuid(), environment: runtimeEnvironment }),
        })
        .array(),
    })
    .array(),
  attempts: z
    .looseObject({
      id: z.uuid(),
      status: z.string(),
      selection_decision_id: z.uuid().nullable(),
      queued_at: z.iso.datetime(),
      finished_at: z.iso.datetime().nullable(),
      input: upload,
      output: upload.nullable(),
      measurements: z.looseObject({ processing_ms: z.int().nonnegative().nullable() }).nullable(),
    })
    .array(),
});
export type NodeEvidence = z.infer<typeof nodeEvidence>;

export class ResearchHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    path: string,
  ) {
    super(`${path}: HTTP ${status} ${code}`);
  }
}

async function request(origin: string, path: string, options: RequestInit): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(origin + '/api/v1/' + path, {
      ...options,
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new Error(path + ': HTTP request failed or timed out');
  }
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    const error = z.object({ error: z.object({ code: z.string().regex(/^[A-Z_0-9]+$/) }) }).safeParse(body);
    throw new ResearchHttpError(response.status, error.success ? error.data.error.code : 'HTTP_ERROR', path);
  }
  return response;
}

async function json<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  const body: unknown = await response.json();
  return schema.parse(body);
}

export class ResearchClient {
  private readonly headers: { Cookie: string; Origin: string };

  private constructor(
    private readonly settings: ResearchEnvironment,
    readonly ownerId: string,
    cookie: string,
    readonly supportsImages: boolean,
  ) {
    this.headers = { Cookie: cookie, Origin: settings.APP_ORIGIN };
  }

  static async connect(settings: ResearchEnvironment): Promise<ResearchClient> {
    const response = await request(settings.AUTH_ORIGIN, 'auth/login', {
      method: 'POST',
      headers: { Origin: settings.APP_ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: settings.RESEARCH_EMAIL, password: settings.RESEARCH_PASSWORD }),
    });
    const { user, capabilities } = await json(
      response,
      z.object({
        user: publicUserSchema,
        capabilities: z.object({ supported_input_kinds: z.string().array() }).optional(),
      }),
    );
    const cookie = response.headers
      .getSetCookie()
      .map((entry) => entry.split(';')[0])
      .find((entry) => entry && /^(?:__Host-)?vcp_session=[A-Za-z0-9_-]{43}$/.test(entry));
    if (!cookie) {
      throw new Error('Auth did not return a usable session cookie');
    }
    return new ResearchClient(
      settings,
      user.id,
      cookie,
      capabilities?.supported_input_kinds.includes('IMAGE') ?? false,
    );
  }

  async publishWorkflow(
    planId: string,
    operations: Operation[],
    kind: 'CSV' | 'IMAGE',
  ): Promise<{ workflowVersionId: string; operations: Plan['operations'] }> {
    const { items } = await json(
      await this.get(this.settings.WORKFLOWS_ORIGIN, 'operations?input_kind=' + kind),
      catalog,
    );
    const selected = operations.map((step) => {
      const item = items.find(
        ({ code, version, input_kind }) => input_kind === kind && code === step.code && version === step.version,
      );
      if (!item) {
        throw new Error('Operation version is missing: ' + step.code);
      }
      return { id: item.id, ...step };
    });
    const nodes = selected.map(({ code, id, parameters }, index) => ({
      client_id: code,
      operation_version_id: id,
      title: code,
      parameters,
      position_x: index * 200,
      position_y: 0,
    }));
    const edges = nodes.slice(0, -1).map(({ client_id }, index) => ({
      source_client_id: client_id,
      target_client_id: nodes[index + 1]?.client_id,
    }));
    const saved = await json(
      await this.post(this.settings.WORKFLOWS_ORIGIN, 'workflows', {
        name: (kind === 'IMAGE' ? 'BE-12 IMAGE ' : 'BE-11 CSV ') + planId,
        request_key: planId,
        graph: { nodes, edges },
      }),
      published,
    );
    return { workflowVersionId: saved.version.id, operations: selected };
  }

  async uploadFixture(fixtureId: string, content: string | Buffer, requestKey: string): Promise<string> {
    const body = new FormData();
    body.set('upload_request_key', requestKey);
    if (typeof content === 'string') body.set('file', new Blob([content], { type: 'text/csv' }), fixtureId + '.csv');
    else body.set('file', new Blob([Buffer.from(content)], { type: 'image/png' }), fixtureId + '.png');
    const response = await request(this.settings.UPLOADS_ORIGIN, 'uploads', {
      method: 'POST',
      headers: this.headers,
      body,
    });
    return (await json(response, id)).id;
  }

  async forecast(workflowVersionId: string, uploadId: string): Promise<z.infer<typeof forecastEvidence>> {
    return json(
      await this.post(this.settings.RESEARCH_RUNS_ORIGIN, `workflow-versions/${workflowVersionId}/forecasts`, {
        input_upload_id: uploadId,
      }),
      forecastEvidence,
    );
  }

  async submit(params: {
    plan: Plan;
    fixture: Fixture;
    mode: Mode;
    requestKey: string;
    forecastId: string;
  }): Promise<string> {
    const { plan, fixture, mode, requestKey, forecastId } = params;
    const response = await this.post(this.settings.RESEARCH_RUNS_ORIGIN, 'runs', {
      workflow_version_id: plan.workflowVersionId,
      input_upload_id: fixture.uploadId,
      priority: modeDefinition[mode].priority,
      request_key: requestKey,
      forecast_id: forecastId,
    });
    return (await json(response, launch)).run_id;
  }

  async snapshot(runId: string): Promise<RunEvidence> {
    return json(await this.get(this.settings.RESEARCH_RUNS_ORIGIN, 'runs/' + runId), runEvidence);
  }

  async node(runId: string, nodeId: string): Promise<NodeEvidence> {
    return json(await this.get(this.settings.RESEARCH_RUNS_ORIGIN, `runs/${runId}/nodes/${nodeId}`), nodeEvidence);
  }

  async download(uploadId: string): Promise<Buffer> {
    return Buffer.from(
      await (await this.get(this.settings.UPLOADS_ORIGIN, `uploads/${uploadId}/download`)).arrayBuffer(),
    );
  }

  private get(origin: string, path: string): Promise<Response> {
    return request(origin, path, { headers: this.headers });
  }

  private post(origin: string, path: string, body: object): Promise<Response> {
    return request(origin, path, {
      method: 'POST',
      headers: { ...this.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }
}

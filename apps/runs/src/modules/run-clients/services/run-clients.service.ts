import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';

import { RequestError } from '../../../../../../libs/bootstrap/src/http';
import type { RunsEnvironment } from '../../../configs/schema.config';
import { RUNS_SETTINGS } from '../../../configs/schema.config';
import type { DispatchableAttempt } from '../../../domain/run/contracts/attempt-dispatch.types';
import type {
  ClaimedAttempt,
  CompletedAttempt,
  PublishedWorkflow,
  SessionCredentials,
  UploadSnapshot,
} from '../../../domain/run/contracts/run.types';
import { attemptErrorCode, operation, uploadSnapshot, workflowGraph } from '../../../domain/run/contracts/run.types';
import { RunUnavailableError } from '../../../domain/run/exceptions/run.error';
import { mapAttemptJobSourceToDispatch } from '../../../domain/run/helpers/map-attempt-job-source-to-dispatch.helper';
import { StepFunctionsService } from './step-functions.service';

const versionResponse = z.object({
  id: z.uuid(),
  workflow_id: z.uuid(),
  version: z.int().positive(),
  graph: workflowGraph,
  operations: z.array(
    operation.pick({ code: true, version: true }).extend({ id: z.uuid(), input_kind: z.literal('CSV') }),
  ),
});
const workflowResponse = z.object({ id: z.uuid(), name: z.string() });
const resultEnvelope = { attempt_id: z.uuid(), contract_version: z.literal(1) };
const attemptResult = z.discriminatedUnion('outcome', [
  z.object({ ...resultEnvelope, outcome: z.literal('SUCCEEDED'), output: z.object({ upload_id: z.uuid() }) }),
  z.object({ ...resultEnvelope, outcome: z.literal('FAILED'), error: z.object({ code: attemptErrorCode }) }),
]);

const safeErrors: Record<z.infer<typeof attemptErrorCode>, string> = {
  INPUT_CSV_INVALID: 'Input CSV is invalid',
  INPUT_COLUMN_MISSING: 'Required column is missing',
  INPUT_NUMBER_INVALID: 'Filter column must contain a finite decimal number',
  INPUT_COLUMN_CONFLICT: 'Target column already exists',
  INPUT_UNAVAILABLE: 'Attempt input is unavailable',
  OUTPUT_INVALID: 'Output CSV could not be accepted',
};

const awsEnvironmentFailure: CompletedAttempt = {
  outcome: 'FAILED',
  code: 'EXECUTOR_ENVIRONMENT_FAILED',
  message: 'The selected AWS environment could not complete the attempt',
};

function classifyDispatchRejection(status: number): CompletedAttempt {
  if (status === 413) {
    return { outcome: 'FAILED', code: 'EXECUTOR_JOB_TOO_LARGE', message: 'Job exceeds the local executor size limit' };
  }
  if (status === 401 || status === 403 || status === 404 || status === 405) {
    return {
      outcome: 'FAILED',
      code: 'EXECUTOR_CONFIGURATION_ERROR',
      message: 'Local executor endpoint or credentials are invalid',
    };
  }
  return { outcome: 'FAILED', code: 'EXECUTOR_JOB_REJECTED', message: 'Local executor rejected the job' };
}

async function readJson<T>(url: string, schema: z.ZodType<T>, options: RequestInit): Promise<T | null> {
  try {
    const response = await fetch(url, { ...options, redirect: 'error' });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 404 || response.status === 410) {
        return null;
      }
      throw new Error('Unexpected upstream status ' + response.status);
    }
    const payload: unknown = await response.json();
    return schema.parse(payload);
  } catch (error) {
    throw new RequestError('SERVICE_UNAVAILABLE', { cause: error });
  }
}

@Injectable()
export class RunClients {
  constructor(
    @Inject(RUNS_SETTINGS) private readonly settings: RunsEnvironment,
    private readonly stepFunctions: StepFunctionsService,
  ) {}

  async readWorkflow(id: string, session: SessionCredentials): Promise<PublishedWorkflow> {
    const base = this.settings.WORKFLOWS_ORIGIN + '/api/v1';
    const headers = { Cookie: session.cookieName + '=' + session.token };
    const version = await readJson(base + '/workflow-versions/' + id, versionResponse, {
      headers,
      signal: AbortSignal.timeout(3000),
    });
    if (!version || version.id !== id) {
      throw new RunUnavailableError();
    }
    const workflow = await readJson(base + '/workflows/' + version.workflow_id, workflowResponse, {
      headers,
      signal: AbortSignal.timeout(3000),
    });
    if (!workflow || workflow.id !== version.workflow_id) {
      throw new RunUnavailableError();
    }
    return {
      snapshot: {
        id: workflow.id,
        name: workflow.name,
        version: { id: version.id, version: version.version },
        graph: version.graph,
      },
      operations: version.operations.map(({ id, code, version }) => ({ id, code, version })),
    };
  }

  async readRunInput(params: { ownerId: string; inputUploadId: string }): Promise<UploadSnapshot> {
    const input = await this.readUpload('/uploads/' + params.inputUploadId + '/run-input', params.ownerId);
    if (!input || input.id !== params.inputUploadId) {
      throw new RunUnavailableError();
    }
    return input;
  }

  async executeAttempt(attempt: DispatchableAttempt): Promise<CompletedAttempt | null> {
    if (attempt.stateMachineArn) {
      return this.executeAwsAttempt(attempt, attempt.stateMachineArn);
    }
    if (attempt.wasClaimed) {
      const registered = await this.readAttemptOutput(attempt);
      if (registered) {
        return { outcome: 'SUCCEEDED', output: registered };
      }
    }
    return this.executeLocalAttempt(attempt);
  }

  private async executeAwsAttempt(
    attempt: DispatchableAttempt,
    stateMachineArn: string,
  ): Promise<CompletedAttempt | null> {
    const deadline = attempt.awsDeadline.getTime();
    const beforeDeadline = (): boolean => Date.now() < deadline;
    // A failed recovery probe must not block Step Functions polling or deadline handling.
    const registered = attempt.wasClaimed ? await this.readAttemptOutput(attempt).catch(() => null) : null;
    if (registered) {
      return { outcome: 'SUCCEEDED', output: registered };
    }
    if (!attempt.runtimeEnvironment || !beforeDeadline()) {
      return awsEnvironmentFailure;
    }
    const execution = await this.stepFunctions
      .getOrStartExecution({
        attemptId: attempt.id,
        stateMachineArn,
        environment: attempt.runtimeEnvironment,
        deadline,
      })
      .catch((error: unknown) => {
        if (beforeDeadline()) {
          throw error;
        }
        return null;
      });
    if (!execution) {
      return awsEnvironmentFailure;
    }
    if (execution.status === 'PENDING') {
      return beforeDeadline() ? null : awsEnvironmentFailure;
    }
    const output = await this.readAttemptOutput(attempt).catch((error: unknown) => {
      if (beforeDeadline()) {
        throw error;
      }
      return null;
    });
    if (output) {
      return { outcome: 'SUCCEEDED', output };
    }
    if (execution.status === 'FAILED') {
      return awsEnvironmentFailure;
    }
    try {
      const payload: unknown = JSON.parse(execution.output);
      const result = attemptResult.safeParse(payload);
      if (result.success && result.data.attempt_id === attempt.id && result.data.outcome === 'FAILED') {
        const code = result.data.error.code;
        return { outcome: 'FAILED', code, message: safeErrors[code] };
      }
    } catch {
      // Step Functions returned an unreadable result.
    }
    return awsEnvironmentFailure;
  }

  private async executeLocalAttempt(attempt: ClaimedAttempt): Promise<CompletedAttempt> {
    const response = await fetch(this.settings.LOCAL_EXECUTOR_ORIGIN + '/internal/v1/attempts', {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: 'Bearer ' + this.settings.LOCAL_EXECUTOR_TOKEN,
        'Content-Type': 'application/json',
      },
      signal: AbortSignal.timeout(12_000),
      body: JSON.stringify(mapAttemptJobSourceToDispatch(attempt)),
    });
    if (!response.ok) {
      await response.body?.cancel();
      const { status } = response;
      if (status >= 400 && status < 500 && status !== 408 && status !== 425 && status !== 429) {
        return classifyDispatchRejection(status);
      }
      throw new Error('Temporary local executor response ' + status);
    }

    const payload: unknown = await response.json();
    const result = attemptResult.parse(payload);
    if (result.attempt_id !== attempt.id) {
      throw new Error('Unexpected local attempt result');
    }
    if (result.outcome === 'FAILED') {
      return { outcome: 'FAILED', code: result.error.code, message: safeErrors[result.error.code] };
    }

    const output = await this.readAttemptOutput(attempt);
    if (!output || output.id !== result.output.upload_id) {
      throw new Error('Attempt output registration could not be verified');
    }
    return { outcome: 'SUCCEEDED', output };
  }

  private readAttemptOutput(attempt: ClaimedAttempt): Promise<UploadSnapshot | null> {
    return this.readUpload('/attempts/' + attempt.id + '/output', attempt.ownerId);
  }

  private readUpload(path: string, ownerId: string): Promise<UploadSnapshot | null> {
    return readJson(this.settings.UPLOADS_ORIGIN + '/internal/v1' + path + '?owner_id=' + ownerId, uploadSnapshot, {
      headers: { Authorization: 'Bearer ' + this.settings.UPLOADS_INTERNAL_TOKEN },
      signal: AbortSignal.timeout(3000),
    });
  }
}

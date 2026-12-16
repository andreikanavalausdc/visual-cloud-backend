import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';

import type { RunsEnvironment } from '../../../configs/schema.config';
import { RUNS_SETTINGS } from '../../../configs/schema.config';
import { operation } from '../../../domain/run/contracts/operation.types';
import type { SessionCredentials } from '../../../domain/run/contracts/params/run.params';
import type { PublishedWorkflow } from '../../../domain/run/contracts/source-snapshots';
import { workflowGraph } from '../../../domain/run/contracts/source-snapshots';
import { RunUnavailableError } from '../../../domain/run/exceptions/run.error';
import { readJson } from '../helpers/read-run-dependency-json.helper';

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

@Injectable()
export class WorkflowsClient {
  constructor(@Inject(RUNS_SETTINGS) private readonly settings: RunsEnvironment) {}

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
}

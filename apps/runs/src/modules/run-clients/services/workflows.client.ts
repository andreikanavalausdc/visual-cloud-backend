import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';

import type { RunsEnvironment } from '../../../configs/schema.config';
import { RUNS_SETTINGS } from '../../../configs/schema.config';
import type { SessionCredentials } from '../../../domain/run/contracts/params/run.params';
import type { PublishedWorkflow } from '../../../domain/run/contracts/source-snapshots';
import { publishedOperation, workflowGraph } from '../../../domain/run/contracts/source-snapshots';
import { RunUnavailableError } from '../../../domain/run/exceptions/run.error';
import { readJson } from '../helpers/read-run-dependency-json.helper';

const versionResponse = z.object({
  id: z.uuid(),
  workflow_id: z.uuid(),
  version: z.int().positive(),
  graph: workflowGraph,
  operations: publishedOperation.array(),
});
const workflowResponse = z.object({ id: z.uuid(), name: z.string(), archived_at: z.iso.datetime().nullable() });

@Injectable()
export class WorkflowsClient {
  constructor(@Inject(RUNS_SETTINGS) private readonly settings: RunsEnvironment) {}

  // Owner metadata remains readable after archival, including for a workflow with no runs.
  async readMetadata(id: string, session: SessionCredentials): Promise<z.infer<typeof workflowResponse>> {
    const workflow = await readJson(this.settings.WORKFLOWS_ORIGIN + '/api/v1/workflows/' + id, workflowResponse, {
      headers: { Cookie: session.cookieName + '=' + session.token },
      signal: AbortSignal.timeout(3000),
    });
    if (!workflow || workflow.id !== id) throw new RunUnavailableError();
    return workflow;
  }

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
    const workflow = await this.readMetadata(version.workflow_id, session);
    if (workflow.archived_at !== null) {
      throw new RunUnavailableError();
    }
    return {
      snapshot: {
        id: workflow.id,
        name: workflow.name,
        version: { id: version.id, version: version.version },
        graph: version.graph,
      },
      operations: version.operations,
    };
  }
}

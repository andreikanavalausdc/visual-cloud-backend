import { Injectable } from '@nestjs/common';

import { RunClients } from '../../../modules/run-clients/services/run-clients.service';
import type {
  AcceptedRun,
  CreateRunInput,
  CreateRunSnapshot,
  PublishedWorkflow,
  RunParams,
  RunRequestParams,
  RunSnapshot,
  SessionCredentials,
} from '../contracts/run.types';
import { RunRequestKeyConflictError, RunUnavailableError } from '../exceptions/run.error';
import { RunsRepository } from '../repositories/runs.repository';

function matchRequest(run: AcceptedRun, input: CreateRunInput): void {
  if (run.inputUploadId !== input.inputUploadId || run.priority !== input.priority) {
    throw new RunRequestKeyConflictError();
  }
}

function executionOrder(workflow: PublishedWorkflow): CreateRunSnapshot['steps'] {
  const { nodes, edges } = workflow.snapshot.graph;
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const operations = new Map(workflow.operations.map((item) => [item.id, item]));
  const following = new Map(edges.map((edge) => [edge.source_node_id, edge.target_node_id]));
  const incoming = new Set(edges.map((edge) => edge.target_node_id));
  const roots = nodes.filter((node) => !incoming.has(node.id));
  const steps: CreateRunSnapshot['steps'] = [];
  let nodeId = roots[0]?.id;

  while (nodeId !== undefined && steps.length < nodes.length) {
    const node = byId.get(nodeId);
    const operation = node && operations.get(node.operation_version_id);
    if (!node || !operation) {
      throw new RunUnavailableError();
    }
    steps.push({
      nodeId,
      operation: { code: operation.code, version: operation.version, parameters: node.parameters },
    });
    nodeId = following.get(nodeId);
  }
  if (
    roots.length !== 1 ||
    edges.length !== nodes.length - 1 ||
    nodeId !== undefined ||
    steps.length !== nodes.length
  ) {
    throw new RunUnavailableError();
  }
  return steps;
}

@Injectable()
export class RunsService {
  constructor(
    private readonly repository: RunsRepository,
    private readonly clients: RunClients,
  ) {}

  async create(input: CreateRunInput, session: SessionCredentials): Promise<{ run: AcceptedRun; created: boolean }> {
    const recorded = await this.repository.findByRequest(input);
    if (recorded) {
      matchRequest(recorded, input);
      return { run: recorded, created: false };
    }

    const [workflow, upload] = await Promise.all([
      this.clients.readWorkflow(input.workflowVersionId, session),
      this.clients.readRunInput(input),
    ]);
    const result = await this.repository.create(input, {
      workflow: workflow.snapshot,
      input: upload,
      steps: executionOrder(workflow),
    });
    matchRequest(result.run, input);
    return result;
  }

  async getByRequest(params: RunRequestParams): Promise<AcceptedRun> {
    const run = await this.repository.findByRequest(params);
    if (!run) {
      throw new RunUnavailableError();
    }
    return run;
  }

  async getSnapshot(params: RunParams): Promise<RunSnapshot> {
    const snapshot = await this.repository.getSnapshot(params);
    if (!snapshot) {
      throw new RunUnavailableError();
    }
    return snapshot;
  }
}

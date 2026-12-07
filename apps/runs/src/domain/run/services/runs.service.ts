import { Inject, Injectable } from '@nestjs/common';

import type { RunsEnvironment } from '../../../configs/schema.config';
import { RUNS_SETTINGS } from '../../../configs/schema.config';
import { RunClients } from '../../../modules/run-clients/services/run-clients.service';
import type { ForecastSet, RuntimeEnvironment } from '../../selection/contracts/selection.types';
import { SelectionService } from '../../selection/services/selection.service';
import type { AttemptJobSource, ClaimAwsAttemptInput } from '../contracts/attempt-dispatch.types';
import type {
  AcceptedRun,
  CreateRunInput,
  CreateRunSnapshot,
  PublishedWorkflow,
  RunEventsParams,
  RunParams,
  RunRequestParams,
  RunSnapshot,
  SessionCredentials,
} from '../contracts/run.types';
import type { RecordAttemptObservationInput } from '../contracts/run-measurements.types';
import type { RunNode, RunNodeParams } from '../contracts/run-node.types';
import { RunRequestKeyConflictError, RunUnavailableError } from '../exceptions/run.error';
import { RunsRepository } from '../repositories/runs.repository';

function matchRequest(run: AcceptedRun, input: CreateRunInput): void {
  if (
    run.inputUploadId !== input.inputUploadId ||
    run.priority !== input.priority ||
    run.forecastId !== (input.forecastId ?? null)
  ) {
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
    private readonly selection: SelectionService,
    @Inject(RUNS_SETTINGS) private readonly settings: RunsEnvironment,
  ) {}

  claimAwsAttempt(input: ClaimAwsAttemptInput): Promise<AttemptJobSource | null> {
    return this.repository.claimAwsAttempt(input);
  }

  recordExecutorObservation(
    params: { attemptId: string; environment: RuntimeEnvironment },
    input: RecordAttemptObservationInput,
  ): Promise<boolean> {
    return this.repository.recordAttemptObservation(params, input);
  }

  async forecast(
    params: Pick<CreateRunInput, 'ownerId' | 'workflowVersionId' | 'inputUploadId'>,
    session: SessionCredentials,
  ): Promise<ForecastSet> {
    const [workflow, upload] = await Promise.all([
      this.clients.readWorkflow(params.workflowVersionId, session),
      this.clients.readRunInput(params),
    ]);
    return this.selection.forecast({
      ownerId: params.ownerId,
      workflowVersionId: params.workflowVersionId,
      input: upload,
      steps: executionOrder(workflow),
    });
  }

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
    const result = await this.repository.create(
      input,
      { workflow: workflow.snapshot, input: upload, steps: executionOrder(workflow) },
      { stateMachineArn: this.settings.AWS_STATE_MACHINE_ARN },
    );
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

  listSnapshotEvents(params: RunEventsParams): Promise<RunSnapshot[]> {
    return this.repository.listSnapshotEvents(params);
  }

  async getNode(params: RunNodeParams): Promise<RunNode> {
    const node = await this.repository.findNode(params);
    if (!node) {
      throw new RunUnavailableError();
    }
    return node;
  }
}

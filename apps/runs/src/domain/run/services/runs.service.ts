import { Inject, Injectable } from '@nestjs/common';

import type { RunsEnvironment } from '../../../configs/schema.config';
import { RUNS_SETTINGS } from '../../../configs/schema.config';
import { UploadsClient } from '../../../modules/run-clients/services/uploads.client';
import { WorkflowsClient } from '../../../modules/run-clients/services/workflows.client';
import type { ForecastSet, RuntimeEnvironment } from '../../selection/contracts/selection.types';
import { SelectionService } from '../../selection/services/selection.service';
import type { AwsAttemptClaim, ClaimAwsAttemptInput } from '../contracts/attempt-dispatch.types';
import type { CreateRunInput, CreateRunSnapshot } from '../contracts/inputs/create-run.input';
import type { RecordAttemptObservationInput } from '../contracts/inputs/run-measurement.input';
import { operation as operationSchema } from '../contracts/operation.types';
import type {
  RunEventsParams,
  RunHistoryParams,
  RunParams,
  RunRequestParams,
  SessionCredentials,
} from '../contracts/params/run.params';
import type { RunHistoryPage } from '../contracts/run-history.types';
import type { RunNode, RunNodeParams } from '../contracts/run-node.types';
import type { AcceptedRun, RunSnapshot } from '../contracts/run-snapshot.schema';
import type { PublishedWorkflow } from '../contracts/source-snapshots';
import { InputKindMismatchError, RunRequestKeyConflictError, RunUnavailableError } from '../exceptions/run.error';
import { RunsRepository } from '../repositories/runs.repository';
import { RunExecutionService } from './run-execution.service';

function matchRequest(run: AcceptedRun, input: CreateRunInput): void {
  if (
    run.inputUploadId !== input.inputUploadId ||
    run.priority !== input.priority ||
    run.forecastId !== (input.forecastId ?? null)
  ) {
    throw new RunRequestKeyConflictError();
  }
}

function executionOrder(workflow: PublishedWorkflow, inputKind: 'IMAGE' | 'CSV'): CreateRunSnapshot['steps'] {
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
    if (!steps.length && operation.input_kind !== inputKind) throw new InputKindMismatchError();
    steps.push({
      nodeId,
      operation: operationSchema.parse({ ...operation, parameters: node.parameters }),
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
    private readonly execution: RunExecutionService,
    private readonly workflows: WorkflowsClient,
    private readonly uploads: UploadsClient,
    private readonly selection: SelectionService,
    @Inject(RUNS_SETTINGS) private readonly settings: RunsEnvironment,
  ) {}

  claimAwsAttempt(input: ClaimAwsAttemptInput): Promise<AwsAttemptClaim> {
    return this.repository.claimAwsAttempt(input);
  }

  async cancel(params: RunParams): Promise<RunSnapshot> {
    const snapshot = await this.repository.requestCancellation(params);
    if (!snapshot) throw new RunUnavailableError();
    return snapshot;
  }

  cancellationRequested(id: string, environment: RuntimeEnvironment | 'LOCAL'): Promise<boolean | null> {
    return this.repository.cancellationRequested(id, environment);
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
    const [workflow, { input: upload, matchingInputIds, csvShape }] = await Promise.all([
      this.workflows.readWorkflow(params.workflowVersionId, session),
      this.uploads.readForecastInput(params),
    ]);
    return this.selection.forecast({
      ownerId: params.ownerId,
      workflowVersionId: params.workflowVersionId,
      input: upload,
      matchingInputIds,
      csvShape,
      steps: executionOrder(workflow, upload.media_kind),
    });
  }

  async create(input: CreateRunInput, session: SessionCredentials): Promise<{ run: AcceptedRun; created: boolean }> {
    const recorded = await this.repository.findByRequest(input);
    if (recorded) {
      matchRequest(recorded, input);
      return { run: recorded, created: false };
    }

    const [workflow, upload] = await Promise.all([
      this.workflows.readWorkflow(input.workflowVersionId, session),
      this.uploads.readRunInput(input),
    ]);
    const result = await this.execution.start(
      input,
      { workflow: workflow.snapshot, input: upload, steps: executionOrder(workflow, upload.media_kind) },
      this.settings.AWS_STATE_MACHINE_ARN,
      this.settings.RUNS_CANCELLATION === 'true',
    );
    matchRequest(result.run, input);
    return result;
  }

  async history(params: RunHistoryParams, session: SessionCredentials): Promise<RunHistoryPage> {
    await this.workflows.readMetadata(params.workflowId, session);
    return this.repository.history(params);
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

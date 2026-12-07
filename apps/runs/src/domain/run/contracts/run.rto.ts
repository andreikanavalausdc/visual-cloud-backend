import type { RunUploadRTO } from '../helpers/map-upload-snapshot-to-upload-rto.helper';
import { mapUploadSnapshotToUploadRTO } from '../helpers/map-upload-snapshot-to-upload-rto.helper';
import type { AcceptedRun, RunSnapshot, WorkflowSnapshot } from './run.types';
import type { RunMeasurementsRTO } from './run-measurements.rto';
import { mapRunMeasurementsToRTO } from './run-measurements.rto';

export interface AcceptedRunRTO {
  run_id: string;
  status: AcceptedRun['status'];
  workflow_version_id: string;
  input_upload_id: string;
  priority: AcceptedRun['priority'];
  accepted_at: string;
}

interface RunOutputRTO {
  upload: RunUploadRTO;
  source_attempt_id: string;
}

export interface RunSnapshotRTO {
  revision: number;
  observed_at: string;
  run: Omit<AcceptedRunRTO, 'run_id'> & {
    id: string;
    policy_version_id: string | null;
    started_at: string | null;
    finished_at: string | null;
    error_code: string | null;
    safe_error_message: string | null;
    cancel_requested_at: null;
  };
  workflow: WorkflowSnapshot;
  input: RunUploadRTO;
  nodes: {
    execution_id: string;
    node_id: string;
    status: RunSnapshot['nodes'][number]['status'];
    status_reason: string | null;
    current_attempt: number | null;
    retry: { scheduled: true; next_at: string } | null;
  }[];
  results: RunOutputRTO[];
  intermediate_files: RunOutputRTO[];
  measurements: RunMeasurementsRTO | null;
  capabilities: { can_cancel: false; can_run_again: true };
}

export function mapAcceptedRunToRTO(run: AcceptedRun): AcceptedRunRTO {
  return {
    run_id: run.id,
    status: run.status,
    workflow_version_id: run.workflowVersionId,
    input_upload_id: run.inputUploadId,
    priority: run.priority,
    accepted_at: run.acceptedAt.toISOString(),
  };
}

export function mapRunSnapshotToRTO({ observedAt, run, nodes, measurements }: RunSnapshot): RunSnapshotRTO {
  const now = Date.now();
  const results: RunOutputRTO[] = [];
  const intermediateFiles: RunOutputRTO[] = [];
  for (const [index, node] of nodes.entries()) {
    if (node.output && node.attemptId) {
      const files = index === nodes.length - 1 ? results : intermediateFiles;
      files.push({ upload: mapUploadSnapshotToUploadRTO(node.output, now), source_attempt_id: node.attemptId });
    }
  }

  return {
    revision: run.revision,
    observed_at: observedAt,
    run: {
      id: run.id,
      status: run.status,
      workflow_version_id: run.workflowVersionId,
      input_upload_id: run.inputUploadId,
      policy_version_id: run.policyVersionId,
      priority: run.priority,
      accepted_at: run.acceptedAt,
      started_at: run.startedAt,
      finished_at: run.finishedAt,
      error_code: run.errorCode,
      safe_error_message: run.safeErrorMessage,
      cancel_requested_at: null,
    },
    workflow: run.workflow,
    input: mapUploadSnapshotToUploadRTO(run.input, now),
    nodes: nodes.map((node) => ({
      execution_id: node.executionId,
      node_id: node.nodeId,
      status: node.status,
      status_reason: node.statusReason,
      current_attempt: node.attemptStartedAt ? 1 : null,
      retry: node.retryAt ? { scheduled: true, next_at: node.retryAt } : null,
    })),
    results,
    intermediate_files: intermediateFiles,
    measurements: measurements && mapRunMeasurementsToRTO(measurements),
    capabilities: { can_cancel: false, can_run_again: true },
  };
}

import type { AcceptedRunRTO, RunOutputRTO, RunSnapshotRTO } from '../contracts/rto/run.rto';
import type { AcceptedRun, RunSnapshot } from '../contracts/run-snapshot.schema';
import { isActiveRunStatus } from '../contracts/run-status.types';
import { mapRunMeasurementsToRTO } from './map-run-measurements-to-rto.helper';
import { mapUploadSnapshotToUploadRTO } from './map-upload-snapshot-to-upload-rto.helper';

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
      const files = run.status === 'SUCCEEDED' && index === nodes.length - 1 ? results : intermediateFiles;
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
      cancel_requested_at: run.cancelRequestedAt,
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
    capabilities: {
      can_cancel: run.cancellationEnabled && run.cancelRequestedAt === null && isActiveRunStatus(run.status),
      can_run_again: true,
    },
  };
}

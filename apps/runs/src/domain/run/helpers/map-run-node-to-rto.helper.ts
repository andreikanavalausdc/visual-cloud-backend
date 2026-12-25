import type { RunNodeRTO } from '../contracts/rto/run-node.rto';
import type { RunNode } from '../contracts/run-node.types';
import { mapAttemptMeasurementsToRTO, mapCostModelVersionToRTO } from './map-run-measurements-to-rto.helper';
import { mapUploadSnapshotToUploadRTO } from './map-upload-snapshot-to-upload-rto.helper';

export function mapRunNodeToRTO(node: RunNode): RunNodeRTO {
  const { attempt } = node;
  const now = Date.now();
  return {
    run_id: node.runId,
    execution_id: node.executionId,
    node_id: node.nodeId,
    operation:
      node.operation.input_kind === 'IMAGE'
        ? node.operation
        : { ...node.operation, input_kind: 'CSV', output_kind: 'CSV' },
    status: node.status,
    status_reason: node.statusReason,
    decisions: node.decisions.map((decision) => ({
      id: decision.id,
      execution_id: decision.executionId,
      attempt: decision.attempt,
      input_upload_id: decision.inputUploadId,
      policy_version: { id: decision.policyVersion.id, version: decision.policyVersion.version },
      selected_candidate_id: decision.selectedCandidateId,
      is_fallback: decision.isFallback,
      explanation: decision.explanation,
      created_at: decision.createdAt,
      sealed_at: decision.sealedAt,
      candidates: decision.candidates.map((candidate) => {
        const { runtimeConfiguration: runtime, workerCapacity } = candidate;
        return {
          id: candidate.id,
          runtime_configuration: {
            id: runtime.id,
            environment: runtime.environment,
            version: runtime.version,
            region: runtime.region,
            execution_model: runtime.executionModel,
            cpu_units: runtime.cpuUnits,
            memory_mib: runtime.memoryMib,
          },
          eligible: candidate.eligible,
          exclusion_reason: candidate.exclusionReason,
          predicted_ms: candidate.predictedMs,
          predicted_cost: candidate.predictedCost,
          cost_model: mapCostModelVersionToRTO(decision.costModel),
          evidence_level: candidate.evidenceLevel,
          uncertainty_note: candidate.uncertaintyNote,
          observation_id: candidate.observationId,
          sample_count: candidate.sampleCount,
          ...(workerCapacity && {
            worker_capacity: {
              window_ms: workerCapacity.windowMs,
              provisioned_worker_ms: workerCapacity.provisionedWorkerMs,
              load: workerCapacity.load
                ? {
                    source_id: workerCapacity.load.sourceId,
                    provisioned_worker_ms: workerCapacity.load.provisionedWorkerMs,
                    busy_worker_ms: workerCapacity.load.busyWorkerMs,
                  }
                : null,
              utilization: workerCapacity.utilization,
              idle_fraction: workerCapacity.idleFraction,
              processing_ms: workerCapacity.processingMs,
              allocated_worker_ms: workerCapacity.allocatedWorkerMs,
              idle_cost: workerCapacity.idleCost,
            },
          }),
        };
      }),
    })),
    attempts: attempt
      ? [
          {
            id: attempt.id,
            selection_decision_id: attempt.selectionDecisionId,
            attempt_number:
              node.decisions.find((decision) => decision.id === attempt.selectionDecisionId)?.attempt ?? 1,
            status: attempt.status,
            queued_at: new Date(attempt.queuedAt).toISOString(),
            started_at: attempt.startedAt && new Date(attempt.startedAt).toISOString(),
            finished_at: attempt.finishedAt && new Date(attempt.finishedAt).toISOString(),
            error_code: attempt.errorCode,
            safe_error_message: attempt.safeErrorMessage,
            input: mapUploadSnapshotToUploadRTO(attempt.input, now),
            output: attempt.output && mapUploadSnapshotToUploadRTO(attempt.output, now),
            measurements: attempt.measurements && mapAttemptMeasurementsToRTO(attempt.measurements),
          },
        ]
      : [],
  };
}

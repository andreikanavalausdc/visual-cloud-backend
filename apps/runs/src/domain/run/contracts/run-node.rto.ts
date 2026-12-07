import type { RunUploadRTO } from '../helpers/map-upload-snapshot-to-upload-rto.helper';
import { mapUploadSnapshotToUploadRTO } from '../helpers/map-upload-snapshot-to-upload-rto.helper';
import type { Operation } from './run.types';
import type { RunNode } from './run-node.types';

export interface RunNodeRTO {
  run_id: string;
  execution_id: string;
  node_id: string;
  operation: Operation;
  status: RunNode['status'];
  status_reason: string | null;
  decisions: {
    id: string;
    execution_id: string;
    attempt: number;
    input_upload_id: string;
    policy_version: { id: string; version: number };
    selected_candidate_id: string | null;
    is_fallback: boolean;
    explanation: string;
    created_at: string;
    sealed_at: string;
    candidates: {
      id: string;
      runtime_configuration: {
        id: string;
        environment: 'WORKER' | 'LAMBDA' | 'FARGATE';
        version: number;
        region: string;
        execution_model: string;
        cpu_units: number | null;
        memory_mib: number;
      };
      eligible: boolean;
      exclusion_reason: string | null;
      predicted_ms: number | null;
      predicted_cost: string | null;
      cost_model: CostModelRTO;
      evidence_level: string;
      uncertainty_note: string | null;
      observation_id: string | null;
      sample_count: number;
    }[];
  }[];
  attempts: {
    id: string;
    selection_decision_id: string | null;
    attempt_number: number;
    status: NonNullable<RunNode['attempt']>['status'];
    queued_at: string;
    started_at: string | null;
    finished_at: string | null;
    error_code: string | null;
    safe_error_message: string | null;
    input: RunUploadRTO;
    output: RunUploadRTO | null;
    measurements: null;
  }[];
}

interface CostModelRTO {
  id: string;
  version: number;
  currency: string;
  rate_date: string;
  accounting_scope: string;
}

export function mapRunNodeToRTO(node: RunNode): RunNodeRTO {
  const { attempt } = node;
  const now = Date.now();
  return {
    run_id: node.runId,
    execution_id: node.executionId,
    node_id: node.nodeId,
    operation: node.operation,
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
        const { runtimeConfiguration: runtime } = candidate;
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
          cost_model: {
            id: decision.costModel.id,
            version: decision.costModel.version,
            currency: decision.costModel.currency,
            rate_date: decision.costModel.rateDate,
            accounting_scope: decision.costModel.accountingScope,
          },
          evidence_level: candidate.evidenceLevel,
          uncertainty_note: candidate.uncertaintyNote,
          observation_id: candidate.observationId,
          sample_count: candidate.sampleCount,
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
            measurements: null,
          },
        ]
      : [],
  };
}

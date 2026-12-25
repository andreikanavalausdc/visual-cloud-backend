import type { Operation } from '../operation.types';
import type { RunNode } from '../run-node.types';
import type { AttemptMeasurementsRTO, CostModelRTO } from './run-measurements.rto';
import type { RunUploadRTO } from './run-upload.rto';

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
      worker_capacity?: {
        window_ms: number;
        provisioned_worker_ms: number;
        load: {
          source_id: string;
          provisioned_worker_ms: number;
          busy_worker_ms: number;
        } | null;
        utilization: number | null;
        idle_fraction: number | null;
        processing_ms: number;
        allocated_worker_ms: string;
        idle_cost: string;
      };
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
    measurements: AttemptMeasurementsRTO | null;
  }[];
}

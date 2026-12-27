import type { AcceptedRun, RunSnapshot } from '../run-snapshot.schema';
import type { activeRunStatuses } from '../run-status.types';
import type { WorkflowSnapshot } from '../source-snapshots';
import type { RunMeasurementsRTO } from './run-measurements.rto';
import type { RunUploadRTO } from './run-upload.rto';

export interface AcceptedRunRTO {
  run_id: string;
  status: AcceptedRun['status'];
  workflow_version_id: string;
  input_upload_id: string;
  priority: AcceptedRun['priority'];
  accepted_at: string;
}

export interface CancellationRequestedRTO {
  run_id: string;
  status: (typeof activeRunStatuses)[number];
  cancel_requested_at: string;
}

export interface RunOutputRTO {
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
    cancel_requested_at: string | null;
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
  capabilities: { can_cancel: boolean; can_run_again: true };
}

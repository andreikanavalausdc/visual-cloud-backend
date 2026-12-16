import type { Operation } from '../operation.types';
import type { RunRequestParams } from '../params/run.params';
import type { RunPriority } from '../run-status.types';
import type { UploadSnapshot, WorkflowSnapshot } from '../source-snapshots';

export interface CreateRunInput extends RunRequestParams {
  inputUploadId: string;
  priority: RunPriority;
  forecastId?: string;
}

export interface CreateRunSnapshot {
  workflow: WorkflowSnapshot;
  input: UploadSnapshot;
  steps: { nodeId: string; operation: Operation }[];
}

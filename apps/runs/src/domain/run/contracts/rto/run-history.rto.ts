import type { RunHistoryRow } from '../run-history.types';

export interface RunDiagnosticRTO {
  category: 'INPUT' | 'OUTPUT' | 'EXECUTOR' | 'SELECTION' | 'UNKNOWN';
  code: string;
  safe_message: string;
}

interface RunHistoryItemRTO {
  run_id: string;
  workflow_version_id: string;
  workflow_version: number;
  priority: RunHistoryRow['priority'];
  status: RunHistoryRow['status'];
  accepted_at: string;
  started_at: string | null;
  finished_at: string | null;
  steps: RunHistoryRow['steps'];
  failure:
    | (RunDiagnosticRTO & {
        node_id: string | null;
        operation: RunHistoryRow['steps'][number]['operation'] | null;
      })
    | null;
}

export interface RunHistoryRTO {
  items: RunHistoryItemRTO[];
  next_cursor: string | null;
}

import { forecastBlockReason } from '../../selection/contracts/selection.types';
import { attemptErrorCode, attemptErrorMessages, executorRejectionCode } from '../contracts/attempt.types';
import type { RunDiagnosticRTO, RunHistoryRTO } from '../contracts/rto/run-history.rto';
import type { RunHistoryPage, RunHistoryRow } from '../contracts/run-history.types';

// Historical codes and messages may originate from older executors. Publish only known diagnostics.
function diagnostic(value: string | null): RunDiagnosticRTO {
  const attempt = attemptErrorCode.safeParse(value);
  if (attempt.success) {
    const code = attempt.data;
    return { category: code === 'OUTPUT_INVALID' ? 'OUTPUT' : 'INPUT', code, safe_message: attemptErrorMessages[code] };
  }
  const executor = executorRejectionCode.safeParse(value);
  if (executor.success) {
    return {
      category: 'EXECUTOR',
      code: executor.data,
      safe_message: 'The executor could not complete this operation.',
    };
  }
  const selection = forecastBlockReason.safeParse(value);
  if (selection.success) {
    return { category: 'SELECTION', code: selection.data, safe_message: 'No execution environment could be selected.' };
  }
  return { category: 'UNKNOWN', code: 'RUN_FAILED', safe_message: 'The run failed.' };
}

function failure(row: RunHistoryRow) {
  if (row.status !== 'FAILED') return null;
  const step = row.steps.find((item) => item.status === 'FAILED');
  return { node_id: step?.node_id ?? null, operation: step?.operation ?? null, ...diagnostic(row.errorCode) };
}

export function mapRunHistoryToRTO(page: RunHistoryPage): RunHistoryRTO {
  return {
    items: page.items.map((row) => ({
      run_id: row.id,
      workflow_version_id: row.workflowVersionId,
      workflow_version: row.workflowVersion,
      priority: row.priority,
      status: row.status,
      accepted_at: row.acceptedAt.toISOString(),
      started_at: row.startedAt?.toISOString() ?? null,
      finished_at: row.finishedAt?.toISOString() ?? null,
      steps: row.steps,
      failure: failure(row),
    })),
    next_cursor: page.nextCursor,
  };
}

import type { DataSource } from 'typeorm';
import { z } from 'zod';

import type { RunHistoryParams } from '../contracts/params/run.params';
import { runHistoryPageSize } from '../contracts/params/run.params';
import type { RunHistoryPage } from '../contracts/run-history.types';
import { historyRow } from '../contracts/run-history.types';
import { InvalidRunCursorError } from '../exceptions/run.error';

export async function listRunHistory(
  database: DataSource,
  { ownerId, workflowId, cursor }: RunHistoryParams,
): Promise<RunHistoryPage> {
  const values = [ownerId, workflowId];
  const scope = "owner_id = $1 AND workflow_snapshot->>'id' = $2";
  if (cursor) {
    // Resolve the anchor inside the same scope. Text preserves PostgreSQL microseconds through the driver.
    const rows: unknown = await database.query(
      `SELECT accepted_at::text AS instant FROM app.runs WHERE ${scope} AND id = $3`,
      [...values, cursor],
    );
    const [anchor] = z.object({ instant: z.string() }).array().parse(rows);
    if (!anchor) throw new InvalidRunCursorError();
    values.push(anchor.instant, cursor);
  }

  // Limit runs before expanding steps. Older attempts may only have a sealed selection decision.
  const rows: unknown = await database.query(
    `SELECT page.*, (
       SELECT COALESCE(jsonb_agg(jsonb_build_object(
         'node_id', n.node_id, 'operation', n.operation->>'code', 'status', n.status,
         'selected_environment', COALESCE(a.runtime_environment, (
           SELECT candidate #>> '{runtimeConfiguration,environment}'
           FROM app.selection_decisions d, jsonb_array_elements(d.decision->'candidates') candidate
           WHERE d.id = a.selection_decision_id AND candidate->>'id' = d.decision->>'selectedCandidateId'
         ))
       ) ORDER BY n.position), '[]'::jsonb)
       FROM app.node_executions n
       LEFT JOIN app.task_attempts a ON a.execution_id = n.id
       WHERE n.run_id = page.id
     ) AS steps
     FROM (
       SELECT id, workflow_version_id AS "workflowVersionId",
              (workflow_snapshot #>> '{version,version}')::int AS "workflowVersion",
              status, priority, accepted_at AS "acceptedAt", started_at AS "startedAt",
              finished_at AS "finishedAt", error_code AS "errorCode"
       FROM app.runs WHERE ${scope}
       ${cursor ? 'AND (accepted_at, id) < ($3::timestamptz, $4::uuid)' : ''}
       ORDER BY accepted_at DESC, id DESC LIMIT ${runHistoryPageSize + 1}
     ) page ORDER BY page."acceptedAt" DESC, page.id DESC`,
    values,
  );
  const items = historyRow.array().parse(rows);
  const hasMore = items.length > runHistoryPageSize;
  if (hasMore) items.pop();
  return { items, nextCursor: hasMore ? (items.at(-1)?.id ?? null) : null };
}

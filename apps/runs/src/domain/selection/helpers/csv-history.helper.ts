import type { EntityManager } from 'typeorm';
import { z } from 'zod';

import { runPriority } from '../../run/contracts/run-status.types';
import type { ForecastParams, ForecastSet, SelectionProfile } from '../contracts/selection.types';
import { simulationCostModelId, supportsCsvEstimate } from './csv-comparison.helper';

const samples = z.array(z.object({ priority: runPriority, ms: z.number().int().positive() }));
function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const high = sorted[mid];
  if (high === undefined) throw new Error('Empty CSV history');
  return sorted.length % 2 ? high : Math.round(((sorted[mid - 1] ?? high) + high) / 2);
}

export async function withCsvHistory(
  manager: EntityManager,
  profile: SelectionProfile,
  params: ForecastParams,
  model: ForecastSet,
): Promise<ForecastSet> {
  if (!supportsCsvEstimate(profile, params, model)) return model;

  // Uploads verifies the file and matches by owner and SHA-256. Runs checks ownership again.
  const ids = [...new Set([params.input.id, ...(params.matchingInputIds ?? [])])];
  // The same whole-run metric is shown as Observed duration in the run details.
  const rows: unknown = await manager.query(
    `
    SELECT priority, ms FROM (
      SELECT r.priority, (m.measurement->>'endToEndMs')::integer AS ms, r.finished_at, r.id,
             row_number() OVER (PARTITION BY r.priority ORDER BY r.finished_at DESC, r.id DESC) AS seq
        FROM app.runs AS r JOIN app.run_measurements AS m ON m.run_id = r.id
       WHERE r.owner_id = $1 AND r.workflow_version_id = $2 AND r.input_upload_id = ANY($3::uuid[])
         AND r.status = 'SUCCEEDED' AND r.finished_at IS NOT NULL AND r.selection_profile_id = $4
         AND r.aws_state_machine_arn IS NULL AND (m.measurement->>'endToEndMs')::integer > 0
         AND (SELECT bool_and(t.runtime_environment IS NOT DISTINCT FROM 'WORKER')
                FROM app.node_executions n JOIN app.task_attempts t ON t.execution_id = n.id
               WHERE n.run_id = r.id)
    ) AS history WHERE seq <= 5 ORDER BY finished_at DESC, id DESC
  `,
    [params.ownerId, params.workflowVersionId, ids, profile.id],
  );
  const history = samples.parse(rows);
  if (!history.length) return model;
  const simulation = model.costModelId === simulationCostModelId;
  return {
    ...model,
    policyVersionId: 'b18d3ef4-7822-4c64-a82f-c10daee9eeaf',
    accountingScope:
      'Time from your successful local Worker runs with this file and workflow version. ' +
      (simulation ? 'Cost is simulated at 21.1% Worker utilization.' : 'Cost uses synthetic rates.'),
    alternatives: model.alternatives.map((a): ForecastSet['alternatives'][number] => {
      const same = history.filter((r) => r.priority === a.priority);
      const chosen = same.length ? same : history.slice(0, 5);
      const prior = chosen[0];
      if (!prior) return a;
      const basis = same.length ? 'this priority' : 'all priorities';
      const source = chosen.length === 1 ? 'One run' : 'Median of ' + chosen.length + ' runs';
      const simulated =
        a.predictedMs == null
          ? ''
          : ' ' + (simulation ? 'Simulated path' : 'Model') + ' estimate ' + a.predictedMs / 1000 + ' s.';
      return {
        ...a,
        predictedMs: median(chosen.map((r) => r.ms)),
        evidenceLevel: 'LIMITED',
        uncertaintyNote: source + ' (' + basis + '). Last observed ' + prior.ms / 1000 + ' s.' + simulated,
      };
    }),
  };
}

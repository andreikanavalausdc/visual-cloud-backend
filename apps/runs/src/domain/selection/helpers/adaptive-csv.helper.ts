import type { EntityManager } from 'typeorm';
import { z } from 'zod';

import {
  type CsvShape,
  csvShapeSchema as shape,
} from '../../../../../../libs/shared/src/contracts/csv-forecast.contract';
import type { ForecastParams, ForecastSet, SelectionProfile } from '../contracts/selection.types';
import { simulationCostModelId, supportsCsvEstimate } from './csv-comparison.helper';
export type { CsvShape };
const history = z.array(
  z.object({
    exact: z.boolean(),
    same: z.boolean(),
    ms: z.number().positive(),
    initial: z.number().positive(),
    queue: z.number().nonnegative(),
    shape: shape.nullish(),
    concurrent: z.boolean().nullish(),
    previous: z.number().positive().nullish(),
    blocks: z
      .array(
        z.object({
          key: z.string(),
          bytes: z.number().positive(),
          out: z.number().positive(),
          duration: z.number().nonnegative(),
        }),
      )
      .nonempty(),
  }),
);
type Samples = z.infer<typeof history>;
const clip = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
function quantile(values: number[], q = 0.5) {
  const a = [...values].sort((a, b) => a - b);
  const index = q * (a.length - 1),
    i = Math.floor(index);
  const lo = a[i];
  if (lo === undefined) throw new Error('No CSV samples for quantile');
  return lo + (index - i) * ((a[i + 1] ?? lo) - lo);
}
// Equivalent input MB using 28-byte, five-field reference records. Both parsing
// cells and moving bytes matter; absence of profile data leaves byte-only scaling.
function density(s: CsvShape | undefined | null, bytes: number) {
  if (!s) return 1;
  return clip(0.45 + (0.4 * 5.6 * s.rows * s.columns) / bytes + (0.15 * 28 * s.rows) / bytes, 0.5, 4);
}
function serviceTime(key: string, work: number, retain: number) {
  const slope = key === 'validate' ? 270 : key.startsWith('filter') ? 180 + 160 * retain : 380;
  return 35 + slope * work;
}
export function predictWorker(samples: Samples, keys: string[], input: number, s: CsvShape, concurrent: boolean) {
  const exact = samples.filter((r) => r.exact).slice(0, 7);
  const recent = samples.slice(0, 64);
  const loadPeers = recent.filter((r) => r.concurrent === concurrent);
  const peers = loadPeers.length >= 5 ? loadPeers : recent;
  const gaps = peers.map((r) => r.queue - 14 * (r.blocks.length - 1));
  const dispatch = clip(quantile([130, 130, ...gaps]) + 14 * (keys.length - 1), 30, 3000);
  const points = recent.flatMap((r, age) =>
    r.blocks.map((b, i) => {
      const work = (b.bytes * density(r.shape, r.initial)) / 1e6;
      const retain = clip(b.out / b.bytes, 0, 1);
      const ratio = b.duration / serviceTime(b.key, work, retain);
      return {
        i,
        key: b.key,
        work,
        retain,
        ratio,
        same: r.same,
        age,
        typeDistance: r.shape ? Math.abs(s.numericShare - r.shape.numericShare) : 0.25,
        load: r.concurrent,
      };
    }),
  );
  let bytes = input,
    processing = 0;
  const d = density(s, input);
  for (const [i, key] of keys.entries()) {
    const work = (bytes * d) / 1e6;
    const near = points
      .filter((p) => p.key === key)
      .map((p) => ({
        ...p,
        dist:
          Math.abs(Math.log2((p.work + 0.04) / (work + 0.04))) +
          p.typeDistance +
          p.age / 100 +
          (p.same && p.i === i ? 0 : 0.6) +
          (p.load === concurrent ? 0 : 0.3),
      }))
      .sort((a, b) => a.dist - b.dist)
      .slice(0, 12);
    const ratios = near.filter((p) => p.dist <= 2.4 && p.ratio > 0).map((p) => clip(p.ratio, 0.45, 2.5));
    const observed = near.filter((p) => p.same && p.i === i && p.work > 0.005).map((p) => p.retain);
    const retain = key.startsWith('filter')
      ? observed.length
        ? quantile(observed)
        : key === 'filter_EQ'
          ? 0.75
          : 0.53
      : 1;
    const shrink = ratios.length / (ratios.length + 3);
    const factor = ratios.length ? 1 + shrink * (quantile(ratios) - 1) : 1;
    processing += serviceTime(key, work, retain) * factor;
    bytes = Math.max(1, bytes * retain);
  }
  const basis = processing + dispatch;
  const ms = Math.round(exact.length ? quantile(exact.map((r) => r.ms)) : basis);
  // Prior errors are from forecasts written before their own runs. Windowed
  // residuals give a rough range, not a statistically guaranteed interval.
  const residuals = recent.flatMap((r) =>
    r.previous && r.ms >= ms / 3 && r.ms <= ms * 3 ? [Math.abs(r.ms - r.previous)] : [],
  );
  const scatter =
    exact.length >= 3
      ? quantile(
          exact.map((r) => Math.abs(r.ms - ms)),
          0.8,
        )
      : 0;
  const half = Math.round(
    Math.max(
      120,
      0.06 * ms,
      scatter,
      residuals.length >= 5 ? quantile(residuals, 0.8) : Math.max(180, ms * (exact.length ? 0.12 : 0.22)),
      concurrent && loadPeers.length < 5 ? 0.4 * ms : 0,
    ),
  );
  return {
    ms,
    low: Math.max(1, ms - half),
    high: ms + half,
    dispatch: Math.round(dispatch),
    processing: Math.round(processing),
    exact: exact.length,
    last: exact[0]?.ms,
    history: recent.length,
    same: recent.filter((r) => r.same).length,
    residuals: residuals.length,
  };
}

export async function adaptiveCsv(
  manager: EntityManager,
  profile: SelectionProfile,
  p: ForecastParams,
  baseline: ForecastSet,
  simulation: ForecastSet,
): Promise<ForecastSet> {
  if (!p.csvShape || !supportsCsvEstimate(profile, p, baseline)) return baseline;
  const matches = [...new Set([p.input.id, ...(p.matchingInputIds ?? [])])];
  const raw: unknown = await manager.query(
    `
 WITH prior AS (
  SELECT r.id,r.finished_at, r.workflow_version_id=$2 AS same,
   r.workflow_version_id=$2 AND r.input_upload_id=ANY($3::uuid[]) AS exact,
   (r.input_snapshot->>'size_bytes')::int AS initial,
   (m.measurement->>'endToEndMs')::int AS ms, f.forecast->'workerCalibration' AS calibration
  FROM app.runs r JOIN app.run_measurements m ON m.run_id=r.id
  LEFT JOIN app.workflow_forecasts f ON f.id=r.forecast_id AND f.owner_id=r.owner_id
  WHERE r.owner_id=$1 AND r.status='SUCCEEDED' AND r.finished_at IS NOT NULL
    AND r.aws_state_machine_arn IS NULL AND r.selection_profile_id=$4
    AND r.input_snapshot->>'media_kind'='CSV' AND (m.measurement->>'endToEndMs')::int>0
  ORDER BY exact DESC,r.finished_at DESC,r.id DESC LIMIT 72
 ), blocks AS (
  SELECT r.*,n.position,
    CASE WHEN n.operation->>'code'='filter' THEN 'filter_'||(n.operation#>>'{parameters,operator}')
      ELSE n.operation->>'code' END AS key,
    lag((t.output->>'size_bytes')::int,1,r.initial) over(partition by r.id order by n.position) AS bytes,
    (t.output->>'size_bytes')::int AS outsize,
    extract(epoch FROM t.finished_at-t.started_at)*1000 AS duration,
    t.status='SUCCEEDED' AND t.runtime_environment IS NOT DISTINCT FROM 'WORKER' AS valid
  FROM prior r JOIN app.node_executions n ON n.run_id=r.id
   JOIN app.task_attempts t ON t.execution_id=n.id
 )
 SELECT exact,same,ms,initial,greatest(0,ms-sum(duration))::float8 AS queue,
  calibration->'shape' AS shape, calibration->'concurrent' AS concurrent,
  calibration->'ms' AS previous,
  jsonb_agg(jsonb_build_object('key',key,'bytes',bytes,'out',outsize,'duration',duration) ORDER BY position) AS blocks
 FROM blocks GROUP BY id,finished_at,exact,same,ms,initial,calibration
 HAVING bool_and(valid AND duration IS NOT NULL AND duration>=0 AND outsize IS NOT NULL AND bytes IS NOT NULL)
 ORDER BY finished_at DESC,id DESC
 `,
    [p.ownerId, p.workflowVersionId, matches, profile.id],
  );
  const samples = history.parse(raw);
  const load: { busy: boolean }[] = await manager.query(
    "SELECT EXISTS(SELECT 1 FROM app.runs WHERE owner_id=$1 AND aws_state_machine_arn IS NULL AND status IN ('ACCEPTED','RUNNING')) AS busy",
    [p.ownerId],
  );
  const concurrent = load[0]?.busy ?? false;
  const keys = p.steps.map(({ operation: o }) =>
    o.code === 'filter' && typeof o.parameters.operator === 'string' ? 'filter_' + o.parameters.operator : o.code,
  );
  const est = predictWorker(samples, keys, p.input.size_bytes, p.csvShape, concurrent);
  const seconds = (n: number) => Number((n / 1000).toFixed(3)) + ' s';
  const basis =
    est.last !== undefined
      ? (est.exact === 1 ? 'One matching run' : 'Median of ' + est.exact + ' matching runs') +
        ' · Last observed ' +
        seconds(est.last)
      : 'Adaptive estimate · ' + est.history + ' prior local runs';
  const simulated = simulation.costModelId === simulationCostModelId;
  const forecast = {
    ...baseline,
    policyVersionId: 'b70162c7-fba7-4096-ba28-48a5c781d74b',
    accountingScope:
      'Local Worker time for all priorities. ' +
      (simulated ? 'Cost simulated at 21.1% Worker utilization.' : 'Cost uses synthetic rates.'),
    alternatives: baseline.alternatives.map((a): ForecastSet['alternatives'][number] => {
      const simulatedMs = simulation.alternatives.find((item) => item.priority === a.priority)?.predictedMs;
      return {
        ...a,
        predictedMs: est.ms,
        evidenceLevel: 'LIMITED',
        uncertaintyNote:
          basis +
          '. Approx. ' +
          seconds(est.low) +
          ' – ' +
          seconds(est.high) +
          '. ' +
          (concurrent ? 'Concurrent run detected. ' : '') +
          (simulatedMs == null
            ? ''
            : (simulated ? 'Simulated priority time ' : 'Base model time ') + seconds(simulatedMs) + '.'),
      };
    }),
    // Internal JSON, omitted by the public RTO mapper. Both models see exactly the same history.
    workerCalibration: {
      version: 1,
      shape: p.csvShape,
      concurrent,
      ...est,
      baseline: Object.fromEntries(baseline.alternatives.map((a) => [a.priority, a.predictedMs])),
    },
  };
  return forecast;
}

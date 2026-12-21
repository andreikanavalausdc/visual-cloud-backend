import type { Trial } from './research-store';
import type { Plan } from './study-protocol';
import { modeDefinition } from './study-protocol';

interface Metrics {
  timeTwice: number;
  costNano: bigint;
  samples: number;
}

function readCondition(plan: Plan, condition: Plan['conditions'][number], trials: Map<string, Trial>) {
  const size = condition.arrival === 'GROUPED' ? 3 : 1;
  const cohorts = plan.schedule.filter((item) => item.conditionId === condition.id);
  const keys = cohorts.flatMap((cohort) => cohort.requestKeys);
  const observations = keys.flatMap((key) => trials.get(key)?.observations.slice(-1) ?? []);
  const comparable = observations.filter(
    (item) => item.verification === 'PASSED' && item.matchingConfiguration && item.snapshot?.run.status === 'SUCCEEDED',
  );
  const times = comparable.flatMap((item) => item.snapshot?.measurements?.end_to_end_ms ?? []).sort((a, b) => a - b);
  const costs = comparable
    .flatMap((item) => item.snapshot?.measurements?.modeled_cost ?? [])
    .map((cost) => BigInt(cost.replace('.', '')))
    .sort((a, b) => (a < b ? -1 : Number(a > b)));
  const runIds = new Set(comparable.map((item) => item.runId).filter((id) => id !== null));
  const complete =
    !condition.exclusion &&
    cohorts.length === 5 &&
    cohorts.every((cohort) => cohort.requestKeys.length === size) &&
    new Set(keys).size === size * 5 &&
    runIds.size === size * 5 &&
    times.length === size * 5 &&
    costs.length === size * 5;
  const summary = {
    id: condition.id,
    complete,
    required: 5 * size,
    verified: comparable.length,
    timeSamples: times.length,
    costSamples: costs.length,
    timeMinMs: times[0] ?? null,
    timeMaxMs: times.at(-1) ?? null,
    costMinNano: costs[0]?.toString() ?? null,
    costMaxNano: costs.at(-1)?.toString() ?? null,
    automaticFallbackRuns: modeDefinition[condition.mode].fixed
      ? null
      : comparable.filter((item) => item.nodes.some((node) => node.decisions.some((decision) => decision.is_fallback)))
          .length,
  };
  const middle = Math.floor(times.length / 2);
  const time = times[middle];
  const metrics: Metrics | null =
    complete && time !== undefined
      ? {
          timeTwice: time + (times.at(-middle - 1) ?? time),
          costNano: costs.reduce((sum, cost) => sum + cost, 0n),
          samples: costs.length,
        }
      : null;
  return { summary, metrics, condition };
}

export function compareThresholds(balanced: Metrics, fixed: Metrics[]) {
  const time = Math.min(...fixed.map((item) => item.timeTwice));
  const [cost] = [...fixed].sort((a, b) => {
    const difference = a.costNano * BigInt(b.samples) - b.costNano * BigInt(a.samples);
    return difference < 0n ? -1 : Number(difference > 0n);
  });
  if (time <= 0 || !Number.isSafeInteger(time) || !cost || cost.costNano <= 0n) return null;
  const costNumerator = balanced.costNano * BigInt(cost.samples);
  const costDenominator = cost.costNano * BigInt(balanced.samples);
  return {
    timeRatio: balanced.timeTwice / time,
    costRatio: Number(costNumerator) / Number(costDenominator),
    withinThresholdsV2:
      BigInt(balanced.timeTwice) * 5n <= BigInt(time) * 6n && costNumerator * 5n <= costDenominator * 6n,
  };
}

export function imageEvaluation(plan: Plan, trials: Map<string, Trial>) {
  const conditions = plan.conditions
    .filter((row) => row.split === 'EVALUATION')
    .map((row) => readCondition(plan, row, trials));
  const workloads = [];
  for (const volume of ['SMALL', 'LARGE']) {
    for (const arrival of ['ISOLATED', 'GROUPED']) {
      const rows = conditions.filter((item) => item.condition.volume === volume && item.condition.arrival === arrival);
      const automatic = rows.find((item) => item.condition.mode === 'AUTO_BALANCED')?.metrics;
      const fixed = rows
        .filter((item) => modeDefinition[item.condition.mode].fixed)
        .flatMap((item) => item.metrics ?? []);
      // An incomplete eligible fixed mode could change either minimum.
      const allModesComplete = rows.length === 6 && rows.every((item) => item.summary.complete);
      const comparison =
        allModesComplete && automatic && fixed.length === 3 ? compareThresholds(automatic, fixed) : null;
      workloads.push({ volume, arrival, allModesComplete, comparison });
    }
  }
  return {
    scope: 'Cost model v2 only. The approved BA accounting scope requires additional categories.',
    imageWorkloads: 4,
    combinedWorkloadDenominator: 8,
    completeConditions: conditions.filter((item) => item.summary.complete).length,
    passingImageWorkloadsV2: workloads.filter((item) => item.comparison?.withinThresholdsV2).length,
    conditions: conditions.map((item) => item.summary),
    workloads,
  };
}

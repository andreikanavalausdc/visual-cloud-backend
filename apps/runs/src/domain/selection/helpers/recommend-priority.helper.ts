import { runPriority } from '../../run/contracts/run-status.types';
import type { ForecastSet, RunPriority } from '../contracts/selection.types';
import { predictedCostPattern } from '../contracts/selection.types';

interface ComparableEstimate {
  priority: RunPriority;
  ms: number;
  costNano: bigint;
}

// Compare the final estimates for one forecast only. This never changes dispatch or the caller's choice.
export function recommendPriority(
  forecast: ForecastSet,
  now: number,
): { priority: RunPriority; reason: string } | null {
  if (!(Date.parse(forecast.generatedAt) <= now && now < Date.parse(forecast.expiresAt))) return null;
  const { alternatives } = forecast;
  if (
    alternatives.length !== runPriority.options.length ||
    new Set(alternatives.map((a) => a.priority)).size !== alternatives.length
  ) {
    return null;
  }

  const estimates: ComparableEstimate[] = [];
  for (const alternative of alternatives) {
    if (!alternative.launchAllowed) continue;
    const { priority, predictedMs, predictedCost, evidenceLevel } = alternative;
    if (
      evidenceLevel === 'UNAVAILABLE' ||
      predictedMs === null ||
      predictedCost === null ||
      !predictedCostPattern.test(predictedCost)
    ) {
      return null;
    }
    // The model always supplies nine fractional digits. Converting to Number could erase the deciding digit.
    estimates.push({ priority, ms: predictedMs, costNano: BigInt(predictedCost.replace('.', '')) });
  }
  if (estimates.length < 2) return null;

  const best = estimates.filter((candidate) =>
    estimates.every((other) => candidate.ms <= other.ms && candidate.costNano <= other.costNano),
  );
  const [winner] = best;
  if (!winner || best.length !== 1) return null;
  const { priority } = winner;
  if (estimates.every((item) => item.ms === winner.ms)) {
    return { priority, reason: 'Lowest modeled cost at the same estimated time.' };
  }
  if (estimates.every((item) => item.costNano === winner.costNano)) {
    return { priority, reason: 'Shortest estimated time at the same modeled cost.' };
  }
  return { priority, reason: 'Lowest modeled cost and shortest estimated time.' };
}

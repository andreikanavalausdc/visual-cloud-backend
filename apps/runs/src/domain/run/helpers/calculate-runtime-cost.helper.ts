import type { SelectionProfile } from '../../selection/contracts/selection.types';

type Runtime = SelectionProfile['definition']['runtimes'][number];

export function computeCostNano(runtime: Runtime, durationMs: number): bigint {
  const charge =
    BigInt(durationMs) *
    (BigInt(runtime.cpuUnits ?? 0) * BigInt(runtime.cpuSecondNano) +
      BigInt(runtime.memoryMib) * BigInt(runtime.memoryGibSecondNano));
  const denominator = 1_024_000n;
  return (charge + denominator / 2n) / denominator;
}

export function allocateWorkerIdleCost(
  idleCostNano: bigint,
  processingMsByRun: ReadonlyMap<string, bigint>,
): Map<string, bigint> {
  const total = [...processingMsByRun.values()].reduce((sum, duration) => sum + duration, 0n);
  if (total === 0n) {
    return new Map();
  }
  const shares = [...processingMsByRun].map(([runId, duration]) => {
    const weighted = idleCostNano * duration;
    return { runId, share: weighted / total, remainder: weighted % total };
  });
  shares.sort((left, right) => {
    if (left.remainder === right.remainder) {
      return left.runId.localeCompare(right.runId);
    }
    return left.remainder > right.remainder ? -1 : 1;
  });
  let remaining = idleCostNano - shares.reduce((sum, item) => sum + item.share, 0n);
  return new Map(
    shares.map(({ runId, share }) => {
      if (remaining > 0n) {
        remaining -= 1n;
        return [runId, share + 1n];
      }
      return [runId, share];
    }),
  );
}

import type { RuntimeDecision, SelectionProfile } from '../../selection/contracts/selection.types';
import { WorkerObservationWindowError } from '../exceptions/run.error';

type Runtime = SelectionProfile['definition']['runtimes'][number];

export function computeCostNano(runtime: Runtime, durationMs: number | bigint): bigint {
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

function selectedRuntime({
  decision,
  definition,
}: {
  decision: RuntimeDecision | null;
  definition: SelectionProfile['definition'] | null;
}): Runtime | undefined {
  const configurationId = decision?.candidates.find((candidate) => candidate.id === decision.selectedCandidateId)
    ?.runtimeConfiguration.id;
  return definition?.runtimes.find((runtime) => runtime.id === configurationId);
}

function sameWorkerRates(runtime: Runtime, worker: Runtime): boolean {
  return (
    runtime.region === worker.region &&
    runtime.executionModel === worker.executionModel &&
    runtime.cpuUnits === worker.cpuUnits &&
    runtime.memoryMib === worker.memoryMib &&
    runtime.cpuSecondNano === worker.cpuSecondNano &&
    runtime.memoryGibSecondNano === worker.memoryGibSecondNano &&
    runtime.requestNano === worker.requestNano
  );
}

type WorkerAttemptObservation = Parameters<typeof selectedRuntime>[0] & {
  runId: string;
  runFinishedAt: Date | null;
  attemptFinishedAt: Date | null;
  awsClaimedAt: Date | null;
  processingMs: number | null;
};

export function calculateAttemptCost(
  source: Parameters<typeof selectedRuntime>[0],
  times: { processingMs: number | null; billedMs: number | null },
): bigint | null {
  const runtime = selectedRuntime(source);
  const chargeMs = runtime?.environment === 'WORKER' ? times.processingMs : times.billedMs;
  return runtime && chargeMs !== null ? computeCostNano(runtime, chargeMs) + BigInt(runtime.requestNano) : null;
}

export function calculateWorkerIdleCost(
  attempts: readonly WorkerAttemptObservation[],
  worker: Runtime,
  costModel: SelectionProfile['definition']['costModel'],
  window: { startsAt: Date; endsAt: Date; provisionedWorkerMs: number },
): { idleCostNano: bigint; allocations: ReadonlyMap<string, bigint>; unallocatedIdle: bigint } {
  const { startsAt, endsAt, provisionedWorkerMs } = window;
  const processingMsByRun = new Map<string, bigint>();
  let activeMs = 0n;
  for (const attempt of attempts) {
    const { runId, runFinishedAt, attemptFinishedAt, awsClaimedAt, processingMs } = attempt;
    const runtime = selectedRuntime(attempt);
    if (
      !runFinishedAt ||
      !attemptFinishedAt ||
      !awsClaimedAt ||
      awsClaimedAt < startsAt ||
      attemptFinishedAt > endsAt ||
      processingMs === null ||
      !runtime ||
      !sameWorkerRates(runtime, worker) ||
      attempt.definition?.costModel.id !== costModel.id ||
      attempt.definition.costModel.version !== costModel.version ||
      attempt.definition.costModel.currency !== costModel.currency
    ) {
      throw new WorkerObservationWindowError(
        'Window must cover all observed Worker attempts of each affected run at matching rates',
      );
    }
    const duration = BigInt(processingMs);
    activeMs += duration;
    processingMsByRun.set(runId, (processingMsByRun.get(runId) ?? 0n) + duration);
  }
  if (activeMs > BigInt(provisionedWorkerMs)) {
    throw new WorkerObservationWindowError('Observed processing exceeds the provisioned Worker time');
  }
  const idleCostNano = computeCostNano(worker, Number(BigInt(provisionedWorkerMs) - activeMs));
  const allocations = allocateWorkerIdleCost(idleCostNano, processingMsByRun);
  const unallocatedIdle = allocations.size === 0 ? idleCostNano : 0n;
  return { idleCostNano, allocations, unallocatedIdle };
}

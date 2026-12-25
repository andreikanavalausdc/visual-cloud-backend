import { computeCostNano } from '../../run/helpers/calculate-runtime-cost.helper';
import type { SelectionProfile } from '../contracts/selection.types';
import type { WorkerCapacityEstimate, WorkerCapacityPolicy } from '../contracts/worker-capacity.types';
import { formatCost } from './format-cost.helper';

type Runtime = SelectionProfile['definition']['runtimes'][number];

export function computePaidWorkerCostNano(policy: WorkerCapacityPolicy, runtime: Runtime, workerMs: bigint): bigint {
  if (policy.paidRateNanoPerHour === undefined) {
    return computeCostNano(runtime, workerMs);
  }
  const hourMs = 3_600_000n;
  return (workerMs * BigInt(policy.paidRateNanoPerHour) + hourMs / 2n) / hourMs;
}

export function estimateWorkerCapacity(
  policy: WorkerCapacityPolicy,
  runtime: Runtime,
  processingMs: number,
  activeCostNano: bigint,
): { costNano: bigint; evidence: WorkerCapacityEstimate } {
  const { load } = policy;
  const processing = BigInt(processingMs);
  const utilization = load ? load.busyWorkerMs / load.provisionedWorkerMs : null;
  let allocated = BigInt(policy.provisionedWorkerMs);
  if (load?.busyWorkerMs) {
    const active = BigInt(load.busyWorkerMs);
    // Allocate paid time in proportion to active time, rounding up to the next millisecond.
    allocated = (processing * BigInt(load.provisionedWorkerMs) + active - 1n) / active;
  } else if (allocated < processing) {
    allocated = processing;
  }
  const costNano = computePaidWorkerCostNano(policy, runtime, allocated);
  const effectiveActiveCost =
    policy.paidRateNanoPerHour === undefined ? activeCostNano : computePaidWorkerCostNano(policy, runtime, processing);
  return {
    costNano,
    evidence: {
      ...policy,
      utilization,
      idleFraction: utilization === null ? null : 1 - utilization,
      processingMs,
      allocatedWorkerMs: allocated.toString(),
      idleCost: formatCost(costNano - effectiveActiveCost),
    },
  };
}

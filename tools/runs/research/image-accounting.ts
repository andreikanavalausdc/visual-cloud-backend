import { z } from 'zod';

// One row per accepted run in a complete homogeneous Worker observation window.
const workerWindow = z.object({
  start: z.iso.datetime(),
  end: z.iso.datetime(),
  mode: z.string().min(1),
  windowSource: z.string().min(1),
  idleCostNano: z.string().regex(/^\d+$/),
  runs: z
    .object({
      id: z.uuid(),
      v2CostNano: z.string().regex(/^\d+$/),
      v2IdleNano: z.string().regex(/^\d+$/),
    })
    .array()
    .nonempty(),
});

export function compareWorkerAllocations(input: unknown) {
  const window = workerWindow.parse(input);
  if (
    Date.parse(window.end) <= Date.parse(window.start) ||
    new Set(window.runs.map((run) => run.id)).size !== window.runs.length
  ) {
    throw new Error('Invalid Worker observation window');
  }
  const totalIdle = BigInt(window.idleCostNano);
  const knownIdle = window.runs.reduce((sum, run) => sum + BigInt(run.v2IdleNano), 0n);
  if (knownIdle !== totalIdle) throw new Error('The archived runs do not reconcile with the full idle cost');
  const count = BigInt(window.runs.length);
  const share = totalIdle / count;
  const remainder = Number(totalIdle % count);
  return {
    ...window,
    runs: [...window.runs]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((run, index) => {
        const cost = BigInt(run.v2CostNano);
        const oldIdle = BigInt(run.v2IdleNano);
        if (oldIdle > cost) throw new Error('Idle share exceeds the recorded cost for ' + run.id);
        const equalShare = share + BigInt(Number(index < remainder));
        return {
          ...run,
          equalIdleNano: equalShare.toString(),
          equalAllocationCostNano: (cost - oldIdle + equalShare).toString(),
        };
      }),
  };
}

export const accountingNotes = {
  preRunV2:
    'Predicted active compute, requests and modeled overhead. No allocated Worker idle or actual billed duration.',
  postRunV2:
    'Active Worker processing, allocated idle, available billed duration on the other routes, requests and run overhead.',
  labels: 'Modeled estimates in the recorded currency. These are separate from invoices and the full BA §2.4 scope.',
  evidenceToCollect: {
    workerReplicaIntervals: { status: 'UNKNOWN', evidence: [] },
    executionStorageOperationsAndRetention: { status: 'UNKNOWN', evidence: [] },
    transferBytesByDirection: { status: 'UNKNOWN', evidence: [] },
    logIngestAndRetention: { status: 'UNKNOWN', evidence: [] },
    coordinationAndRequests: { status: 'UNKNOWN', evidence: [] },
    datedRates: { status: 'UNKNOWN', evidence: [] },
  },
};

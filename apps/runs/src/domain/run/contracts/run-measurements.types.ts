import { z } from 'zod';

import { costModelVersion, predictedCostPattern } from '../../selection/contracts/cost-model.types';

const duration = z.int().nonnegative();
const money = z.string().regex(predictedCostPattern);
const timestamp = z.iso.datetime();

export const attemptMeasurements = z.object({
  processingMs: duration.nullable(),
  actualCpuSeconds: z.number().nonnegative().nullable(),
  peakMemoryBytes: duration.nullable(),
  billedMs: duration.nullable(),
  modeledCost: money.nullable(),
  costModel: costModelVersion.nullable(),
  unavailableReason: z.string().nullable(),
  recordedAt: timestamp,
});

export const runMeasurements = z.object({
  endToEndMs: duration.nullable(),
  modeledCost: money.nullable(),
  costModel: costModelVersion.nullable(),
  allocatedIdleCost: money.nullable(),
  observationWindowStart: timestamp.nullable(),
  observationWindowEnd: timestamp.nullable(),
  unavailableReason: z.string().nullable(),
  recordedAt: timestamp,
});

export type RunMeasurements = z.infer<typeof runMeasurements>;
export type AttemptMeasurements = z.infer<typeof attemptMeasurements>;

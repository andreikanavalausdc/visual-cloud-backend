import { z } from 'zod';

import { stateMachineArn } from '../../../configs/schema.config';
import { costModelVersion, predictedCostPattern } from '../../selection/contracts/cost-model.types';

const duration = z.int().nonnegative();
const money = z.string().regex(predictedCostPattern);
const timestamp = z.iso.datetime();
const optionalDuration = duration.optional();

export const executorMeasurement = z.strictObject({
  contract_version: z.literal(1),
  processing_ms: duration,
  actual_cpu_microseconds: optionalDuration,
});

export const attemptObservationDTO = z
  .strictObject({
    processing_ms: optionalDuration,
    actual_cpu_microseconds: optionalDuration,
    peak_memory_bytes: optionalDuration,
    billed_ms: optionalDuration,
  })
  .refine((value) => Object.values(value).some((field) => field !== undefined));

export interface RecordAttemptObservationInput {
  processingMs?: number;
  actualCpuMicroseconds?: number;
  peakMemoryBytes?: number;
  billedMs?: number;
}

export const workerObservationWindowDTO = z
  .strictObject({
    state_machine_arn: stateMachineArn,
    selection_profile_id: z.uuid(),
    starts_at: timestamp,
    ends_at: timestamp,
    provisioned_worker_ms: duration,
  })
  .refine(({ starts_at, ends_at }) => Date.parse(starts_at) < Date.parse(ends_at));

export interface CloseWorkerObservationWindowInput {
  stateMachineArn: string;
  selectionProfileId: string;
  startsAt: Date;
  endsAt: Date;
  provisionedWorkerMs: number;
}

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

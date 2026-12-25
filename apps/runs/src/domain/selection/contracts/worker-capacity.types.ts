import { z } from 'zod';

const load = z
  .object({
    sourceId: z.string().min(1),
    provisionedWorkerMs: z.int().positive(),
    busyWorkerMs: z.int().nonnegative(),
  })
  .refine((value) => value.busyWorkerMs <= value.provisionedWorkerMs);

export const workerCapacityPolicy = z.object({
  windowMs: z.int().positive(),
  provisionedWorkerMs: z.int().positive(),
  expectedRunsPerWindow: z.int().positive().optional(),
  paidRateNanoPerHour: z.int().positive().optional(),
  load: load.optional(),
});
export type WorkerCapacityPolicy = z.infer<typeof workerCapacityPolicy>;

export const workerCapacityEstimate = workerCapacityPolicy.extend({
  utilization: z.number().min(0).max(1).nullable(),
  idleFraction: z.number().min(0).max(1).nullable(),
  processingMs: z.int().positive(),
  allocatedWorkerMs: z.string().regex(/^\d+$/),
  idleCost: z.string().regex(/^\d+\.\d{9}$/),
});
export type WorkerCapacityEstimate = z.infer<typeof workerCapacityEstimate>;

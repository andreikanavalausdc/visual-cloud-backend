import { z } from 'zod';

import type { CsvShape } from '../../../../../../libs/shared/src/contracts/csv-forecast.contract';
import type { CreateRunSnapshot } from '../../run/contracts/inputs/create-run.input';
import type { Operation } from '../../run/contracts/operation.types';
import { csvCode, operationReference } from '../../run/contracts/operation.types';
import { runPriority } from '../../run/contracts/run-status.types';
import type { UploadSnapshot } from '../../run/contracts/source-snapshots';
import { costModelVersion, predictedCostPattern } from './cost-model.types';
import { workerCapacityEstimate, workerCapacityPolicy } from './worker-capacity.types';

export const runtimeEnvironment = z.enum(['WORKER', 'LAMBDA', 'FARGATE']);
export type RuntimeEnvironment = z.infer<typeof runtimeEnvironment>;
const version = z.object({ id: z.uuid(), version: z.int().positive() });
const runtimeConfiguration = version.extend({
  environment: runtimeEnvironment,
  region: z.string().min(1),
  executionModel: z.string().min(1),
  cpuUnits: z.int().positive().nullable(),
  memoryMib: z.int().positive(),
});
const positiveInt = z.int().positive();
const nonnegativeInt = z.int().nonnegative();

export const selectionProfile = z.object({
  id: z.uuid(),
  definition: z
    .object({
      policy: version.extend({
        imageModel: z.object({ baseMs: positiveInt, inputMsPerMP: positiveInt, outputMsPerMP: positiveInt }).optional(),
        balancedTimeWeight: z.number().min(0).max(1),
        minimumSamples: positiveInt,
        referenceBytes: positiveInt,
        referenceMs: positiveInt,
        workflowOverheadMs: nonnegativeInt,
        operationFactors: z.record(csvCode, z.number().positive()),
        fallbackOrder: runtimeEnvironment.array(),
        workerCapacity: workerCapacityPolicy.optional(),
      }),
      costModel: costModelVersion.extend({
        runOverheadNano: nonnegativeInt,
        includesWorkerIdle: z.boolean().optional(),
      }),
      runtimes: runtimeConfiguration
        .extend({
          operations: operationReference.array(),
          image: z
            .object({
              formats: z.enum(['PNG', 'JPEG']).array(),
              maxPixels: positiveInt,
              reserveMib: positiveInt,
              bytesPerPixel: positiveInt,
            })
            .optional(),
          maxInputBytes: positiveInt,
          timeoutMs: positiveInt,
          overheadMs: nonnegativeInt,
          processingFactor: z.number().positive(),
          cpuSecondNano: nonnegativeInt,
          memoryGibSecondNano: nonnegativeInt,
          requestNano: nonnegativeInt,
        })
        .array(),
      observations: z
        .object({
          id: z.uuid(),
          configurationId: z.uuid(),
          operation: operationReference,
          imageKey: z.string().optional(),
          minBytes: positiveInt,
          maxBytes: positiveInt,
          sampleCount: positiveInt,
          medianProcessingMs: positiveInt,
          medianEndToEndMs: positiveInt,
        })
        .refine((sample) => sample.minBytes <= sample.maxBytes && sample.medianProcessingMs <= sample.medianEndToEndMs)
        .array(),
    })
    .refine(
      ({ policy, runtimes }) =>
        policy.workerCapacity?.expectedRunsPerWindow === undefined ||
        runtimes.filter(({ environment }) => environment === 'WORKER').length === 1,
      'A paid Worker window requires exactly one Worker configuration',
    ),
});

export type SelectionProfile = z.infer<typeof selectionProfile>;
export type RunPriority = z.infer<typeof runPriority>;

export const evidence = z.enum(['MEASURED', 'LIMITED', 'UNAVAILABLE']);
export { predictedCostPattern } from './cost-model.types';
const money = z.string().regex(predictedCostPattern);
export const forecastBlockReason = z.enum(['NO_ELIGIBLE_RUNTIME', 'FORECAST_UNAVAILABLE']);
export const exclusionReason = z.enum([
  'OPERATION_UNSUPPORTED',
  'INPUT_TOO_LARGE',
  'TIMEOUT_EXCEEDED',
  'IMAGE_PIXEL_LIMIT_EXCEEDED',
  'IMAGE_DIMENSION_LIMIT_EXCEEDED',
  'MEMORY_LIMIT_EXCEEDED',
  'IMAGE_FORMAT_UNSUPPORTED',
]);
const candidate = z.object({
  id: z.uuid(),
  runtimeConfiguration,
  eligible: z.boolean(),
  exclusionReason: exclusionReason.nullable(),
  predictedMs: positiveInt.nullable(),
  predictedCost: money.nullable(),
  evidenceLevel: evidence,
  uncertaintyNote: z.string().nullable(),
  observationId: z.uuid().nullable(),
  sampleCount: nonnegativeInt,
  workerCapacity: workerCapacityEstimate.optional(),
});
export type DecisionCandidate = z.infer<typeof candidate>;

export const runtimeDecision = z.object({
  id: z.uuid(),
  executionId: z.uuid(),
  attempt: positiveInt,
  inputUploadId: z.uuid(),
  policyVersion: version,
  costModel: costModelVersion,
  createdAt: z.iso.datetime(),
  sealedAt: z.iso.datetime(),
  selectedCandidateId: z.uuid().nullable(),
  isFallback: z.boolean(),
  explanation: z.string(),
  candidates: candidate.array(),
  failureCode: forecastBlockReason.nullable(),
});
export type RuntimeDecision = z.infer<typeof runtimeDecision>;

const forecastAlternative = z.object({
  priority: runPriority,
  predictedMs: nonnegativeInt.nullable(),
  predictedCost: money.nullable(),
  evidenceLevel: evidence,
  uncertaintyNote: z.string().nullable(),
  launchAllowed: z.boolean(),
  blockingReason: forecastBlockReason.nullable(),
});
export type ForecastAlternative = z.infer<typeof forecastAlternative>;

export const forecastSet = z.object({
  id: z.uuid(),
  workflowVersionId: z.uuid(),
  inputUploadId: z.uuid(),
  policyVersionId: z.uuid(),
  costModelId: z.uuid(),
  generatedAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  currency: z.string(),
  rateDate: z.iso.date(),
  accountingScope: z.string(),
  alternatives: forecastAlternative.array().length(runPriority.options.length),
});
export type ForecastSet = z.infer<typeof forecastSet>;

export interface ForecastParams {
  ownerId: string;
  workflowVersionId: string;
  input: UploadSnapshot;
  steps: CreateRunSnapshot['steps'];
  matchingInputIds?: string[];
  csvShape?: CsvShape;
}

export interface SelectRuntimeInput {
  executionId: string;
  attempt: number;
  input: UploadSnapshot;
  operation: Operation;
  priority: RunPriority;
  profileId: string;
}

import { z } from 'zod';

import { csvDelimiter, operation } from './operation.types';
import type { UploadSnapshot } from './source-snapshots';

export const claimedAttempt = z.object({
  id: z.uuid(),
  executionId: z.uuid(),
  runId: z.uuid(),
  ownerId: z.uuid(),
  inputUploadId: z.uuid(),
  inputDelimiter: csvDelimiter.nullable(),
  operation,
  position: z.int().nonnegative(),
  wasClaimed: z.boolean(),
});
export type ClaimedAttempt = z.infer<typeof claimedAttempt> & { leaseToken: string };

export const attemptErrorCode = z.enum([
  'INPUT_CSV_INVALID',
  'INPUT_IMAGE_INVALID',
  'INPUT_COLUMN_MISSING',
  'INPUT_NUMBER_INVALID',
  'INPUT_COLUMN_CONFLICT',
  'INPUT_UNAVAILABLE',
  'OUTPUT_INVALID',
]);

export const attemptErrorMessages: Record<z.infer<typeof attemptErrorCode>, string> = {
  INPUT_IMAGE_INVALID: 'Invalid or unsupported image',
  INPUT_CSV_INVALID: 'Input CSV is invalid',
  INPUT_COLUMN_MISSING: 'Required column is missing',
  INPUT_NUMBER_INVALID: 'Filter column must contain a finite decimal number',
  INPUT_COLUMN_CONFLICT: 'Target column already exists',
  INPUT_UNAVAILABLE: 'Attempt input is unavailable',
  OUTPUT_INVALID: 'Output file could not be accepted',
};

export const executorRejectionCode = z.enum([
  'EXECUTOR_JOB_REJECTED',
  'EXECUTOR_JOB_TOO_LARGE',
  'EXECUTOR_CONFIGURATION_ERROR',
  'EXECUTOR_ENVIRONMENT_FAILED',
]);
type ExecutorRejectionCode = z.infer<typeof executorRejectionCode>;

export type CompletedAttempt =
  | { outcome: 'CANCELLED' }
  | { outcome: 'SUCCEEDED'; output: UploadSnapshot }
  | { outcome: 'FAILED'; code: z.infer<typeof attemptErrorCode> | ExecutorRejectionCode; message: string };

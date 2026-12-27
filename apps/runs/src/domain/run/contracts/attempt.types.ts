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
type ExecutorRejectionCode =
  'EXECUTOR_JOB_REJECTED' | 'EXECUTOR_JOB_TOO_LARGE' | 'EXECUTOR_CONFIGURATION_ERROR' | 'EXECUTOR_ENVIRONMENT_FAILED';

export type CompletedAttempt =
  | { outcome: 'CANCELLED' }
  | { outcome: 'SUCCEEDED'; output: UploadSnapshot }
  | { outcome: 'FAILED'; code: z.infer<typeof attemptErrorCode> | ExecutorRejectionCode; message: string };

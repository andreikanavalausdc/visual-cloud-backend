import { z } from 'zod';

import { resourceId } from '../run-identity.schema';
import { runPriority } from '../run-status.types';

export const createRunDTO = z.strictObject({
  workflow_version_id: resourceId,
  input_upload_id: resourceId,
  priority: runPriority,
  forecast_id: z.union([resourceId, z.literal('local')]).optional(),
  request_key: resourceId,
});

export const forecastDTO = z.strictObject({ input_upload_id: resourceId });

export const runHistoryDTO = z.strictObject({ workflow_id: resourceId, cursor: resourceId.optional() });

export const cancelRunDTO = z.strictObject({}).optional();

export const eventRevisionDTO = z
  .string()
  .regex(/^(0|[1-9][0-9]{0,9})$/)
  .transform(Number)
  .pipe(z.int32().nonnegative());

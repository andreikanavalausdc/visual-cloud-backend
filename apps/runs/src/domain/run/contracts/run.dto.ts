import { z } from 'zod';

import { resourceId, runPriority } from './run.types';

export const createRunDTO = z.strictObject({
  workflow_version_id: resourceId,
  input_upload_id: resourceId,
  priority: runPriority,
  forecast_id: z.union([resourceId, z.literal('local')]).optional(),
  request_key: resourceId,
});

export const forecastDTO = z.strictObject({ input_upload_id: resourceId });

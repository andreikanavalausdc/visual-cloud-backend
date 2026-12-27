import { z } from 'zod';

import { runtimeEnvironment } from '../../../selection/contracts/selection.types';

export const claimAwsAttemptDTO = z.strictObject({ environment: runtimeEnvironment });
export const cancellationProbeDTO = z.strictObject({ environment: z.union([z.literal('LOCAL'), runtimeEnvironment]) });
export const recordExecutorMeasurementDTO = z.strictObject({
  contract_version: z.literal(1),
  processing_ms: z.int().nonnegative(),
  actual_cpu_microseconds: z.int().nonnegative().optional(),
  environment: runtimeEnvironment,
});

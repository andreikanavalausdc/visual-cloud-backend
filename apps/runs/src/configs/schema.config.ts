import { z } from 'zod';

import { databaseEnvironment } from '../../../../libs/shared/src/configs/database.config';
import { httpOrigin, port, serviceToken } from '../../../../libs/shared/src/configs/env-schema';

export const stateMachineArn = z
  .string()
  .regex(/^arn:aws(?:-[a-z]+)*:states:[a-z0-9-]+:\d{12}:stateMachine:[A-Za-z0-9_-]{1,80}$/);

export const runsEnvironment = databaseEnvironment
  .extend({
    APP_ORIGIN: httpOrigin,
    AUTH_ORIGIN: httpOrigin.default('http://127.0.0.1:3000'),
    WORKFLOWS_ORIGIN: httpOrigin.default('http://127.0.0.1:3002'),
    UPLOADS_ORIGIN: httpOrigin.default('http://127.0.0.1:3003'),
    UPLOADS_INTERNAL_TOKEN: serviceToken,
    LOCAL_EXECUTOR_ORIGIN: httpOrigin.default('http://127.0.0.1:3005'),
    LOCAL_EXECUTOR_TOKEN: serviceToken,
    RUNS_ADAPTIVE_CSV: z.enum(['true', 'false']).optional(),
    RUNS_CANCELLATION: z.enum(['true', 'false']).optional(),
    AWS_STATE_MACHINE_ARN: stateMachineArn.optional(),
    AWS_EXECUTOR_TOKEN: serviceToken.optional(),
    APP_PORT: port.default(3004),
  })
  .refine((settings) => !settings.AWS_STATE_MACHINE_ARN || settings.AWS_EXECUTOR_TOKEN !== undefined, {
    path: ['AWS_EXECUTOR_TOKEN'],
  });

export type RunsEnvironment = z.infer<typeof runsEnvironment>;
export const RUNS_SETTINGS = Symbol('RUNS_SETTINGS');

export function usesAdaptiveCsv(
  settings: Pick<RunsEnvironment, 'RUNS_ADAPTIVE_CSV' | 'AWS_STATE_MACHINE_ARN'>,
): boolean {
  return settings.RUNS_ADAPTIVE_CSV === 'true' && !settings.AWS_STATE_MACHINE_ARN;
}

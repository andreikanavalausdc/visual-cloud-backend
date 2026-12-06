import type { z } from 'zod';

import { databaseEnvironment } from '../../../../libs/shared/src/configs/database.config';
import { httpOrigin, port, serviceToken } from '../../../../libs/shared/src/configs/env-schema';

export const runsEnvironment = databaseEnvironment.extend({
  APP_ORIGIN: httpOrigin,
  AUTH_ORIGIN: httpOrigin.default('http://127.0.0.1:3000'),
  WORKFLOWS_ORIGIN: httpOrigin.default('http://127.0.0.1:3002'),
  UPLOADS_ORIGIN: httpOrigin.default('http://127.0.0.1:3003'),
  UPLOADS_INTERNAL_TOKEN: serviceToken,
  LOCAL_EXECUTOR_ORIGIN: httpOrigin.default('http://127.0.0.1:3005'),
  LOCAL_EXECUTOR_TOKEN: serviceToken,
  APP_PORT: port.default(3004),
});

export type RunsEnvironment = z.infer<typeof runsEnvironment>;
export const RUNS_SETTINGS = Symbol('RUNS_SETTINGS');

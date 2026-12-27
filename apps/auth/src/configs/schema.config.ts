import { z } from 'zod';

import { databaseEnvironment } from '../../../../libs/shared/src/configs/database.config';
import { httpOrigin, port, serviceToken } from '../../../../libs/shared/src/configs/env-schema';

export const authEnvironment = databaseEnvironment.extend({
  APP_ORIGIN: httpOrigin,
  AUTH_SES_REGION: z.string().regex(/^[a-z]{2}(?:-[a-z]+)+-\d+$/),
  AUTH_SES_FROM: z.email().max(254),
  USERS_ORIGIN: httpOrigin.default('http://127.0.0.1:3001'),
  USERS_INTERNAL_TOKEN: serviceToken,
  APP_PORT: port.default(3000),
  AUTH_ADVERTISE_IMAGES: z.enum(['true', 'false']).optional(),
  AUTH_SELF_REGISTRATION: z.enum(['true', 'false']).optional(),
  AUTH_PASSWORD_RESET_EMAILS: z.enum(['true', 'false']).optional(),
  RUNS_CANCELLATION: z.enum(['true', 'false']).optional(),
});

export type AuthEnvironment = z.infer<typeof authEnvironment>;

import type { z } from 'zod';

import { databaseEnvironment } from '../../../../libs/shared/src/configs/database.config';
import { port, serviceToken } from '../../../../libs/shared/src/configs/env-schema';

export const usersEnvironment = databaseEnvironment.extend({
  USERS_INTERNAL_TOKEN: serviceToken,
  APP_PORT: port.default(3001),
});

export type UsersEnvironment = z.infer<typeof usersEnvironment>;

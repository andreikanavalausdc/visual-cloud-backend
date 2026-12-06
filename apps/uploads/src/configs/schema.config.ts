import { isAbsolute } from 'node:path';

import { z } from 'zod';

import { databaseEnvironment } from '../../../../libs/shared/src/configs/database.config';
import { httpOrigin, port, serviceToken } from '../../../../libs/shared/src/configs/env-schema';

export const uploadsEnvironment = databaseEnvironment.extend({
  APP_ORIGIN: httpOrigin,
  AUTH_ORIGIN: httpOrigin.default('http://127.0.0.1:3000'),
  APP_PORT: port.default(3003),
  UPLOADS_STORAGE_DIR: z.string().min(1).refine(isAbsolute, 'Use an absolute path'),
  UPLOADS_INTERNAL_TOKEN: serviceToken,
});

export type UploadsEnvironment = z.infer<typeof uploadsEnvironment>;
export const UPLOADS_SETTINGS = Symbol('UPLOADS_SETTINGS');

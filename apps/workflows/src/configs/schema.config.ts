import type { z } from 'zod';

import { databaseEnvironment } from '../../../../libs/shared/src/configs/database.config';
import { httpOrigin, port } from '../../../../libs/shared/src/configs/env-schema';

export const workflowsEnvironment = databaseEnvironment.extend({
  APP_ORIGIN: httpOrigin,
  AUTH_ORIGIN: httpOrigin.default('http://127.0.0.1:3000'),
  APP_PORT: port.default(3002),
});

export type WorkflowsEnvironment = z.infer<typeof workflowsEnvironment>;
export const WORKFLOWS_SETTINGS = Symbol('WORKFLOWS_SETTINGS');

import 'reflect-metadata';

import { reportStartupFailure } from '../../libs/bootstrap/src/http';
import { provisionServiceDatabase } from '../provision-service-database';

provisionServiceDatabase('UPLOADS').catch((error: unknown) =>
  reportStartupFailure('Uploads database provisioning', error),
);

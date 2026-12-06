import 'reflect-metadata';

import { reportStartupFailure } from '../../libs/bootstrap/src/http';
import { provisionServiceDatabase } from '../provision-service-database';

provisionServiceDatabase('WORKFLOWS').catch((error: unknown) =>
  reportStartupFailure('Workflows database provisioning', error),
);

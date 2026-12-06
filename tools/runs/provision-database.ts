import { reportStartupFailure } from '../../libs/bootstrap/src/http';
import { provisionServiceDatabase } from '../provision-service-database';

provisionServiceDatabase('RUNS').catch((error: unknown) => reportStartupFailure('Runs database provisioning', error));

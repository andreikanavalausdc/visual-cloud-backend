import { DataSource } from 'typeorm';

import type { DatabaseEnvironment } from '../../../../libs/shared/src/configs/database.config';
import { databaseOptions } from '../../../../libs/shared/src/configs/database.config';
import { CreateRuns1796515200003 } from '../database/migrations/1796515200003-create-runs';

export function runsDataSource(settings: DatabaseEnvironment): DataSource {
  return new DataSource({
    type: 'postgres',
    ...databaseOptions(settings),
    migrations: [CreateRuns1796515200003],
    migrationsTableName: 'runs_migrations',
    synchronize: false,
    installExtensions: false,
    connectTimeoutMS: 3000,
  });
}

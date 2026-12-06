import 'reflect-metadata';

import { authDataSource } from '../../apps/auth/src/configs/auth-data-source';
import { reportStartupFailure } from '../../libs/bootstrap/src/http';
import { databaseEnvironment } from '../../libs/shared/src/configs/database.config';

async function migrateAuth(): Promise<void> {
  const source = await authDataSource(databaseEnvironment.parse(process.env)).initialize();
  try {
    const applied = await source.runMigrations({ transaction: 'all' });
    console.log('Auth migrations applied: ' + applied.length);
  } finally {
    await source.destroy();
  }
}

migrateAuth().catch((error: unknown) => reportStartupFailure('Auth migration', error));

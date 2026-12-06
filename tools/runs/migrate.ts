import 'reflect-metadata';

import { runsDataSource } from '../../apps/runs/src/configs/runs-data-source';
import { reportStartupFailure } from '../../libs/bootstrap/src/http';
import { databaseEnvironment } from '../../libs/shared/src/configs/database.config';

async function migrateRuns(): Promise<void> {
  const source = await runsDataSource(databaseEnvironment.parse(process.env)).initialize();
  try {
    const applied = await source.runMigrations({ transaction: 'all' });
    console.log('Runs migrations applied: ' + applied.length);
  } finally {
    await source.destroy();
  }
}

migrateRuns().catch((error: unknown) => reportStartupFailure('Runs migration', error));

import 'reflect-metadata';

import { workflowsDataSource } from '../../apps/workflows/src/configs/workflows-data-source';
import { reportStartupFailure } from '../../libs/bootstrap/src/http';
import { databaseEnvironment } from '../../libs/shared/src/configs/database.config';

async function migrateWorkflows(): Promise<void> {
  const source = await workflowsDataSource(databaseEnvironment.parse(process.env)).initialize();
  try {
    const applied = await source.runMigrations({ transaction: 'all' });
    console.log('Workflows migrations applied: ' + applied.length);
  } finally {
    await source.destroy();
  }
}

migrateWorkflows().catch((error: unknown) => reportStartupFailure('Workflows migration', error));

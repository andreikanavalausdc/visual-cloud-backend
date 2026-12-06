import 'reflect-metadata';

import { uploadsDataSource } from '../../apps/uploads/src/configs/uploads-data-source';
import { reportStartupFailure } from '../../libs/bootstrap/src/http';
import { databaseEnvironment } from '../../libs/shared/src/configs/database.config';

async function migrateUploads(): Promise<void> {
  const source = await uploadsDataSource(databaseEnvironment.parse(process.env)).initialize();
  try {
    const applied = await source.runMigrations({ transaction: 'all' });
    console.log('Uploads migrations applied: ' + applied.length);
  } finally {
    await source.destroy();
  }
}

migrateUploads().catch((error: unknown) => reportStartupFailure('Uploads migration', error));

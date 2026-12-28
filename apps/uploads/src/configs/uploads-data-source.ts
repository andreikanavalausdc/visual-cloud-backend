import { DataSource } from 'typeorm';

import type { DatabaseEnvironment } from '../../../../libs/shared/src/configs/database.config';
import { databaseOptions } from '../../../../libs/shared/src/configs/database.config';
import { CreateUploads1796515200002 } from '../database/migrations/1796515200002-create-uploads';
import { AddImageUploads1796515200011 } from '../database/migrations/1796515200011-add-image-uploads';
import { AddJsonImports1796515200017 } from '../database/migrations/1796515200017-add-json-imports';
import { uploadSchema } from '../domain/upload/entities/upload.schema';

export function uploadsDataSource(settings: DatabaseEnvironment): DataSource {
  return new DataSource({
    type: 'postgres',
    ...databaseOptions(settings),
    entities: [uploadSchema],
    migrations: [CreateUploads1796515200002, AddImageUploads1796515200011, AddJsonImports1796515200017],
    migrationsTableName: 'uploads_migrations',
    synchronize: false,
    installExtensions: false,
    connectTimeoutMS: 3000,
  });
}

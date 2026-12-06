import { DataSource } from 'typeorm';

import type { DatabaseEnvironment } from '../../../../libs/shared/src/configs/database.config';
import { databaseOptions } from '../../../../libs/shared/src/configs/database.config';
import { userSchema } from '../domain/user/entities/user.schema';

export function usersDataSource(settings: DatabaseEnvironment): DataSource {
  return new DataSource({
    type: 'postgres',
    ...databaseOptions(settings),
    entities: [userSchema],
    synchronize: false,
    installExtensions: false,
    connectTimeoutMS: 3000,
  });
}

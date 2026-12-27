import { DataSource } from 'typeorm';

import type { DatabaseEnvironment } from '../../../../libs/shared/src/configs/database.config';
import { databaseOptions } from '../../../../libs/shared/src/configs/database.config';
import { CreateSessions1796515200000 } from '../database/migrations/1796515200000-create-sessions';
import { RevokeLegacySessions1796515200014 } from '../database/migrations/1796515200014-revoke-legacy-sessions';
import { SessionCredentialVersion1796515200015 } from '../database/migrations/1796515200015-session-credential-version';
import { sessionSchema } from '../domain/session/entities/session.schema';

export function authDataSource(settings: DatabaseEnvironment): DataSource {
  return new DataSource({
    type: 'postgres',
    ...databaseOptions(settings),
    schema: 'public',
    entities: [sessionSchema],
    migrations: [CreateSessions1796515200000, RevokeLegacySessions1796515200014, SessionCredentialVersion1796515200015],
    migrationsTableName: 'auth_migrations',
    synchronize: false,
    installExtensions: false,
    connectTimeoutMS: 3000,
  });
}

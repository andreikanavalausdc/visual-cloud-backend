import { DataSource } from 'typeorm';

import type { DatabaseEnvironment } from '../../../../libs/shared/src/configs/database.config';
import { databaseOptions } from '../../../../libs/shared/src/configs/database.config';
import { CreateWorkflows1796515200001 } from '../database/migrations/1796515200001-create-workflows';
import { AddImageOperations1796515200010 } from '../database/migrations/1796515200010-add-image-operations';
import { AddWorkflowPins1796515200013 } from '../database/migrations/1796515200013-add-workflow-pins';

export function workflowsDataSource(settings: DatabaseEnvironment): DataSource {
  return new DataSource({
    type: 'postgres',
    ...databaseOptions(settings),
    schema: 'public',
    migrations: [CreateWorkflows1796515200001, AddImageOperations1796515200010, AddWorkflowPins1796515200013],
    migrationsTableName: 'workflows_migrations',
    synchronize: false,
    installExtensions: false,
    connectTimeoutMS: 3000,
  });
}

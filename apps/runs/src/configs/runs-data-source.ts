import { DataSource } from 'typeorm';

import type { DatabaseEnvironment } from '../../../../libs/shared/src/configs/database.config';
import { databaseOptions } from '../../../../libs/shared/src/configs/database.config';
import { CreateRuns1796515200003 } from '../database/migrations/1796515200003-create-runs';
import { AddRuntimeSelection1796515200004 } from '../database/migrations/1796515200004-add-runtime-selection';
import { SealSelectionDecisions1796515200005 } from '../database/migrations/1796515200005-seal-selection-decisions';
import { AddAwsAttemptDelivery1796515200006 } from '../database/migrations/1796515200006-add-aws-attempt-delivery';
import { AddRunSnapshotEvents1796515200007 } from '../database/migrations/1796515200007-add-run-snapshot-events';
import { AddRunMeasurements1796515200008 } from '../database/migrations/1796515200008-add-run-measurements';
import { PublishBackfilledRunMeasurements1796515200009 } from '../database/migrations/1796515200009-publish-backfilled-run-measurements';
import { AddImageExecution1796515200012 } from '../database/migrations/1796515200012-add-image-execution';
import { AddRunCancellation1796515200016 } from '../database/migrations/1796515200016-add-run-cancellation';
import { IndexWorkflowRunHistory1796515200019 } from '../database/migrations/1796515200019-index-workflow-run-history';

export function runsDataSource(settings: DatabaseEnvironment): DataSource {
  return new DataSource({
    type: 'postgres',
    ...databaseOptions(settings),
    migrations: [
      CreateRuns1796515200003,
      AddRuntimeSelection1796515200004,
      SealSelectionDecisions1796515200005,
      AddAwsAttemptDelivery1796515200006,
      AddRunSnapshotEvents1796515200007,
      AddRunMeasurements1796515200008,
      PublishBackfilledRunMeasurements1796515200009,
      AddImageExecution1796515200012,
      AddRunCancellation1796515200016,
      IndexWorkflowRunHistory1796515200019,
    ],
    migrationsTableName: 'runs_migrations',
    synchronize: false,
    installExtensions: false,
    connectTimeoutMS: 3000,
  });
}

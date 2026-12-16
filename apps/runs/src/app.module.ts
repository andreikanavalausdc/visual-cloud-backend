import { Module } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder } from '@nestjs/swagger';
import { DataSource } from 'typeorm';

import { createHttpApp } from '../../../libs/bootstrap/src/http';
import { setupSwagger } from '../../../libs/bootstrap/src/swagger';
import { sessionCookieName } from '../../../libs/shared/src/contracts/session-cookie';
import { DatabaseShutdown } from '../../../libs/shared/src/database/database-shutdown';
import { AUTH_ORIGIN, AuthClient } from '../../../libs/shared/src/modules/auth-client/services/auth-client.service';
import { runsDataSource } from './configs/runs-data-source';
import type { RunsEnvironment } from './configs/schema.config';
import { RUNS_SETTINGS } from './configs/schema.config';
import { InternalAwsAttemptsController } from './domain/run/controllers/internal-aws-attempts.controller';
import { RunEventsStream } from './domain/run/controllers/run-events-stream';
import { RunsController } from './domain/run/controllers/runs.controller';
import { RunMeasurementsRepository } from './domain/run/repositories/run-measurements.repository';
import { RunsRepository } from './domain/run/repositories/runs.repository';
import { RunDeliveryService } from './domain/run/services/run-delivery.service';
import { RunExecutionService } from './domain/run/services/run-execution.service';
import { RunsService } from './domain/run/services/runs.service';
import { SelectionRepository } from './domain/selection/repositories/selection.repository';
import { SelectionService } from './domain/selection/services/selection.service';
import { AttemptDeliveryClient } from './modules/run-clients/services/attempt-delivery.client';
import { StepFunctionsService } from './modules/run-clients/services/step-functions.service';
import { UploadsClient } from './modules/run-clients/services/uploads.client';
import { WorkflowsClient } from './modules/run-clients/services/workflows.client';

@Module({})
class AppModule {}

export async function createRunsApp(settings: RunsEnvironment): Promise<NestExpressApplication> {
  const app = await createHttpApp(
    {
      module: AppModule,
      controllers: [RunsController, InternalAwsAttemptsController],
      providers: [
        { provide: RUNS_SETTINGS, useValue: settings },
        { provide: AUTH_ORIGIN, useValue: settings.AUTH_ORIGIN },
        { provide: DataSource, useFactory: () => runsDataSource(settings).initialize() },
        AuthClient,
        DatabaseShutdown,
        AttemptDeliveryClient,
        UploadsClient,
        WorkflowsClient,
        StepFunctionsService,
        RunsRepository,
        RunMeasurementsRepository,
        RunsService,
        RunEventsStream,
        SelectionRepository,
        SelectionService,
        RunDeliveryService,
        RunExecutionService,
      ],
    },
    settings.APP_ORIGIN,
  );

  const document = new DocumentBuilder()
    .setTitle('Visual Cloud Runs API')
    .setVersion('1.0')
    .addCookieAuth(sessionCookieName(settings.APP_ORIGIN), { type: 'apiKey', in: 'cookie' }, 'session')
    .build();
  setupSwagger(app, document, { withCredentials: true });
  return app;
}

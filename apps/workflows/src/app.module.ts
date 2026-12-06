import { Module } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder } from '@nestjs/swagger';
import { DataSource } from 'typeorm';

import { createHttpApp } from '../../../libs/bootstrap/src/http';
import { setupSwagger } from '../../../libs/bootstrap/src/swagger';
import { sessionCookieName } from '../../../libs/shared/src/contracts/session-cookie';
import { DatabaseShutdown } from '../../../libs/shared/src/database/database-shutdown';
import { AUTH_ORIGIN, AuthClient } from '../../../libs/shared/src/modules/auth-client/services/auth-client.service';
import type { WorkflowsEnvironment } from './configs/schema.config';
import { WORKFLOWS_SETTINGS } from './configs/schema.config';
import { workflowsDataSource } from './configs/workflows-data-source';
import { WorkflowsController } from './domain/workflow/controllers/workflows.controller';
import { WorkflowsRepository } from './domain/workflow/repositories/workflows.repository';
import { WorkflowsService } from './domain/workflow/services/workflows.service';

@Module({})
class AppModule {}

export async function createWorkflowsApp(config: WorkflowsEnvironment): Promise<NestExpressApplication> {
  const app = await createHttpApp(
    {
      module: AppModule,
      controllers: [WorkflowsController],
      providers: [
        { provide: WORKFLOWS_SETTINGS, useValue: config },
        { provide: AUTH_ORIGIN, useValue: config.AUTH_ORIGIN },
        { provide: DataSource, useFactory: () => workflowsDataSource(config).initialize() },
        DatabaseShutdown,
        AuthClient,
        WorkflowsRepository,
        WorkflowsService,
      ],
    },
    config.APP_ORIGIN,
    '256kb',
  );
  const document = new DocumentBuilder()
    .setTitle('Visual Cloud Workflows API')
    .setVersion('1.0')
    .addCookieAuth(sessionCookieName(config.APP_ORIGIN), { type: 'apiKey', in: 'cookie' }, 'session')
    .build();
  setupSwagger(app, document, { withCredentials: true });
  return app;
}

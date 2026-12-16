import { Module } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder } from '@nestjs/swagger';
import { DataSource } from 'typeorm';

import { createHttpApp } from '../../../libs/bootstrap/src/http';
import { setupSwagger } from '../../../libs/bootstrap/src/swagger';
import { DatabaseShutdown } from '../../../libs/shared/src/database/database-shutdown';
import type { UsersEnvironment } from './configs/schema.config';
import { usersDataSource } from './configs/users-data-source';
import { USERS_INTERNAL_TOKEN } from './domain/user/constants/users.constants';
import { UsersController } from './domain/user/controllers/users.controller';
import { InternalUsersGuard } from './domain/user/guards/internal-users.guard';
import { UsersRepository } from './domain/user/repositories/users.repository';
import { UsersService } from './domain/user/services/users.service';

@Module({})
class AppModule {}

export async function createUsersApp(config: UsersEnvironment): Promise<NestExpressApplication> {
  const app = await createHttpApp({
    module: AppModule,
    controllers: [UsersController],
    providers: [
      { provide: USERS_INTERNAL_TOKEN, useValue: config.USERS_INTERNAL_TOKEN },
      { provide: DataSource, useFactory: () => usersDataSource(config).initialize() },
      DatabaseShutdown,
      InternalUsersGuard,
      UsersRepository,
      UsersService,
    ],
  });
  const document = new DocumentBuilder()
    .setTitle('Visual Cloud Users API')
    .setDescription('Internal service-to-service API. Endpoints require a service bearer token.')
    .setVersion('1.0')
    .addBearerAuth({ type: 'http', scheme: 'bearer' }, 'users-internal')
    .build();
  setupSwagger(app, document, { supportedSubmitMethods: [] });
  return app;
}

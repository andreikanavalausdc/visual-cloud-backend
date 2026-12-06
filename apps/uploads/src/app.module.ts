import { Module } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder } from '@nestjs/swagger';
import { DataSource } from 'typeorm';

import { createHttpApp } from '../../../libs/bootstrap/src/http';
import { setupSwagger } from '../../../libs/bootstrap/src/swagger';
import { sessionCookieName } from '../../../libs/shared/src/contracts/session-cookie';
import { DatabaseShutdown } from '../../../libs/shared/src/database/database-shutdown';
import { AUTH_ORIGIN, AuthClient } from '../../../libs/shared/src/modules/auth-client/services/auth-client.service';
import type { UploadsEnvironment } from './configs/schema.config';
import { UPLOADS_SETTINGS } from './configs/schema.config';
import { uploadsDataSource } from './configs/uploads-data-source';
import { InternalUploadsController } from './domain/upload/controllers/internal-uploads.controller';
import { InternalUploadsGuard, UploadSessionGuard } from './domain/upload/controllers/upload-access.guard';
import { UploadFileInterceptor } from './domain/upload/controllers/upload-file.interceptor';
import { UploadsController } from './domain/upload/controllers/uploads.controller';
import { UploadsRepository } from './domain/upload/repositories/uploads.repository';
import { UploadsService } from './domain/upload/services/uploads.service';
import { FileStorageService } from './modules/file-storage/services/file-storage.service';

@Module({})
class AppModule {}

export async function createUploadsApp(config: UploadsEnvironment): Promise<NestExpressApplication> {
  const app = await createHttpApp(
    {
      module: AppModule,
      controllers: [UploadsController, InternalUploadsController],
      providers: [
        { provide: UPLOADS_SETTINGS, useValue: config },
        { provide: AUTH_ORIGIN, useValue: config.AUTH_ORIGIN },
        { provide: DataSource, useFactory: () => uploadsDataSource(config).initialize() },
        DatabaseShutdown,
        AuthClient,
        InternalUploadsGuard,
        UploadSessionGuard,
        UploadFileInterceptor,
        UploadsRepository,
        UploadsService,
        FileStorageService,
      ],
    },
    config.APP_ORIGIN,
  );
  const document = new DocumentBuilder()
    .setTitle('Visual Cloud Uploads API')
    .setVersion('1.0')
    .addCookieAuth(sessionCookieName(config.APP_ORIGIN), { type: 'apiKey', in: 'cookie' }, 'session')
    .build();
  setupSwagger(app, document, { withCredentials: true });
  return app;
}

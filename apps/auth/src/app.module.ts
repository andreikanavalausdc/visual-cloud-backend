import { Module } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder } from '@nestjs/swagger';
import { DataSource } from 'typeorm';

import { createHttpApp } from '../../../libs/bootstrap/src/http';
import { setupSwagger } from '../../../libs/bootstrap/src/swagger';
import { sessionCookieName } from '../../../libs/shared/src/contracts/session-cookie';
import { DatabaseShutdown } from '../../../libs/shared/src/database/database-shutdown';
import { authDataSource } from './configs/auth-data-source';
import type { AuthEnvironment } from './configs/schema.config';
import { AuthController } from './domain/auth/controllers/auth.controller';
import { AuthService } from './domain/auth/services/auth.service';
import { SessionsRepository } from './domain/session/repositories/sessions.repository';
import type { EmailTransport } from './modules/email/verification-mailer';
import { VerificationMailer } from './modules/email/verification-mailer';
import { AUTH_SETTINGS, UsersClient } from './modules/users-client/services/users-client.service';

@Module({})
class AppModule {}

export async function createAuthApp(
  config: AuthEnvironment,
  transport?: EmailTransport,
): Promise<NestExpressApplication> {
  const app = await createHttpApp(
    {
      module: AppModule,
      controllers: [AuthController],
      providers: [
        { provide: AUTH_SETTINGS, useValue: config },
        { provide: VerificationMailer, useFactory: () => new VerificationMailer(config, transport) },
        { provide: DataSource, useFactory: () => authDataSource(config).initialize() },
        DatabaseShutdown,
        AuthService,
        SessionsRepository,
        UsersClient,
      ],
    },
    config.APP_ORIGIN,
  );
  app.set('trust proxy', 'loopback');
  const document = new DocumentBuilder()
    .setTitle('Visual Cloud Auth API')
    .setDescription(
      'Open this UI at the exact APP_ORIGIN to try login and logout. The browser sends the Origin header and manages the session cookie automatically.',
    )
    .setVersion('1.0')
    .addCookieAuth(
      sessionCookieName(config.APP_ORIGIN),
      { type: 'apiKey', in: 'cookie', description: 'HttpOnly cookie set by login and sent by the browser.' },
      'session',
    )
    .build();
  setupSwagger(app, document, { withCredentials: true });
  return app;
}

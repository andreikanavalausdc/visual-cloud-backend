import { timingSafeEqual } from 'node:crypto';

import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { Inject, Injectable } from '@nestjs/common';
import { parse } from 'cookie';
import type { Request } from 'express';

import { RequestError } from '../../../../../../libs/bootstrap/src/http';
import { sessionCookieName } from '../../../../../../libs/shared/src/contracts/session-cookie';
import { AuthClient } from '../../../../../../libs/shared/src/modules/auth-client/services/auth-client.service';
import type { UploadsEnvironment } from '../../../configs/schema.config';
import { UPLOADS_SETTINGS } from '../../../configs/schema.config';

export interface UploadRequest extends Request {
  uploadOwnerId: string;
}

@Injectable()
export class UploadSessionGuard implements CanActivate {
  constructor(
    private readonly auth: AuthClient,
    @Inject(UPLOADS_SETTINGS) private readonly settings: UploadsEnvironment,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    const name = sessionCookieName(this.settings.APP_ORIGIN);
    const ownerId = await this.auth.getOwnerId(name, parse(request.headers.cookie ?? '')[name]);
    if (request.method === 'POST' && !this.allowsOrigin(request)) {
      throw new RequestError('ORIGIN_FORBIDDEN');
    }
    Object.assign(request, { uploadOwnerId: ownerId });
    return true;
  }

  private allowsOrigin(request: Request): boolean {
    const origin = request.get('origin');
    if (origin === this.settings.APP_ORIGIN) {
      return true;
    }

    const localOrigin = new URL(this.settings.APP_ORIGIN);
    const { localAddress, localPort } = request.socket;
    if (
      process.env.NODE_ENV === 'production' ||
      localOrigin.protocol !== 'http:' ||
      (localOrigin.hostname !== '127.0.0.1' && localOrigin.hostname !== 'localhost') ||
      localAddress !== '127.0.0.1' ||
      localPort === undefined
    ) {
      return false;
    }

    localOrigin.port = String(localPort);
    return origin === localOrigin.origin;
  }
}

@Injectable()
export class InternalUploadsGuard implements CanActivate {
  constructor(@Inject(UPLOADS_SETTINGS) private readonly settings: UploadsEnvironment) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const header = Buffer.from(request.get('authorization') ?? '');
    const expected = Buffer.from('Bearer ' + this.settings.UPLOADS_INTERNAL_TOKEN);
    if (header.length !== expected.length || !timingSafeEqual(header, expected)) {
      throw new RequestError('AUTH_REQUIRED');
    }
    return true;
  }
}

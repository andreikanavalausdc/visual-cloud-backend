import { timingSafeEqual } from 'node:crypto';

import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { Inject, Injectable } from '@nestjs/common';
import type { Request } from 'express';

import { RequestError } from '../../../../../../libs/bootstrap/src/http';
import { USERS_INTERNAL_TOKEN } from '../constants/users.constants';

@Injectable()
export class InternalUsersGuard implements CanActivate {
  constructor(@Inject(USERS_INTERNAL_TOKEN) private readonly token: string) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const header = Buffer.from(request.get('authorization') ?? '');
    const expected = Buffer.from('Bearer ' + this.token);
    if (header.length !== expected.length || !timingSafeEqual(header, expected)) {
      throw new RequestError('AUTH_REQUIRED');
    }
    return true;
  }
}

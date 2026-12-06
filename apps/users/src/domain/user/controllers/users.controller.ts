import { timingSafeEqual } from 'node:crypto';

import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { Body, Controller, Get, Header, HttpCode, Inject, Injectable, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';

import { RequestError } from '../../../../../../libs/bootstrap/src/http';
import { ApiHttpError } from '../../../../../../libs/bootstrap/src/swagger';
import type { UserReply } from '../../../../../../libs/shared/src/contracts/users.contract';
import { accountId, credentialsSchema } from '../../../../../../libs/shared/src/contracts/users.contract';
import {
  credentialsOpenApiSchema,
  userReplyOpenApiSchema,
} from '../../../../../../libs/shared/src/contracts/users.openapi';
import { UsersService } from '../services/users.service';

export const USERS_INTERNAL_TOKEN = Symbol('USERS_INTERNAL_TOKEN');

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

@Controller('internal/v1/users')
@UseGuards(InternalUsersGuard)
@ApiTags('Users')
@ApiBearerAuth('users-internal')
@ApiHttpError('INVALID_REQUEST')
@ApiHttpError('AUTH_REQUIRED')
@ApiHttpError('INTERNAL_ERROR')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Post('verify-credentials')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Verify credentials for an active account' })
  @ApiBody({ schema: credentialsOpenApiSchema })
  @ApiOkResponse({
    description: 'Public profile if credentials are valid and the account is active. Otherwise user is null.',
    schema: userReplyOpenApiSchema,
  })
  @ApiHttpError('REQUEST_TOO_LARGE')
  async verifyCredentials(@Body() payload: unknown): Promise<UserReply> {
    const input = credentialsSchema.safeParse(payload);
    if (!input.success) {
      throw new RequestError('INVALID_REQUEST');
    }
    return { user: await this.users.verifyCredentials(input.data) };
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Find an active account by ID' })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiOkResponse({
    description: 'Public profile if the account exists and is active. Otherwise user is null.',
    schema: userReplyOpenApiSchema,
  })
  async activeProfile(@Param('id') rawId: string): Promise<UserReply> {
    const id = accountId.safeParse(rawId);
    if (!id.success) {
      throw new RequestError('INVALID_REQUEST');
    }
    return { user: await this.users.findActiveProfile(id.data) };
  }
}

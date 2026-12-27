import { Body, Get, Header, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';

import { RequestError } from '../../../../../../libs/bootstrap/src/http';
import { ApiHttpError } from '../../../../../../libs/bootstrap/src/swagger';
import type { UserReply } from '../../../../../../libs/shared/src/contracts/users.contract';
import {
  accountId,
  credentialsSchema,
  registrationSchema,
} from '../../../../../../libs/shared/src/contracts/users.contract';
import { InternalController } from '../../../../../../libs/shared/src/decorators/internal-controller.decorator';
import { ApiGetActiveProfile, ApiRegisterAccount, ApiVerifyCredentials } from '../decorators/users-swagger.decorator';
import { InternalUsersGuard } from '../guards/internal-users.guard';
import { UsersService } from '../services/users.service';

@InternalController('users', 1)
@UseGuards(InternalUsersGuard)
@ApiTags('Users')
@ApiBearerAuth('users-internal')
@ApiHttpError('INVALID_REQUEST')
@ApiHttpError('AUTH_REQUIRED')
@ApiHttpError('INTERNAL_ERROR')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Post('register')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiRegisterAccount()
  async register(@Body() payload: unknown): Promise<UserReply> {
    const input = registrationSchema.safeParse(payload);
    if (!input.success) {
      throw new RequestError('INVALID_REQUEST');
    }
    return { user: await this.users.register(input.data) };
  }

  @Post('verify-credentials')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiVerifyCredentials()
  async verifyCredentials(@Body() payload: unknown): Promise<UserReply> {
    const input = credentialsSchema.safeParse(payload);
    if (!input.success) {
      throw new RequestError('INVALID_REQUEST');
    }
    return { user: await this.users.verifyCredentials(input.data) };
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  @ApiGetActiveProfile()
  async activeProfile(@Param('id') rawId: string): Promise<UserReply> {
    const id = accountId.safeParse(rawId);
    if (!id.success) {
      throw new RequestError('INVALID_REQUEST');
    }
    return { user: await this.users.findActiveProfile(id.data) };
  }
}

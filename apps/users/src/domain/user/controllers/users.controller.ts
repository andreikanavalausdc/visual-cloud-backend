import { Body, Get, Header, Headers, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';

import { RequestError } from '../../../../../../libs/bootstrap/src/http';
import { ApiHttpError } from '../../../../../../libs/bootstrap/src/swagger';
import type {
  CredentialReply,
  PasswordResetResult,
  UserReply,
} from '../../../../../../libs/shared/src/contracts/users.contract';
import {
  accountId,
  credentialsSchema,
  credentialVersionHeader,
  internalPasswordResetSchema,
  internalRegistrationSchema,
  issueVerificationSchema,
  profileUpdateSchema,
  verificationDigestSchema,
} from '../../../../../../libs/shared/src/contracts/users.contract';
import { InternalController } from '../../../../../../libs/shared/src/decorators/internal-controller.decorator';
import {
  ApiEmailVerification,
  ApiGetActiveProfile,
  ApiPasswordReset,
  ApiRegisterAccount,
  ApiUpdateProfile,
  ApiVerifyCredentials,
} from '../decorators/users-swagger.decorator';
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
    const input = internalRegistrationSchema.safeParse(payload);
    if (!input.success) {
      throw new RequestError('INVALID_REQUEST');
    }
    return { user: await this.users.register(input.data) };
  }

  @Post('verify-credentials')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiVerifyCredentials()
  async verifyCredentials(@Body() payload: unknown): Promise<CredentialReply> {
    const input = credentialsSchema.safeParse(payload);
    if (!input.success) {
      throw new RequestError('INVALID_REQUEST');
    }
    return this.users.verifyCredentials(input.data);
  }

  @Post('email-verification/issue')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiEmailVerification('issue')
  async issueVerification(@Body() payload: unknown): Promise<{ success: boolean }> {
    const input = issueVerificationSchema.safeParse(payload);
    if (!input.success) throw new RequestError('INVALID_REQUEST');
    return { success: await this.users.issueEmailVerification(input.data.email, input.data.token_hash) };
  }

  @Post('email-verification/confirm')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiEmailVerification('confirm')
  async confirmEmail(@Body() payload: unknown): Promise<{ success: boolean }> {
    const input = verificationDigestSchema.safeParse(payload);
    if (!input.success) throw new RequestError('INVALID_REQUEST');
    return { success: await this.users.confirmEmail(input.data.token_hash) };
  }

  @Post('password-reset/issue')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiPasswordReset('issue')
  async issuePasswordReset(@Body() payload: unknown): Promise<{ success: boolean }> {
    const input = issueVerificationSchema.safeParse(payload);
    if (!input.success) throw new RequestError('INVALID_REQUEST');
    return { success: await this.users.issuePasswordReset(input.data.email, input.data.token_hash) };
  }

  @Post('password-reset/confirm')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiPasswordReset('confirm')
  async resetPassword(@Body() payload: unknown): Promise<{ reset: PasswordResetResult | null }> {
    const input = internalPasswordResetSchema.safeParse(payload);
    if (!input.success) throw new RequestError('INVALID_REQUEST');
    return { reset: await this.users.resetPassword(input.data.token_hash, input.data.new_password) };
  }

  @Post(':id/profile')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiUpdateProfile()
  async updateProfile(
    @Param('id') rawId: string,
    @Body() payload: unknown,
    @Headers('x-credential-version') rawVersion: unknown,
  ): Promise<UserReply> {
    const id = accountId.safeParse(rawId);
    const version = credentialVersionHeader.safeParse(rawVersion);
    const changes = profileUpdateSchema.safeParse(payload);
    if (!id.success || !changes.success || !version.success) throw new RequestError('INVALID_REQUEST');
    return { user: await this.users.updateProfile(id.data, changes.data, version.data) };
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  @ApiGetActiveProfile()
  async activeProfile(
    @Param('id') rawId: string,
    @Headers('x-credential-version') rawVersion: unknown,
  ): Promise<UserReply> {
    const id = accountId.safeParse(rawId);
    const version = credentialVersionHeader.safeParse(rawVersion);
    if (!id.success || !version.success) {
      throw new RequestError('INVALID_REQUEST');
    }
    return { user: await this.users.findActiveProfile(id.data, version.data) };
  }
}

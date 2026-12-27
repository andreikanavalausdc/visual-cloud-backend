import { Inject, Injectable } from '@nestjs/common';
import type { z } from 'zod';

import type { UserProfile, VerifyCredentialsInput } from '../../../../../../libs/shared/src/contracts/user-profile';
import type {
  CredentialReply,
  InternalRegistration,
  PasswordResetResult,
  ProfileUpdate,
} from '../../../../../../libs/shared/src/contracts/users.contract';
import {
  credentialReplySchema,
  passwordResetReplySchema,
  userReplySchema,
  verificationResultSchema,
} from '../../../../../../libs/shared/src/contracts/users.contract';
import type { AuthEnvironment } from '../../../configs/schema.config';
import { AuthError } from '../../../domain/auth/exceptions/auth.error';

export const AUTH_SETTINGS = Symbol('AUTH_SETTINGS');

@Injectable()
export class UsersClient {
  constructor(@Inject(AUTH_SETTINGS) private readonly settings: AuthEnvironment) {}

  verifyCredentials(input: VerifyCredentialsInput): Promise<CredentialReply> {
    return this.request('/internal/v1/users/verify-credentials', credentialReplySchema, input);
  }

  async register(input: InternalRegistration): Promise<UserProfile | null> {
    return (await this.request('/internal/v1/users/register', userReplySchema, input)).user;
  }

  async issueEmailVerification(email: string, digest: string): Promise<boolean> {
    return (
      await this.request('/internal/v1/users/email-verification/issue', verificationResultSchema, {
        email,
        token_hash: digest,
      })
    ).success;
  }

  async confirmEmail(digest: string): Promise<boolean> {
    return (
      await this.request('/internal/v1/users/email-verification/confirm', verificationResultSchema, {
        token_hash: digest,
      })
    ).success;
  }

  async issuePasswordReset(email: string, digest: string): Promise<boolean> {
    return (
      await this.request('/internal/v1/users/password-reset/issue', verificationResultSchema, {
        email,
        token_hash: digest,
      })
    ).success;
  }

  async resetPassword(digest: string, newPassword: string): Promise<PasswordResetResult | null> {
    return (
      await this.request('/internal/v1/users/password-reset/confirm', passwordResetReplySchema, {
        token_hash: digest,
        new_password: newPassword,
      })
    ).reset;
  }

  async findActiveProfile(id: string, version: number): Promise<UserProfile | null> {
    return (await this.request('/internal/v1/users/' + encodeURIComponent(id), userReplySchema, undefined, version))
      .user;
  }

  async updateProfile(id: string, changes: ProfileUpdate, version: number): Promise<UserProfile | null> {
    return (
      await this.request('/internal/v1/users/' + encodeURIComponent(id) + '/profile', userReplySchema, changes, version)
    ).user;
  }

  private async request<T>(path: string, schema: z.ZodType<T>, payload?: object, version?: number): Promise<T> {
    try {
      const headers = {
        Authorization: 'Bearer ' + this.settings.USERS_INTERNAL_TOKEN,
        ...(version !== undefined && { 'X-Credential-Version': String(version) }),
      };
      const response = await fetch(new URL(path, this.settings.USERS_ORIGIN), {
        signal: AbortSignal.timeout(3000),
        redirect: 'error',
        ...(payload
          ? {
              method: 'POST',
              headers: { ...headers, 'Content-Type': 'application/json' },
              body: JSON.stringify(payload),
            }
          : { headers }),
      });
      if (!response.ok) {
        throw new Error('Users returned an unsuccessful status');
      }
      const result: unknown = await response.json();
      return schema.parse(result);
    } catch (error) {
      throw new AuthError('SERVICE_UNAVAILABLE', { cause: error });
    }
  }
}

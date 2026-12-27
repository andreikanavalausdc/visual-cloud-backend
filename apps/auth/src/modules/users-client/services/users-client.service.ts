import { Inject, Injectable } from '@nestjs/common';

import type { UserProfile, VerifyCredentialsInput } from '../../../../../../libs/shared/src/contracts/user-profile';
import type { ProfileUpdate, RegistrationInput } from '../../../../../../libs/shared/src/contracts/users.contract';
import { userReplySchema } from '../../../../../../libs/shared/src/contracts/users.contract';
import type { AuthEnvironment } from '../../../configs/schema.config';
import { AuthError } from '../../../domain/auth/exceptions/auth.error';

export const AUTH_SETTINGS = Symbol('AUTH_SETTINGS');

@Injectable()
export class UsersClient {
  constructor(@Inject(AUTH_SETTINGS) private readonly settings: AuthEnvironment) {}

  verifyCredentials(input: VerifyCredentialsInput): Promise<UserProfile | null> {
    return this.request('/internal/v1/users/verify-credentials', input);
  }

  register(input: RegistrationInput): Promise<UserProfile | null> {
    return this.request('/internal/v1/users/register', input);
  }

  findActiveProfile(id: string): Promise<UserProfile | null> {
    return this.request('/internal/v1/users/' + encodeURIComponent(id));
  }

  updateProfile(id: string, changes: ProfileUpdate): Promise<UserProfile | null> {
    return this.request('/internal/v1/users/' + encodeURIComponent(id) + '/profile', changes);
  }

  private async request(
    path: string,
    payload?: VerifyCredentialsInput | RegistrationInput | ProfileUpdate,
  ): Promise<UserProfile | null> {
    try {
      const headers = { Authorization: 'Bearer ' + this.settings.USERS_INTERNAL_TOKEN };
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
      return userReplySchema.parse(result).user;
    } catch (error) {
      throw new AuthError('SERVICE_UNAVAILABLE', { cause: error });
    }
  }
}

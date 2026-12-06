import { Inject, Injectable } from '@nestjs/common';

import { RequestError } from '../../../../../../libs/bootstrap/src/http';
import type { Credentials, PublicUser } from '../../../../../../libs/shared/src/contracts/users.contract';
import { userReplySchema } from '../../../../../../libs/shared/src/contracts/users.contract';
import type { AuthEnvironment } from '../../../configs/schema.config';

export const AUTH_SETTINGS = Symbol('AUTH_SETTINGS');

@Injectable()
export class UsersClient {
  constructor(@Inject(AUTH_SETTINGS) private readonly settings: AuthEnvironment) {}

  verifyCredentials(input: Credentials): Promise<PublicUser | null> {
    return this.request('/internal/v1/users/verify-credentials', input);
  }

  findActiveProfile(id: string): Promise<PublicUser | null> {
    return this.request('/internal/v1/users/' + encodeURIComponent(id));
  }

  private async request(path: string, credentials?: Credentials): Promise<PublicUser | null> {
    try {
      const headers = { Authorization: 'Bearer ' + this.settings.USERS_INTERNAL_TOKEN };
      const response = await fetch(new URL(path, this.settings.USERS_ORIGIN), {
        signal: AbortSignal.timeout(3000),
        redirect: 'error',
        ...(credentials
          ? {
              method: 'POST',
              headers: { ...headers, 'Content-Type': 'application/json' },
              body: JSON.stringify(credentials),
            }
          : { headers }),
      });
      if (!response.ok) {
        throw new Error('Users returned an unsuccessful status');
      }
      const result: unknown = await response.json();
      return userReplySchema.parse(result).user;
    } catch (error) {
      throw new RequestError('SERVICE_UNAVAILABLE', { cause: error });
    }
  }
}

import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';

import { RequestError } from '../../../../../bootstrap/src/http';

const authSession = z.object({ user: z.object({ id: z.uuid() }) });
const sessionToken = /^[A-Za-z0-9_-]{43}$/;

export const AUTH_ORIGIN = Symbol('AUTH_ORIGIN');

@Injectable()
export class AuthClient {
  constructor(@Inject(AUTH_ORIGIN) private readonly origin: string) {}

  async getOwnerId(cookieName: string, token: string | undefined): Promise<string> {
    if (token === undefined || !sessionToken.test(token)) {
      throw new RequestError('AUTH_REQUIRED');
    }

    try {
      const response = await fetch(this.origin + '/api/v1/auth/session', {
        headers: { Cookie: cookieName + '=' + token },
        redirect: 'error',
        signal: AbortSignal.timeout(3000),
      });
      if (response.status === 401) {
        await response.body?.cancel();
        throw new RequestError('AUTH_REQUIRED');
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new RequestError('SERVICE_UNAVAILABLE');
      }
      const payload: unknown = await response.json();
      return authSession.parse(payload).user.id;
    } catch (error) {
      if (error instanceof RequestError) {
        throw error;
      }
      throw new RequestError('SERVICE_UNAVAILABLE', { cause: error });
    }
  }
}

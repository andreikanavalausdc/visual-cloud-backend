import { createHash, randomBytes } from 'node:crypto';

import { Injectable } from '@nestjs/common';

import { RequestError } from '../../../../../../libs/bootstrap/src/http';
import type { Credentials, PublicUser } from '../../../../../../libs/shared/src/contracts/users.contract';
import { UsersClient } from '../../../modules/users-client/services/users-client.service';
import { SessionsRepository } from '../../session/repositories/sessions.repository';

export const sessionLifetimeMs = 8 * 60 * 60 * 1000;

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

@Injectable()
export class AuthService {
  constructor(
    private readonly users: UsersClient,
    private readonly sessions: SessionsRepository,
  ) {}

  async login(input: Credentials, previous: string | undefined): Promise<{ user: PublicUser; token: string }> {
    const user = await this.users.verifyCredentials(input);
    if (user === null) {
      throw new RequestError('INVALID_CREDENTIALS');
    }

    const token = randomBytes(32).toString('base64url');
    await this.sessions.create(
      hashToken(token),
      user.id,
      new Date(Date.now() + sessionLifetimeMs),
      previous === undefined ? undefined : hashToken(previous),
    );
    return { user, token };
  }

  async session(token: string | undefined): Promise<PublicUser> {
    if (token === undefined) {
      throw new RequestError('AUTH_REQUIRED');
    }
    const digest = hashToken(token);
    const id = await this.sessions.findUser(digest);
    if (id === null) {
      throw new RequestError('AUTH_REQUIRED');
    }
    const user = await this.users.findActiveProfile(id);
    if (user === null) {
      await this.sessions.revoke(digest);
      throw new RequestError('AUTH_REQUIRED');
    }
    return user;
  }

  async logout(token: string | undefined): Promise<void> {
    if (token !== undefined) {
      await this.sessions.revoke(hashToken(token));
    }
  }
}

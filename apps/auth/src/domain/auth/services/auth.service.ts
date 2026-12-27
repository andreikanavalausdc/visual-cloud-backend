import { createHash, randomBytes } from 'node:crypto';

import { Injectable } from '@nestjs/common';

import type { UserProfile, VerifyCredentialsInput } from '../../../../../../libs/shared/src/contracts/user-profile';
import type { ProfileUpdate, RegistrationInput } from '../../../../../../libs/shared/src/contracts/users.contract';
import { VerificationMailer } from '../../../modules/email/verification-mailer';
import { UsersClient } from '../../../modules/users-client/services/users-client.service';
import { SessionsRepository } from '../../session/repositories/sessions.repository';
import { AuthError } from '../exceptions/auth.error';

export const sessionLifetimeMs = 8 * 60 * 60 * 1000;

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

@Injectable()
export class AuthService {
  constructor(
    private readonly users: UsersClient,
    private readonly sessions: SessionsRepository,
    private readonly mailer: VerificationMailer,
  ) {}

  async register(input: RegistrationInput): Promise<boolean> {
    const token = randomBytes(32).toString('base64url');
    const user = await this.users.register({ ...input, token_hash: hashToken(token) });
    if (!user) return false;
    this.mailer.deliver(user.email, token);
    return true;
  }

  async resendVerification(email: string): Promise<void> {
    const token = randomBytes(32).toString('base64url');
    if (await this.users.issueEmailVerification(email, hashToken(token))) {
      this.mailer.deliver(email, token);
    }
  }

  confirmEmail(token: string): Promise<boolean> {
    return this.users.confirmEmail(hashToken(token));
  }

  async login(
    input: VerifyCredentialsInput,
    previous: string | undefined,
  ): Promise<{ user: UserProfile; token: string }> {
    const result = await this.users.verifyCredentials(input);
    if (result.email_verified === false) throw new AuthError('EMAIL_VERIFICATION_REQUIRED');
    const { user } = result;
    if (user === null) {
      throw new AuthError('INVALID_CREDENTIALS');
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

  session(token: string | undefined): Promise<UserProfile> {
    return this.withSession(token, (id) => this.users.findActiveProfile(id));
  }

  updateProfile(token: string | undefined, changes: ProfileUpdate): Promise<UserProfile> {
    return this.withSession(token, (id) => this.users.updateProfile(id, changes));
  }

  private async withSession(
    token: string | undefined,
    action: (id: string) => Promise<UserProfile | null>,
  ): Promise<UserProfile> {
    if (token === undefined) {
      throw new AuthError('AUTH_REQUIRED');
    }
    const digest = hashToken(token);
    const id = await this.sessions.findUser(digest);
    if (id === null) {
      throw new AuthError('AUTH_REQUIRED');
    }
    const user = await action(id);
    if (user === null) {
      await this.sessions.revoke(digest);
      throw new AuthError('AUTH_REQUIRED');
    }
    if (user.id !== id) throw new AuthError('SERVICE_UNAVAILABLE');
    return user;
  }

  async logout(token: string | undefined): Promise<void> {
    if (token !== undefined) {
      await this.sessions.revoke(hashToken(token));
    }
  }
}

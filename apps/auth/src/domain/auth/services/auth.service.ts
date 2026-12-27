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

  async requestPasswordReset(email: string): Promise<void> {
    const token = randomBytes(32).toString('base64url');
    if (await this.users.issuePasswordReset(email, hashToken('password-reset:' + token))) {
      this.mailer.deliverPasswordReset(email, token);
    }
  }

  async resetPassword(token: string, newPassword: string): Promise<boolean> {
    const reset = await this.users.resetPassword(hashToken('password-reset:' + token), newPassword);
    if (!reset) return false;
    // Users already invalidated every old session in the password transaction.
    // Deleting rows is best effort, and must preserve any concurrent new login.
    await this.sessions.revokeOlder(reset.user_id, reset.credential_version).catch(() => {
      console.error('Auth: stale session cleanup failed');
    });
    return true;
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
      result.credential_version,
      new Date(Date.now() + sessionLifetimeMs),
      previous === undefined ? undefined : hashToken(previous),
    );
    return { user, token };
  }

  session(token: string | undefined): Promise<UserProfile> {
    return this.withSession(token, (id, version) => this.users.findActiveProfile(id, version));
  }

  updateProfile(token: string | undefined, changes: ProfileUpdate): Promise<UserProfile> {
    return this.withSession(token, (id, version) => this.users.updateProfile(id, changes, version));
  }

  private async withSession(
    token: string | undefined,
    action: (id: string, version: number) => Promise<UserProfile | null>,
  ): Promise<UserProfile> {
    if (token === undefined) {
      throw new AuthError('AUTH_REQUIRED');
    }
    const digest = hashToken(token);
    const session = await this.sessions.findSession(digest);
    if (session === null) {
      throw new AuthError('AUTH_REQUIRED');
    }
    const user = await action(session.userId, session.credentialVersion);
    if (user === null) {
      await this.sessions.revoke(digest);
      throw new AuthError('AUTH_REQUIRED');
    }
    if (user.id !== session.userId) throw new AuthError('SERVICE_UNAVAILABLE');
    return user;
  }

  async logout(token: string | undefined): Promise<void> {
    if (token !== undefined) {
      await this.sessions.revoke(hashToken(token));
    }
  }
}

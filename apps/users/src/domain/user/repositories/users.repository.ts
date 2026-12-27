import { Injectable } from '@nestjs/common';
import { DataSource, IsNull, Not } from 'typeorm';
import { z } from 'zod';

import type { UserProfile } from '../../../../../../libs/shared/src/contracts/user-profile';
import type { PasswordResetResult, ProfileUpdate } from '../../../../../../libs/shared/src/contracts/users.contract';
import {
  passwordResetResult,
  publicUserSchema,
  verificationResultSchema,
} from '../../../../../../libs/shared/src/contracts/users.contract';
import type { User } from '../entities/user.schema';
import { userSchema } from '../entities/user.schema';

@Injectable()
export class UsersRepository {
  constructor(private readonly source: DataSource) {}

  async registerAccount(
    profile: Pick<UserProfile, 'email' | 'username'>,
    passwordHash: string,
    digest: string,
  ): Promise<UserProfile | null> {
    return this.source.transaction(async (manager) => {
      const created: unknown = await manager.query('SELECT * FROM app.register_account($1, $2, $3)', [
        profile.email,
        profile.username,
        passwordHash,
      ]);
      const account = z.array(publicUserSchema).parse(created)[0];
      if (!account) return null;
      if (!(await this.issueEmailVerification(account.email, digest, manager))) {
        throw new Error('Could not initialize email verification');
      }
      return account;
    });
  }

  async issueEmailVerification(email: string, digest: string, manager = this.source.manager): Promise<boolean> {
    const rows: unknown = await manager.query('SELECT app.issue_email_verification($1, $2) AS success', [
      email,
      digest,
    ]);
    return z.tuple([verificationResultSchema]).parse(rows)[0].success;
  }

  async confirmEmail(digest: string): Promise<boolean> {
    const rows: unknown = await this.source.query('SELECT app.confirm_email($1) AS success', [digest]);
    return z.tuple([verificationResultSchema]).parse(rows)[0].success;
  }

  async issuePasswordReset(email: string, digest: string): Promise<boolean> {
    const rows: unknown = await this.source.query('SELECT app.issue_password_reset($1, $2) AS success', [
      email,
      digest,
    ]);
    return z.tuple([verificationResultSchema]).parse(rows)[0].success;
  }

  async resetPassword(digest: string, passwordHash: string): Promise<PasswordResetResult | null> {
    const rows: unknown = await this.source.query('SELECT * FROM app.reset_password($1, $2)', [digest, passwordHash]);
    return z.array(passwordResetResult).max(1).parse(rows)[0] ?? null;
  }

  async updateProfile(id: string, changes: ProfileUpdate, credentialVersion: number): Promise<UserProfile | null> {
    const rows: unknown = await this.source.query(
      'SELECT jsonb_strip_nulls(to_jsonb(profile)) AS updated FROM app.update_profile($1, $2, $3) AS profile',
      [id, JSON.stringify(changes), credentialVersion],
    );
    return z.array(z.object({ updated: publicUserSchema })).parse(rows)[0]?.updated ?? null;
  }

  findForAuthentication(email: string): Promise<User | null> {
    return this.source
      .getRepository(userSchema)
      .createQueryBuilder('account')
      .addSelect('account.passwordHash')
      .where({ email, isActive: true })
      .getOne();
  }

  findActive(id: string, credentialVersion: number): Promise<User | null> {
    return this.source
      .getRepository(userSchema)
      .findOneBy({ id, credentialVersion, isActive: true, emailVerifiedAt: Not(IsNull()) });
  }
}

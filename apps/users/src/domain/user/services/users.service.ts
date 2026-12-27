import { Injectable } from '@nestjs/common';

import type { UserProfile, VerifyCredentialsInput } from '../../../../../../libs/shared/src/contracts/user-profile';
import type {
  CredentialReply,
  InternalRegistration,
  PasswordResetResult,
  ProfileUpdate,
} from '../../../../../../libs/shared/src/contracts/users.contract';
import { hashPassword, verifyPassword } from '../../../modules/password-hashing/password';
import type { User } from '../entities/user.schema';
import { UsersRepository } from '../repositories/users.repository';

function publicProfile(user: User): UserProfile {
  return {
    id: user.id,
    email: user.email,
    username: user.username,
    ...(user.displayName !== null && { display_name: user.displayName }),
    ...(user.avatarColor !== null && { avatar_color: user.avatarColor }),
  };
}

@Injectable()
export class UsersService {
  constructor(private readonly users: UsersRepository) {}

  async register(input: InternalRegistration): Promise<UserProfile | null> {
    return this.users.registerAccount(input, await hashPassword(input.password), input.token_hash);
  }

  async verifyCredentials(input: VerifyCredentialsInput): Promise<CredentialReply> {
    const user = await this.users.findForAuthentication(input.email);
    const valid = await verifyPassword(input.password, user?.passwordHash);
    if (!user || !valid) return { user: null };
    if (!user.emailVerifiedAt) return { user: null, email_verified: false };
    // A reset may commit while the password is being checked.
    const current = await this.users.findActive(user.id, user.credentialVersion);
    if (!current) return { user: null };
    return { user: publicProfile(current), email_verified: true, credential_version: current.credentialVersion };
  }

  issueEmailVerification(email: string, digest: string): Promise<boolean> {
    return this.users.issueEmailVerification(email, digest);
  }

  confirmEmail(digest: string): Promise<boolean> {
    return this.users.confirmEmail(digest);
  }

  issuePasswordReset(email: string, digest: string): Promise<boolean> {
    return this.users.issuePasswordReset(email, digest);
  }

  async resetPassword(digest: string, newPassword: string): Promise<PasswordResetResult | null> {
    return this.users.resetPassword(digest, await hashPassword(newPassword));
  }

  updateProfile(id: string, changes: ProfileUpdate, credentialVersion: number): Promise<UserProfile | null> {
    return this.users.updateProfile(id, changes, credentialVersion);
  }

  async findActiveProfile(id: string, credentialVersion: number): Promise<UserProfile | null> {
    const user = await this.users.findActive(id, credentialVersion);
    return user && publicProfile(user);
  }
}

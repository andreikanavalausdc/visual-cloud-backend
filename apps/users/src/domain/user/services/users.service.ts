import { Injectable } from '@nestjs/common';

import type { UserProfile, VerifyCredentialsInput } from '../../../../../../libs/shared/src/contracts/user-profile';
import type { RegistrationInput } from '../../../../../../libs/shared/src/contracts/users.contract';
import { hashPassword, verifyPassword } from '../../../modules/password-hashing/password';
import type { User } from '../entities/user.schema';
import { UsersRepository } from '../repositories/users.repository';

function publicProfile(user: User): UserProfile {
  return { id: user.id, email: user.email, username: user.username };
}

@Injectable()
export class UsersService {
  constructor(private readonly users: UsersRepository) {}

  async register(input: RegistrationInput): Promise<UserProfile | null> {
    return this.users.registerAccount(input, await hashPassword(input.password));
  }

  async verifyCredentials(input: VerifyCredentialsInput): Promise<UserProfile | null> {
    const user = await this.users.findForAuthentication(input.email);
    const valid = await verifyPassword(input.password, user?.passwordHash);
    return user && valid ? publicProfile(user) : null;
  }

  async findActiveProfile(id: string): Promise<UserProfile | null> {
    const user = await this.users.findActive(id);
    return user && publicProfile(user);
  }
}

import { Injectable } from '@nestjs/common';

import type { Credentials, PublicUser } from '../../../../../../libs/shared/src/contracts/users.contract';
import { verifyPassword } from '../../../modules/password-hashing/password';
import type { User } from '../entities/user.schema';
import { UsersRepository } from '../repositories/users.repository';

function publicProfile(user: User): PublicUser {
  return { id: user.id, email: user.email, username: user.username };
}

@Injectable()
export class UsersService {
  constructor(private readonly users: UsersRepository) {}

  async verifyCredentials(input: Credentials): Promise<PublicUser | null> {
    const user = await this.users.findForAuthentication(input.email);
    const valid = await verifyPassword(input.password, user?.passwordHash);
    return user && valid ? publicProfile(user) : null;
  }

  async findActiveProfile(id: string): Promise<PublicUser | null> {
    const user = await this.users.findActive(id);
    return user && publicProfile(user);
  }
}

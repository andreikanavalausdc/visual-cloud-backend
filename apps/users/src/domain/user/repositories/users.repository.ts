import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { z } from 'zod';

import type { UserProfile } from '../../../../../../libs/shared/src/contracts/user-profile';
import { publicUserSchema } from '../../../../../../libs/shared/src/contracts/users.contract';
import type { User } from '../entities/user.schema';
import { userSchema } from '../entities/user.schema';

@Injectable()
export class UsersRepository {
  constructor(private readonly source: DataSource) {}

  async registerAccount(
    profile: Pick<UserProfile, 'email' | 'username'>,
    passwordHash: string,
  ): Promise<UserProfile | null> {
    const created: unknown = await this.source.query('SELECT * FROM app.register_account($1, $2, $3)', [
      profile.email,
      profile.username,
      passwordHash,
    ]);
    return z.array(publicUserSchema).parse(created)[0] ?? null;
  }

  findForAuthentication(email: string): Promise<User | null> {
    return this.source
      .getRepository(userSchema)
      .createQueryBuilder('account')
      .addSelect('account.passwordHash')
      .where({ email, isActive: true })
      .getOne();
  }

  findActive(id: string): Promise<User | null> {
    return this.source.getRepository(userSchema).findOneBy({ id, isActive: true });
  }
}

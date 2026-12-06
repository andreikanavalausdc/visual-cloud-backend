import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';

import type { User } from '../entities/user.schema';
import { userSchema } from '../entities/user.schema';

@Injectable()
export class UsersRepository {
  constructor(private readonly source: DataSource) {}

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

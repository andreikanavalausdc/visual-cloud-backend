import 'reflect-metadata';

import { z } from 'zod';

import { usersDataSource } from '../../apps/users/src/configs/users-data-source';
import { userSchema } from '../../apps/users/src/domain/user/entities/user.schema';
import { hashPassword } from '../../apps/users/src/modules/password-hashing/password';
import { reportStartupFailure } from '../../libs/bootstrap/src/http';
import { databaseEnvironment } from '../../libs/shared/src/configs/database.config';
import { accountEmail } from '../../libs/shared/src/contracts/users.contract';

const provisionEnvironment = databaseEnvironment.extend({
  USERS_DB_DATABASE: databaseEnvironment.shape.DB_DATABASE,
  PROVISION_EMAIL: accountEmail,
  PROVISION_USERNAME: z.string().trim().toLowerCase().pipe(z.string().min(1).max(100)),
  PROVISION_PASSWORD: z.string().min(12).max(1024),
});

async function provisionAccount(): Promise<void> {
  const input = provisionEnvironment.parse(process.env);
  const source = await usersDataSource({ ...input, DB_DATABASE: input.USERS_DB_DATABASE }).initialize();
  try {
    await source.getRepository(userSchema).insert({
      email: input.PROVISION_EMAIL,
      username: input.PROVISION_USERNAME,
      passwordHash: await hashPassword(input.PROVISION_PASSWORD),
      isActive: true,
    });
    console.log('Account provisioned');
  } finally {
    await source.destroy();
  }
}

provisionAccount().catch((error: unknown) => reportStartupFailure('Account provisioning', error));

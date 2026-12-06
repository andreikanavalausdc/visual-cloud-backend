import { Injectable } from '@nestjs/common';
import { DataSource, LessThanOrEqual, MoreThan } from 'typeorm';

import { sessionSchema } from '../entities/session.schema';

@Injectable()
export class SessionsRepository {
  constructor(private readonly source: DataSource) {}

  async create(tokenHash: string, userId: string, expiresAt: Date, previous: string | undefined): Promise<void> {
    await this.source.transaction(async (manager) => {
      const sessions = manager.getRepository(sessionSchema);
      await sessions.delete({ expiresAt: LessThanOrEqual(new Date()) });
      if (previous !== undefined) {
        await sessions.delete({ tokenHash: previous });
      }
      await sessions.insert({ tokenHash, userId, expiresAt });
    });
  }

  async findUser(tokenHash: string): Promise<string | null> {
    const session = await this.source.getRepository(sessionSchema).findOneBy({
      tokenHash,
      expiresAt: MoreThan(new Date()),
    });
    return session?.userId ?? null;
  }

  async revoke(tokenHash: string): Promise<void> {
    await this.source.getRepository(sessionSchema).delete({ tokenHash });
  }
}

import { Injectable } from '@nestjs/common';
import { DataSource, LessThan, LessThanOrEqual, MoreThan } from 'typeorm';

import { sessionSchema } from '../entities/session.schema';

@Injectable()
export class SessionsRepository {
  constructor(private readonly source: DataSource) {}

  async create(
    tokenHash: string,
    userId: string,
    credentialVersion: number,
    expiresAt: Date,
    previous: string | undefined,
  ): Promise<void> {
    await this.source.transaction(async (manager) => {
      const sessions = manager.getRepository(sessionSchema);
      await sessions.delete({ expiresAt: LessThanOrEqual(new Date()) });
      if (previous !== undefined) {
        await sessions.delete({ tokenHash: previous });
      }
      await sessions.insert({ tokenHash, userId, credentialVersion, expiresAt });
    });
  }

  findSession(tokenHash: string): Promise<{ userId: string; credentialVersion: number } | null> {
    return this.source.getRepository(sessionSchema).findOneBy({
      tokenHash,
      expiresAt: MoreThan(new Date()),
    });
  }

  async revokeOlder(userId: string, credentialVersion: number): Promise<void> {
    await this.source.getRepository(sessionSchema).delete({ userId, credentialVersion: LessThan(credentialVersion) });
  }

  async revoke(tokenHash: string): Promise<void> {
    await this.source.getRepository(sessionSchema).delete({ tokenHash });
  }
}

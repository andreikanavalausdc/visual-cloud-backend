import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { z } from 'zod';

import type { OwnerUploadParams, UploadRequestParams } from '../contracts/params/upload.params';
import type { Upload } from '../entities/upload.schema';
import { uploadSchema } from '../entities/upload.schema';

// PostgreSQL assigns both instants together when publishing the verified bytes.
type NewUpload = Omit<Upload, 'createdAt' | 'expiresAt'>;

@Injectable()
export class UploadsRepository {
  constructor(private readonly database: DataSource) {}

  async matchingCsvInputs(upload: Upload): Promise<string[]> {
    const matches = await this.database
      .getRepository(uploadSchema)
      .createQueryBuilder('u')
      .select(['u.id'])
      .where('u.ownerId = :owner AND u.sha256 = :digest AND u.sizeBytes = :size', {
        owner: upload.ownerId,
        digest: upload.sha256,
        size: upload.sizeBytes,
      })
      .andWhere("u.mediaKind = 'CSV' AND u.state = 'COMPLETE' AND u.sourceAttemptId IS NULL")
      .andWhere('u.expiresAt > CURRENT_TIMESTAMP')
      .orderBy('u.createdAt', 'DESC')
      .addOrderBy('u.id', 'DESC')
      .take(1000)
      .getMany();
    return matches.map((row) => row.id);
  }

  findById(params: OwnerUploadParams): Promise<Upload | null> {
    return this.database.getRepository(uploadSchema).findOneBy({ id: params.id, ownerId: params.ownerId });
  }

  findByRequest(params: UploadRequestParams): Promise<Upload | null> {
    return this.database.getRepository(uploadSchema).findOneBy(params);
  }

  findAttemptOutput(params: { sourceAttemptId: string }): Promise<Upload | null> {
    return this.database.getRepository(uploadSchema).findOneBy(params);
  }

  async publish(metadata: NewUpload): Promise<Upload | null> {
    const repository = this.database.getRepository(uploadSchema);
    const inserted = await repository
      .createQueryBuilder()
      .insert()
      .values(metadata)
      .orIgnore()
      .returning('id')
      .execute();
    const raw: unknown = inserted.raw;
    if (z.array(z.object({ id: z.uuid() })).parse(raw).length === 0) {
      return null;
    }
    return repository.findOneByOrFail({ id: metadata.id });
  }
}

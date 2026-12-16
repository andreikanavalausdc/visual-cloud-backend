import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { z } from 'zod';

import type { OwnerUploadParams, UploadRequestParams } from '../contracts/params/upload.params';
import type { Upload } from '../entities/upload.schema';
import { uploadSchema } from '../entities/upload.schema';

type NewUpload = Omit<Upload, 'createdAt'>;

@Injectable()
export class UploadsRepository {
  constructor(private readonly database: DataSource) {}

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

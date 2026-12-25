import { mkdir, open, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';

import { Inject, Injectable } from '@nestjs/common';

import type { ImageFormat } from '../../../../../../libs/shared/src/contracts/image.contract';
import type { UploadsEnvironment } from '../../../configs/schema.config';
import { UPLOADS_SETTINGS } from '../../../configs/schema.config';

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

@Injectable()
export class FileStorageService {
  constructor(@Inject(UPLOADS_SETTINGS) private readonly settings: UploadsEnvironment) {}

  async write(key: string, content: Buffer, format: ImageFormat | null): Promise<void> {
    await mkdir(this.settings.UPLOADS_STORAGE_DIR, { recursive: true, mode: 0o700 });
    const path = this.path(key, format);
    const file = await open(path, 'wx', 0o600);
    try {
      try {
        await file.writeFile(content);
        await file.sync();
      } finally {
        await file.close();
      }
    } catch (error) {
      await this.remove(key, format);
      throw error;
    }
  }

  async read(key: string, sizeBytes: number, format: ImageFormat | null): Promise<Buffer | null> {
    try {
      const file = await open(this.path(key, format), 'r');
      try {
        const info = await file.stat();
        if (!info.isFile() || info.size !== sizeBytes) {
          return null;
        }
        // Read at most one extra byte so concurrent growth cannot bypass the size check.
        return await buffer(file.createReadStream({ end: sizeBytes, autoClose: false }));
      } finally {
        await file.close();
      }
    } catch (error) {
      if (isMissingFile(error)) {
        return null;
      }
      throw error;
    }
  }

  async remove(key: string, format: ImageFormat | null): Promise<void> {
    await rm(this.path(key, format), { force: true });
  }

  private path(key: string, format: ImageFormat | null): string {
    return join(
      this.settings.UPLOADS_STORAGE_DIR,
      key + (format === 'PNG' ? '.png' : format === 'JPEG' ? '.jpg' : '.csv'),
    );
  }
}

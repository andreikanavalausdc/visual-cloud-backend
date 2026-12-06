import { mkdir, open, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';

import { Inject, Injectable } from '@nestjs/common';

import type { UploadsEnvironment } from '../../../configs/schema.config';
import { UPLOADS_SETTINGS } from '../../../configs/schema.config';

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

@Injectable()
export class FileStorageService {
  constructor(@Inject(UPLOADS_SETTINGS) private readonly settings: UploadsEnvironment) {}

  async write(key: string, content: Buffer): Promise<void> {
    await mkdir(this.settings.UPLOADS_STORAGE_DIR, { recursive: true, mode: 0o700 });
    const path = this.path(key);
    const file = await open(path, 'wx', 0o600);
    try {
      try {
        await file.writeFile(content);
        await file.sync();
      } finally {
        await file.close();
      }
    } catch (error) {
      await this.remove(key);
      throw error;
    }
  }

  async read(key: string, sizeBytes: number): Promise<Buffer | null> {
    try {
      const file = await open(this.path(key), 'r');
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

  async remove(key: string): Promise<void> {
    await rm(this.path(key), { force: true });
  }

  private path(key: string): string {
    return join(this.settings.UPLOADS_STORAGE_DIR, key + '.csv');
  }
}

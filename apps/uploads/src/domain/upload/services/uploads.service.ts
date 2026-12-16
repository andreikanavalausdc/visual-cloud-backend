import { createHash, randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';

import { FileStorageService } from '../../../modules/file-storage/services/file-storage.service';
import { maxUploadBytes } from '../constants/upload.constants';
import type { RegisterUploadInput } from '../contracts/inputs/register-upload.input';
import type { OwnerUploadParams, UploadRequestParams } from '../contracts/params/upload.params';
import type { Upload } from '../entities/upload.schema';
import { UploadError } from '../exceptions/upload.error';
import { validateCsv } from '../helpers/validate-csv.helper';
import { UploadsRepository } from '../repositories/uploads.repository';

function checksum(content: Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

function storageUnavailable(error: unknown): never {
  throw new UploadError('SERVICE_UNAVAILABLE', { cause: error });
}

@Injectable()
export class UploadsService {
  constructor(
    private readonly repository: UploadsRepository,
    private readonly storage: FileStorageService,
  ) {}

  async register(input: RegisterUploadInput): Promise<Upload> {
    const sizeBytes = input.content.length;
    if (sizeBytes > maxUploadBytes) {
      throw new UploadError('UPLOAD_TOO_LARGE');
    }
    if (!input.originalName.toLowerCase().endsWith('.csv')) {
      throw new UploadError('UNSUPPORTED_FILE_TYPE');
    }
    const sha256 = checksum(input.content);
    const existing = await this.findRegisteredUpload(input);
    if (existing) {
      return this.resolveRetry(existing, input, sha256);
    }
    validateCsv(input.content, input.kind === 'output' ? input.delimiter : ',');

    const storageKey = randomUUID();
    await this.storage.write(storageKey, input.content).catch(storageUnavailable);
    // Keep the object if the database outcome is unknown. A retry resolves the same key
    // without removing bytes that a committed row may already reference.
    const published = await this.repository
      .publish({
        id: randomUUID(),
        storageKey,
        ownerId: input.ownerId,
        originalName: input.originalName,
        mediaKind: 'CSV',
        sizeBytes,
        sha256,
        state: 'COMPLETE',
        expiresAt: null,
        uploadRequestKey: input.kind === 'input' ? input.uploadRequestKey : null,
        sourceAttemptId: input.kind === 'output' ? input.attemptId : null,
      })
      .catch(storageUnavailable);
    if (published) {
      return published;
    }

    await this.storage.remove(storageKey).catch(storageUnavailable);
    return this.resolveRetry(await this.findRegisteredUpload(input), input, sha256);
  }

  async getById(params: OwnerUploadParams): Promise<Upload> {
    return (await this.readFile(params)).upload;
  }

  async getByRequest(params: UploadRequestParams): Promise<Upload> {
    return (await this.requireAvailable(await this.repository.findByRequest(params))).upload;
  }

  async getRunInput(params: OwnerUploadParams): Promise<Upload> {
    const upload = await this.repository.findById(params);
    if (upload?.sourceAttemptId) {
      throw new UploadError('RESOURCE_UNAVAILABLE');
    }
    return (await this.requireAvailable(upload)).upload;
  }

  async getAttemptOutput(params: { ownerId: string; attemptId: string }): Promise<Upload> {
    const upload = await this.repository.findAttemptOutput({ sourceAttemptId: params.attemptId });
    if (upload?.ownerId !== params.ownerId) {
      throw new UploadError('RESOURCE_UNAVAILABLE');
    }
    return (await this.requireAvailable(upload)).upload;
  }

  async read(params: OwnerUploadParams): Promise<Buffer> {
    return (await this.readFile(params)).content;
  }

  async readFile(params: OwnerUploadParams): Promise<{ upload: Upload; content: Buffer }> {
    return this.requireAvailable(await this.repository.findById(params));
  }

  private findRegisteredUpload(input: RegisterUploadInput): Promise<Upload | null> {
    return input.kind === 'input'
      ? this.repository.findByRequest({ ownerId: input.ownerId, uploadRequestKey: input.uploadRequestKey })
      : this.repository.findAttemptOutput({ sourceAttemptId: input.attemptId });
  }

  private async resolveRetry(upload: Upload | null, input: RegisterUploadInput, sha256: string): Promise<Upload> {
    if (!upload) {
      throw new UploadError('SERVICE_UNAVAILABLE');
    }
    if (upload.ownerId !== input.ownerId || upload.originalName !== input.originalName || upload.sha256 !== sha256) {
      throw new UploadError(input.kind === 'input' ? 'REQUEST_KEY_CONFLICT' : 'ATTEMPT_OUTPUT_CONFLICT');
    }
    return (await this.requireAvailable(upload)).upload;
  }

  private async requireAvailable(upload: Upload | null): Promise<{ upload: Upload; content: Buffer }> {
    if (!upload) {
      throw new UploadError('RESOURCE_UNAVAILABLE');
    }
    if (upload.state === 'DELETED') {
      throw new UploadError('UPLOAD_DELETED');
    }
    if (upload.state === 'EXPIRED' || (upload.expiresAt !== null && upload.expiresAt.getTime() <= Date.now())) {
      throw new UploadError('UPLOAD_EXPIRED');
    }
    const content = await this.storage.read(upload.storageKey, upload.sizeBytes).catch(storageUnavailable);
    if (!content || content.length !== upload.sizeBytes || checksum(content) !== upload.sha256) {
      throw new UploadError('RESOURCE_UNAVAILABLE');
    }
    return { upload, content };
  }
}

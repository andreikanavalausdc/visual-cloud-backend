import { createHash, randomUUID } from 'node:crypto';
import { extname } from 'node:path';

import { Injectable } from '@nestjs/common';

import type { CsvForecastMetadata } from '../../../../../../libs/shared/src/contracts/csv-forecast.contract';
import { FileStorageService } from '../../../modules/file-storage/services/file-storage.service';
import { maxUploadBytes } from '../constants/upload.constants';
import type { RegisterUploadInput } from '../contracts/inputs/register-upload.input';
import type { OwnerUploadParams, UploadRequestParams } from '../contracts/params/upload.params';
import type { Upload } from '../entities/upload.schema';
import { UploadError } from '../exceptions/upload.error';
import { csvShape } from '../helpers/csv-shape.helper';
import { jsonToCsv } from '../helpers/json-to-csv.helper';
import { validateCsv } from '../helpers/validate-csv.helper';
import { validateImage } from '../helpers/validate-image.helper';
import { UploadsRepository } from '../repositories/uploads.repository';

const formatsByExtension = new Map<string, 'CSV' | 'PNG' | 'JPEG'>([
  ['.csv', 'CSV'],
  ['.png', 'PNG'],
  ['.jpg', 'JPEG'],
  ['.jpeg', 'JPEG'],
]);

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

  async register(source: RegisterUploadInput): Promise<Upload> {
    if (source.content.length > maxUploadBytes) {
      throw new UploadError('UPLOAD_TOO_LARGE');
    }
    // Only browser inputs may be converted. Attempts must publish their declared format.
    const isJson = source.kind === 'input' && source.originalName.toLowerCase().endsWith('.json');
    // Different JSON requests can produce identical CSV. Keep their retry identity
    // separate from the checksum used for downloads and forecast matching.
    const jsonRequestSha256 = isJson
      ? createHash('sha256').update(source.originalName).update('\0').update(source.content).digest('hex')
      : null;
    const input = isJson
      ? {
          ...source,
          originalName:
            source.originalName
              .slice(0, -5)
              .slice(0, 246)
              .replace(/[\uD800-\uDBFF]$/, '') + '.json.csv',
          content: jsonToCsv(source.content),
        }
      : source;
    const sizeBytes = input.content.length;
    if (sizeBytes > maxUploadBytes) throw new UploadError('UPLOAD_TOO_LARGE');
    const extension = extname(input.originalName.toLowerCase());
    const format = formatsByExtension.get(extension || input.originalName.toLowerCase());
    if (!format) throw new UploadError('UNSUPPORTED_FILE_TYPE');
    if (input.kind === 'output') {
      const expected = input.format === ',' || input.format === ';' ? 'CSV' : input.format;
      if (expected !== format) throw new UploadError('UNSUPPORTED_FILE_TYPE');
    }
    const sha256 = checksum(input.content);
    const existing = await this.findRegisteredUpload(input);
    if (existing) {
      return this.resolveRetry(existing, input, sha256, jsonRequestSha256);
    }
    const metadata = format === 'CSV' ? this.validateCsvFile(input) : await validateImage(input.content, format);

    const storageKey = randomUUID();
    await this.storage.write(storageKey, input.content, metadata.imageFormat).catch(storageUnavailable);
    // Keep the object if the database outcome is unknown. A retry resolves the same key
    // without removing bytes that a committed row may already reference.
    const published = await this.repository
      .publish({
        id: randomUUID(),
        storageKey,
        ownerId: input.ownerId,
        originalName: input.originalName,
        ...metadata,
        sizeBytes,
        sha256,
        jsonRequestSha256,
        state: 'COMPLETE',
        uploadRequestKey: input.kind === 'input' ? input.uploadRequestKey : null,
        sourceAttemptId: input.kind === 'output' ? input.attemptId : null,
      })
      .catch(storageUnavailable);
    if (published) {
      return published;
    }

    await this.storage.remove(storageKey, metadata.imageFormat).catch(storageUnavailable);
    return this.resolveRetry(await this.findRegisteredUpload(input), input, sha256, jsonRequestSha256);
  }

  async getById(params: OwnerUploadParams): Promise<Upload> {
    return (await this.readFile(params)).upload;
  }

  async getByRequest(params: UploadRequestParams): Promise<Upload> {
    return (await this.requireAvailable(await this.repository.findByRequest(params))).upload;
  }

  async getRunInput(
    params: OwnerUploadParams,
    history = false,
  ): Promise<{ upload: Upload; metadata?: CsvForecastMetadata }> {
    const input = await this.repository.findById(params);
    if (input?.sourceAttemptId) throw new UploadError('RESOURCE_UNAVAILABLE');
    const { upload, content } = await this.requireAvailable(input);
    if (!history || upload.mediaKind !== 'CSV') return { upload };
    const matches = await this.repository.matchingCsvInputs(upload);
    return { upload, metadata: { matching_input_ids: matches, csv_shape: csvShape(content) } };
  }

  async getAttemptOutput(params: { ownerId: string; attemptId: string }): Promise<Upload> {
    const upload = await this.repository.findAttemptOutput({ sourceAttemptId: params.attemptId });
    if (upload?.ownerId !== params.ownerId) {
      throw new UploadError('RESOURCE_UNAVAILABLE');
    }
    return (await this.requireAvailable(upload)).upload;
  }

  private validateCsvFile(input: RegisterUploadInput): Pick<Upload, 'mediaKind' | 'imageFormat' | 'width' | 'height'> {
    validateCsv(input.content, input.kind === 'output' && input.format === ';' ? ';' : ',');
    return { mediaKind: 'CSV', imageFormat: null, width: null, height: null };
  }

  async readFile(params: OwnerUploadParams): Promise<{ upload: Upload; content: Buffer }> {
    return this.requireAvailable(await this.repository.findById(params));
  }

  private findRegisteredUpload(input: RegisterUploadInput): Promise<Upload | null> {
    return input.kind === 'input'
      ? this.repository.findByRequest({ ownerId: input.ownerId, uploadRequestKey: input.uploadRequestKey })
      : this.repository.findAttemptOutput({ sourceAttemptId: input.attemptId });
  }

  private async resolveRetry(
    upload: Upload | null,
    input: RegisterUploadInput,
    sha256: string,
    jsonRequestSha256: string | null,
  ): Promise<Upload> {
    if (!upload) {
      throw new UploadError('SERVICE_UNAVAILABLE');
    }
    if (
      upload.ownerId !== input.ownerId ||
      upload.originalName !== input.originalName ||
      upload.sha256 !== sha256 ||
      upload.jsonRequestSha256 !== jsonRequestSha256
    ) {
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
    if (upload.state === 'EXPIRED' || upload.expiresAt.getTime() <= Date.now()) {
      throw new UploadError('UPLOAD_EXPIRED');
    }
    const content = await this.storage
      .read(upload.storageKey, upload.sizeBytes, upload.imageFormat)
      .catch(storageUnavailable);
    if (!content || content.length !== upload.sizeBytes || checksum(content) !== upload.sha256) {
      throw new UploadError('RESOURCE_UNAVAILABLE');
    }
    // Reading a large file can straddle the deadline.
    if (upload.expiresAt.getTime() <= Date.now()) throw new UploadError('UPLOAD_EXPIRED');
    return { upload, content };
  }
}

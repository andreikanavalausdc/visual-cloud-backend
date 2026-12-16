import { Inject, Injectable } from '@nestjs/common';

import type { RunsEnvironment } from '../../../configs/schema.config';
import { RUNS_SETTINGS } from '../../../configs/schema.config';
import type { ClaimedAttempt } from '../../../domain/run/contracts/attempt.types';
import type { UploadSnapshot } from '../../../domain/run/contracts/source-snapshots';
import { uploadSnapshot } from '../../../domain/run/contracts/source-snapshots';
import { RunUnavailableError } from '../../../domain/run/exceptions/run.error';
import { readJson } from '../helpers/read-run-dependency-json.helper';

@Injectable()
export class UploadsClient {
  constructor(@Inject(RUNS_SETTINGS) private readonly settings: RunsEnvironment) {}

  async readRunInput(params: { ownerId: string; inputUploadId: string }): Promise<UploadSnapshot> {
    const input = await this.readUpload('/uploads/' + params.inputUploadId + '/run-input', params.ownerId);
    if (!input || input.id !== params.inputUploadId) {
      throw new RunUnavailableError();
    }
    return input;
  }

  readAttemptOutput(attempt: ClaimedAttempt): Promise<UploadSnapshot | null> {
    return this.readUpload('/attempts/' + attempt.id + '/output', attempt.ownerId);
  }

  private readUpload(path: string, ownerId: string): Promise<UploadSnapshot | null> {
    return readJson(this.settings.UPLOADS_ORIGIN + '/internal/v1' + path + '?owner_id=' + ownerId, uploadSnapshot, {
      headers: { Authorization: 'Bearer ' + this.settings.UPLOADS_INTERNAL_TOKEN },
      signal: AbortSignal.timeout(3000),
    });
  }
}

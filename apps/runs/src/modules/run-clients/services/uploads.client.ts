import { Inject, Injectable } from '@nestjs/common';

import { csvForecastMetadata } from '../../../../../../libs/shared/src/contracts/csv-forecast.contract';
import type { RunsEnvironment } from '../../../configs/schema.config';
import { RUNS_SETTINGS, usesAdaptiveCsv } from '../../../configs/schema.config';
import type { ClaimedAttempt } from '../../../domain/run/contracts/attempt.types';
import type { UploadSnapshot } from '../../../domain/run/contracts/source-snapshots';
import { uploadSnapshot } from '../../../domain/run/contracts/source-snapshots';
import { RunUnavailableError } from '../../../domain/run/exceptions/run.error';
import type { ForecastParams } from '../../../domain/selection/contracts/selection.types';
import { readJson } from '../helpers/read-run-dependency-json.helper';

@Injectable()
export class UploadsClient {
  constructor(@Inject(RUNS_SETTINGS) private readonly settings: RunsEnvironment) {}

  async readForecastInput(params: {
    ownerId: string;
    inputUploadId: string;
  }): Promise<Pick<ForecastParams, 'input' | 'csvShape' | 'matchingInputIds'>> {
    if (!usesAdaptiveCsv(this.settings)) return { input: await this.readRunInput(params) };
    const response = await readJson(
      this.settings.UPLOADS_ORIGIN +
        '/internal/v1/uploads/' +
        params.inputUploadId +
        '/run-input?owner_id=' +
        params.ownerId,
      uploadSnapshot.and(csvForecastMetadata),
      {
        headers: { Authorization: 'Bearer ' + this.settings.UPLOADS_INTERNAL_TOKEN, 'X-Forecast-History': 'csv' },
        signal: AbortSignal.timeout(3000),
      },
    );
    if (!response || response.id !== params.inputUploadId) throw new RunUnavailableError();
    const { matching_input_ids: matchingInputIds, csv_shape: csvShape, ...input } = response;
    return { input, matchingInputIds, csvShape };
  }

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

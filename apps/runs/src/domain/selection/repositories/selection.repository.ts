import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { z } from 'zod';

import type { CreateRunInput } from '../../run/contracts/inputs/create-run.input';
import type { ForecastSet, RuntimeDecision, SelectionProfile } from '../contracts/selection.types';
import { forecastSet, runtimeDecision, selectionProfile } from '../contracts/selection.types';

const forecastRow = z.object({ forecast: forecastSet }).array();
const decisionRow = z.object({ decision: runtimeDecision }).array();

@Injectable()
export class SelectionRepository {
  async findActiveProfile(manager: EntityManager): Promise<SelectionProfile | null> {
    const rows: unknown = await manager.query(
      'SELECT id, definition FROM app.selection_profiles WHERE is_active FOR SHARE',
    );
    return selectionProfile.array().parse(rows)[0] ?? null;
  }

  async getProfile(manager: EntityManager, id: string): Promise<SelectionProfile> {
    const rows: unknown = await manager.query('SELECT id, definition FROM app.selection_profiles WHERE id = $1', [id]);
    const [profile] = selectionProfile.array().parse(rows);
    if (!profile) {
      throw new Error('Pinned selection profile is missing');
    }
    return profile;
  }

  async saveForecast(
    manager: EntityManager,
    params: { forecast: ForecastSet; ownerId: string; profileId: string },
  ): Promise<void> {
    const { forecast } = params;
    await manager.query(
      `INSERT INTO app.workflow_forecasts
       (id, owner_id, workflow_version_id, input_upload_id, profile_id, expires_at, forecast)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        forecast.id,
        params.ownerId,
        forecast.workflowVersionId,
        forecast.inputUploadId,
        params.profileId,
        forecast.expiresAt,
        forecast,
      ],
    );
  }

  async findLaunchForecast(
    manager: EntityManager,
    params: Pick<CreateRunInput, 'ownerId' | 'workflowVersionId' | 'inputUploadId'> & { id: string; profileId: string },
  ): Promise<ForecastSet | null> {
    const rows: unknown = await manager.query(
      `SELECT forecast FROM app.workflow_forecasts
       WHERE id = $1 AND owner_id = $2 AND workflow_version_id = $3 AND input_upload_id = $4
         AND profile_id = $5 AND expires_at > clock_timestamp()`,
      [params.id, params.ownerId, params.workflowVersionId, params.inputUploadId, params.profileId],
    );
    return forecastRow.parse(rows)[0]?.forecast ?? null;
  }

  async findDecision(
    manager: EntityManager,
    params: Pick<RuntimeDecision, 'executionId' | 'attempt'>,
  ): Promise<RuntimeDecision | null> {
    const rows: unknown = await manager.query(
      'SELECT decision FROM app.selection_decisions WHERE execution_id = $1 AND attempt = $2',
      [params.executionId, params.attempt],
    );
    return decisionRow.parse(rows)[0]?.decision ?? null;
  }

  async saveDecision(manager: EntityManager, decision: RuntimeDecision): Promise<RuntimeDecision> {
    const rows: unknown = await manager.query(
      `INSERT INTO app.selection_decisions (id, execution_id, attempt, input_upload_id, decision)
       VALUES ($1, $2, $3, $4, $5) ON CONFLICT (execution_id, attempt) DO NOTHING RETURNING decision`,
      [decision.id, decision.executionId, decision.attempt, decision.inputUploadId, decision],
    );
    const stored = decisionRow.parse(rows)[0]?.decision ?? (await this.findDecision(manager, decision));
    if (!stored || stored.inputUploadId !== decision.inputUploadId) {
      throw new Error('Selection command conflicts with the stored block input');
    }
    return stored;
  }
}

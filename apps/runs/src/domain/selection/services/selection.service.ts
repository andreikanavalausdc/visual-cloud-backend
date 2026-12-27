import { randomUUID } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { DataSource } from 'typeorm';

import type { RunsEnvironment } from '../../../configs/schema.config';
import { RUNS_SETTINGS, usesAdaptiveCsv } from '../../../configs/schema.config';
import type { CreateRunInput } from '../../run/contracts/inputs/create-run.input';
import { runPriority } from '../../run/contracts/run-status.types';
import type {
  DecisionCandidate,
  ForecastParams,
  ForecastSet,
  RuntimeDecision,
  SelectionProfile,
  SelectRuntimeInput,
} from '../contracts/selection.types';
import { SelectionError } from '../exceptions/selection.error';
import { adaptiveCsv } from '../helpers/adaptive-csv.helper';
import { compareCsv } from '../helpers/csv-comparison.helper';
import { withCsvHistory } from '../helpers/csv-history.helper';
import { forecastWorkflow } from '../helpers/forecast-workflow.helper';
import { formatCost } from '../helpers/format-cost.helper';
import { SelectionRepository } from '../repositories/selection.repository';
import { predictRuntime } from './runtime-predictor';

const forecastTtlMs = 10 * 60 * 1000;

@Injectable()
export class SelectionService {
  constructor(
    private readonly database: DataSource,
    private readonly repository: SelectionRepository,
    @Inject(RUNS_SETTINGS)
    private readonly settings: Pick<RunsEnvironment, 'RUNS_ADAPTIVE_CSV' | 'AWS_STATE_MACHINE_ARN'> = {},
  ) {}

  forecast(params: ForecastParams): Promise<ForecastSet> {
    return this.database.transaction(async (manager) => {
      const profile = await this.repository.findActiveProfile(manager);
      if (!profile) {
        throw new SelectionError('FORECAST_UNAVAILABLE');
      }

      const { policy, costModel } = profile.definition;
      const now = new Date();
      const standard: ForecastSet = {
        id: randomUUID(),
        workflowVersionId: params.workflowVersionId,
        inputUploadId: params.input.id,
        policyVersionId: policy.id,
        costModelId: costModel.id,
        generatedAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + forecastTtlMs).toISOString(),
        currency: costModel.currency,
        rateDate: costModel.rateDate,
        accountingScope: policy.workerCapacity
          ? 'Modeled compute, dispatch and run overhead, including allocated paid Worker capacity. ' +
            (policy.workerCapacity.expectedRunsPerWindow === undefined
              ? ''
              : 'The paid window is allocated once across expected runs. ') +
            'Storage, transfer, monitoring and hosting are outside this forecast.'
          : costModel.accountingScope,
        alternatives: runPriority.options.map(
          (priority) => forecastWorkflow(profile.definition, params, priority).forecast,
        ),
      };
      let forecast = standard;
      if (usesAdaptiveCsv(this.settings)) {
        const simulation = compareCsv(profile, params, standard);
        const previous = await withCsvHistory(manager, profile, params, simulation);
        forecast = await adaptiveCsv(manager, profile, params, previous, simulation);
      }
      await this.repository.saveForecast(manager, { forecast, ownerId: params.ownerId, profileId: profile.id });
      return forecast;
    });
  }

  async resolveLaunchProfile(manager: EntityManager, input: CreateRunInput): Promise<SelectionProfile> {
    const profile = await this.repository.findActiveProfile(manager);
    if (!profile) {
      throw new SelectionError(input.forecastId ? 'FORECAST_STALE' : 'FORECAST_UNAVAILABLE');
    }
    if (!input.forecastId) {
      return profile;
    }

    const forecast = await this.repository.findLaunchForecast(manager, {
      id: input.forecastId,
      ownerId: input.ownerId,
      workflowVersionId: input.workflowVersionId,
      inputUploadId: input.inputUploadId,
      profileId: profile.id,
    });
    if (!forecast) {
      throw new SelectionError('FORECAST_STALE');
    }
    const alternative = forecast.alternatives.find((item) => item.priority === input.priority);
    if (!alternative?.launchAllowed) {
      throw new SelectionError(alternative?.blockingReason ?? 'FORECAST_UNAVAILABLE');
    }
    return profile;
  }

  async selectRuntime(manager: EntityManager, input: SelectRuntimeInput): Promise<RuntimeDecision> {
    const existing = await this.repository.findDecision(manager, input);
    if (existing) {
      if (existing.inputUploadId !== input.input.id) {
        throw new Error('Selection command conflicts with the stored block input');
      }
      return existing;
    }

    const { definition } = await this.repository.getProfile(manager, input.profileId);
    const prediction = predictRuntime({
      definition,
      operation: input.operation,
      image: input.input.media_kind === 'IMAGE' ? input.input : undefined,
      inputBytes: input.input.size_bytes,
      priority: input.priority,
    });
    const timestamp = new Date().toISOString();
    const candidates = prediction.estimates.map((estimate): DecisionCandidate => {
      const { costNano, ...fields } = estimate;
      return { id: randomUUID(), ...fields, predictedCost: costNano === null ? null : formatCost(costNano) };
    });
    const selected = candidates.find(
      (candidate) => candidate.runtimeConfiguration.id === prediction.selected?.runtimeConfiguration.id,
    );
    const { id, version, currency, rateDate, accountingScope } = definition.costModel;
    return this.repository.saveDecision(manager, {
      id: randomUUID(),
      executionId: input.executionId,
      attempt: input.attempt,
      inputUploadId: input.input.id,
      policyVersion: { id: definition.policy.id, version: definition.policy.version },
      costModel: { id, version, currency, rateDate, accountingScope },
      createdAt: timestamp,
      sealedAt: timestamp,
      selectedCandidateId: selected?.id ?? null,
      isFallback: prediction.isFallback,
      explanation: prediction.explanation,
      candidates,
      failureCode: prediction.failureCode,
    });
  }
}

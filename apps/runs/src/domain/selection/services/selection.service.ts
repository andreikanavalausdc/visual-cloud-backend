import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { DataSource } from 'typeorm';

import { maxFileBytes } from '../../../../../../libs/shared/src/contracts/file-metadata.contract';
import type { CreateRunInput } from '../../run/contracts/inputs/create-run.input';
import { runPriority } from '../../run/contracts/run-status.types';
import type {
  DecisionCandidate,
  ForecastAlternative,
  ForecastParams,
  ForecastSet,
  RunPriority,
  RuntimeDecision,
  SelectionProfile,
  SelectRuntimeInput,
} from '../contracts/selection.types';
import { SelectionError } from '../exceptions/selection.error';
import { formatCost } from '../helpers/format-cost.helper';
import type { ImageInput } from '../helpers/image-workload.helper';
import { imageOutput } from '../helpers/image-workload.helper';
import { SelectionRepository } from '../repositories/selection.repository';
import { predictRuntime, predictRuntimeAtAlternativeSize } from './runtime-predictor';

const forecastTtlMs = 10 * 60 * 1000;

function forecastPriority(
  definition: SelectionProfile['definition'],
  params: ForecastParams,
  priority: RunPriority,
): ForecastAlternative {
  let predictedMs = definition.policy.workflowOverheadMs;
  let costNano = BigInt(definition.costModel.runOverheadNano);
  let limited = false;
  let inputSizeKnown = true;
  let downstreamSizeEstimated = false;
  let conditionalSizeEstimate = false;
  let image: ImageInput | undefined = params.input.media_kind === 'IMAGE' ? params.input : undefined;
  for (const step of params.steps) {
    const predictionParams = {
      definition,
      operation: step.operation,
      image,
      inputBytes: image && !inputSizeKnown ? maxFileBytes : params.input.size_bytes,
      inputSizeKnown,
      priority,
    };
    downstreamSizeEstimated ||= !inputSizeKnown;
    let prediction = predictRuntime(predictionParams);
    if (!inputSizeKnown && !prediction.selected) {
      const alternative = image
        ? predictRuntime({ ...predictionParams, inputBytes: 1 })
        : predictRuntimeAtAlternativeSize(predictionParams);
      if (alternative?.selected) {
        prediction = alternative;
        conditionalSizeEstimate = true;
      }
    }
    if (!prediction.selected) {
      return {
        priority,
        predictedMs: null,
        predictedCost: null,
        evidenceLevel: 'UNAVAILABLE',
        uncertaintyNote: prediction.explanation,
        launchAllowed: false,
        blockingReason: prediction.failureCode,
      };
    }
    predictedMs += prediction.selected.predictedMs;
    costNano += prediction.selected.costNano;
    limited ||= prediction.isFallback;
    // Validate v1 returns the original bytes. Other operations can change the size.
    inputSizeKnown &&= step.operation.code === 'validate';
    if (image && step.operation.input_kind === 'IMAGE') image = imageOutput(image, step.operation);
  }
  const notes = [
    limited ? 'Insufficient comparable observations. The estimate uses the configured fallback.' : null,
    downstreamSizeEstimated
      ? image
        ? 'Encoded intermediate sizes are unknown. Eligibility is checked against the actual input before dispatch.'
        : 'Output sizes are estimated for later blocks. Eligibility is checked against the actual input before dispatch.'
      : null,
    conditionalSizeEstimate ? 'A later block estimate assumes an input size within runtime limits.' : null,
  ].filter((note) => note !== null);
  return {
    priority,
    predictedMs,
    predictedCost: formatCost(costNano),
    evidenceLevel: limited || downstreamSizeEstimated ? 'LIMITED' : 'MEASURED',
    uncertaintyNote: notes.join(' ') || null,
    launchAllowed: true,
    blockingReason: null,
  };
}

@Injectable()
export class SelectionService {
  constructor(
    private readonly database: DataSource,
    private readonly repository: SelectionRepository,
  ) {}

  forecast(params: ForecastParams): Promise<ForecastSet> {
    return this.database.transaction(async (manager) => {
      const profile = await this.repository.findActiveProfile(manager);
      if (!profile) {
        throw new SelectionError('FORECAST_UNAVAILABLE');
      }

      const { policy, costModel } = profile.definition;
      const now = new Date();
      const forecast: ForecastSet = {
        id: randomUUID(),
        workflowVersionId: params.workflowVersionId,
        inputUploadId: params.input.id,
        policyVersionId: policy.id,
        costModelId: costModel.id,
        generatedAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + forecastTtlMs).toISOString(),
        currency: costModel.currency,
        rateDate: costModel.rateDate,
        accountingScope: costModel.accountingScope,
        alternatives: runPriority.options.map((priority) => forecastPriority(profile.definition, params, priority)),
      };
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

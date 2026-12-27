import type { ForecastSet } from '../../selection/contracts/selection.types';
import { recommendPriority } from '../../selection/helpers/recommend-priority.helper';
import type { ForecastSetRTO } from '../contracts/rto/forecast.rto';

export function mapForecastSetToRTO(forecast: ForecastSet): ForecastSetRTO {
  const recommendation = recommendPriority(forecast, Date.now());
  return {
    id: forecast.id,
    workflow_version_id: forecast.workflowVersionId,
    input_upload_id: forecast.inputUploadId,
    policy_version_id: forecast.policyVersionId,
    cost_model_id: forecast.costModelId,
    generated_at: forecast.generatedAt,
    expires_at: forecast.expiresAt,
    currency: forecast.currency,
    rate_date: forecast.rateDate,
    accounting_scope: forecast.accountingScope,
    ...(recommendation
      ? { recommended_priority: recommendation.priority, recommendation_reason: recommendation.reason }
      : { recommended_priority: null, recommendation_reason: null }),
    alternatives: forecast.alternatives.map((alternative) => ({
      priority: alternative.priority,
      predicted_ms: alternative.predictedMs,
      predicted_cost: alternative.predictedCost,
      evidence_level: alternative.evidenceLevel,
      uncertainty_note: alternative.uncertaintyNote,
      launch_allowed: alternative.launchAllowed,
      blocking_reason: alternative.blockingReason,
    })),
  };
}

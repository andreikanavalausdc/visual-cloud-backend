import type { ForecastAlternative, ForecastSet } from '../../selection/contracts/selection.types';

export interface ForecastSetRTO {
  id: string;
  workflow_version_id: string;
  input_upload_id: string;
  policy_version_id: string;
  cost_model_id: string;
  generated_at: string;
  expires_at: string;
  currency: string;
  rate_date: string;
  accounting_scope: string;
  alternatives: {
    priority: ForecastAlternative['priority'];
    predicted_ms: number | null;
    predicted_cost: string | null;
    evidence_level: ForecastAlternative['evidenceLevel'];
    uncertainty_note: string | null;
    launch_allowed: boolean;
    blocking_reason: ForecastAlternative['blockingReason'];
  }[];
}

export function mapForecastSetToRTO(forecast: ForecastSet): ForecastSetRTO {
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

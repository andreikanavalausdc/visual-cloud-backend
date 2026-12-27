import type { ForecastAlternative } from '../../../selection/contracts/selection.types';

type RecommendationRTO =
  | { recommended_priority: ForecastAlternative['priority']; recommendation_reason: string }
  | { recommended_priority: null; recommendation_reason: null };

export type ForecastSetRTO = RecommendationRTO & {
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
};

import { z, ZodError } from 'zod';

import { runPriority } from '../../../apps/runs/src/domain/run/contracts/run-status.types';
import type { SelectionProfile } from '../../../apps/runs/src/domain/selection/contracts/selection.types';
import {
  evidence,
  forecastBlockReason,
  predictedCostPattern,
} from '../../../apps/runs/src/domain/selection/contracts/selection.types';
import { forecastEvidence } from './research-client';
import type { Trial } from './research-store';
import { optionalDocument } from './research-store';
import type { Plan } from './study-protocol';
import { modeDefinition } from './study-protocol';

export const forecastArchiveRecord = z.object({
  forecast: forecastEvidence.extend({
    workflow_version_id: z.uuid(),
    input_upload_id: z.uuid(),
    generated_at: z.iso.datetime(),
    expires_at: z.iso.datetime(),
    currency: z.string().regex(/^[A-Z]{3}$/),
    rate_date: z.iso.date(),
    accounting_scope: z.string().min(1),
    alternatives: z
      .looseObject({
        priority: runPriority,
        launch_allowed: z.boolean(),
        blocking_reason: forecastBlockReason.nullable(),
        predicted_ms: z.int().nonnegative().nullable(),
        predicted_cost: z.string().regex(predictedCostPattern).nullable(),
        evidence_level: evidence,
        uncertainty_note: z.string().nullable(),
      })
      .array()
      .length(3)
      .refine((rows) => new Set(rows.map((row) => row.priority)).size === 3),
  }),
  priority: runPriority,
  conditionId: z.string(),
  requestKeys: z.uuid().array().nonempty(),
});

function matchesForecast(
  record: z.infer<typeof forecastArchiveRecord>,
  trial: Trial,
  plan: Plan,
  automatic: SelectionProfile | null,
) {
  const condition = plan.conditions.find((row) => row.id === trial.conditionId);
  if (!condition) return false;
  const mode = modeDefinition[condition.mode];
  const profile = mode.fixed
    ? Object.values(plan.fixedProfiles).find((item) => item.definition.runtimes[0]?.environment === mode.fixed)
    : automatic;
  const input = plan.fixtures.find((row) => row.id === condition.fixtureId);
  const keys = plan.schedule.find(
    (cohort) => cohort.conditionId === condition.id && cohort.requestKeys.includes(trial.requestKey),
  )?.requestKeys;
  return (
    !!profile &&
    !!input &&
    !!keys &&
    record.conditionId === trial.conditionId &&
    record.priority === mode.priority &&
    record.forecast.alternatives.some((row) => row.priority === mode.priority) &&
    record.forecast.id === trial.forecastId &&
    record.forecast.workflow_version_id === plan.workflowVersionId &&
    record.forecast.input_upload_id === input.uploadId &&
    record.forecast.policy_version_id === profile.definition.policy.id &&
    record.forecast.cost_model_id === profile.definition.costModel.id &&
    record.requestKeys.length === keys.length &&
    new Set(record.requestKeys).size === keys.length &&
    record.requestKeys.includes(trial.requestKey) &&
    record.requestKeys.every((key) => keys.includes(key))
  );
}

export async function inspectForecastArchive(
  directory: string,
  plan: Plan,
  trials: Map<string, Trial>,
  automatic: SelectionProfile | null,
) {
  const conflictingKeys = new Set<string>();
  for (const { requestKeys } of plan.schedule) {
    const ids = new Set(requestKeys.flatMap((key) => trials.get(key)?.forecastId ?? []));
    if (ids.size > 1) for (const key of requestKeys) conflictingKeys.add(key);
  }

  const forecasts = [];
  for (const trial of trials.values()) {
    const { forecastId, requestKey } = trial;
    if (!forecastId) {
      if (trial.acceptedRunId || trial.observations.some((observation) => observation.runId)) {
        forecasts.push({
          requestKey,
          forecastId,
          status: 'MISSING',
          evidence: null,
          error: 'Accepted run has no forecast ID',
        });
      }
      continue;
    }
    if (conflictingKeys.has(requestKey)) {
      forecasts.push({
        requestKey,
        forecastId,
        status: 'INVALID',
        evidence: null,
        error: 'Conflicting forecast IDs within the scheduled group',
      });
      continue;
    }
    const filename = 'forecasts/' + forecastId + '.json';
    try {
      const record = await optionalDocument(directory, filename, forecastArchiveRecord);
      if (!record) {
        forecasts.push({ requestKey, forecastId, status: 'MISSING', evidence: null, error: 'Missing ' + filename });
      } else if (!matchesForecast(record, trial, plan, automatic)) {
        forecasts.push({
          requestKey,
          forecastId,
          status: 'INVALID',
          evidence: null,
          error: 'Forecast metadata does not match trial ' + requestKey,
        });
      } else {
        forecasts.push({ requestKey, forecastId, status: 'VERIFIED', evidence: filename, error: null });
      }
    } catch (error) {
      if (!(error instanceof SyntaxError || error instanceof ZodError)) throw error;
      forecasts.push({
        requestKey,
        forecastId,
        status: 'INVALID',
        evidence: null,
        error: 'Malformed forecast document ' + filename,
      });
    }
  }
  return { complete: forecasts.every((row) => row.status === 'VERIFIED'), forecasts };
}

export type ForecastArchiveAudit = Awaited<ReturnType<typeof inspectForecastArchive>>;

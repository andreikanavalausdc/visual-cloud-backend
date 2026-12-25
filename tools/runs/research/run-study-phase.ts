import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';

import type { EntityManager } from 'typeorm';
import { z } from 'zod';

import type { SelectionProfile } from '../../../apps/runs/src/domain/selection/contracts/selection.types';
import { collectTrial, errorMessage, isTerminal } from './collect-trial';
import { forecastArchiveRecord } from './forecast-archive';
import type { ResearchClient } from './research-client';
import { ResearchHttpError } from './research-client';
import type { Trial } from './research-store';
import {
  activateProfile,
  activeProfile,
  expireTrialForecasts,
  findRun,
  getProfile,
  optionalDocument,
  readTrials,
  writeDocument,
  writeTrial,
} from './research-store';
import type { Cohort, Condition, Fixture, Plan, Split } from './study-protocol';
import { modeDefinition } from './study-protocol';

export const phase = z.object({
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
  completed: z.boolean(),
  error: z.string().nullable(),
  initialProfileId: z.uuid().optional(),
  nextCohort: z.int().nonnegative().default(0),
  nextCohortAt: z.iso.datetime().nullable().default(null),
});
type Phase = z.infer<typeof phase>;

export function phaseFile(dataset: Split): string {
  return dataset.toLowerCase() + '-phase.json';
}

function trialContext(plan: Plan, conditionId: string): { condition: Condition; fixture: Fixture } {
  const condition = plan.conditions.find(({ id }) => id === conditionId);
  const fixture = plan.fixtures.find(({ id }) => id === condition?.fixtureId);
  if (!condition || !fixture || fixture.split !== condition.split) {
    throw new Error('Invalid fixture or condition in the frozen schedule: ' + conditionId);
  }
  return { condition, fixture };
}

function profileFor(plan: Plan, condition: Condition, automatic: SelectionProfile | null): SelectionProfile {
  switch (condition.mode) {
    case 'WORKER_ONLY':
    case 'LAMBDA_ONLY':
    case 'FARGATE_ONLY':
      return plan.fixedProfiles[condition.mode];
    default:
      if (!automatic) {
        throw new Error('Freeze the calibration profile before starting evaluation');
      }
      return automatic;
  }
}

interface ResearchRunParams {
  directory: string;
  plan: Plan;
  manager: EntityManager;
  client: ResearchClient;
  automatic: SelectionProfile | null;
}

function wasRejected(trial: Trial): boolean {
  return (
    trial.stoppedSubmission === 'REJECTED' ||
    trial.observations.some(({ errors }) =>
      errors.some((error) =>
        /^runs: HTTP (?!408 )4\d\d |^Launch rejected by the frozen profile forecast: /.test(error),
      ),
    )
  );
}

function assertSettled(trial: Trial): void {
  const observation = trial.observations.at(-1);
  if (observation?.runId && isTerminal(observation.snapshot) && observation.matchingConfiguration) {
    return;
  }
  if (!observation?.runId && trial.stoppedSubmission) {
    return;
  }
  throw new Error(
    'An uncertain or incompatible run prevents the next cohort. Collect its outcome or retry this phase.',
  );
}

async function runCohort(params: ResearchRunParams, cohort: Cohort, saved: Map<string, Trial>): Promise<number> {
  const { directory, plan, manager, client, automatic } = params;
  const { conditionId, requestKeys } = cohort;
  const { condition, fixture } = trialContext(plan, conditionId);
  const profile = profileFor(plan, condition, automatic);
  const evidenceParams = { plan, condition, fixture, profile, manager, client };
  const trials = requestKeys.map(
    (requestKey): Trial =>
      saved.get(requestKey) ?? {
        conditionId,
        requestKey,
        startedAt: new Date().toISOString(),
        forecastId: null,
        acceptedRunId: null,
        observations: [],
      },
  );
  let pending = trials;
  if (requestKeys.some((key) => saved.has(key))) {
    await expireTrialForecasts(manager, plan, trials);
    pending = [];
    for (const trial of trials) {
      const accepted = await findRun(manager, plan, trial.requestKey);
      if (accepted) {
        const latest = trial.observations.at(-1);
        if (latest?.runId !== accepted.id || !isTerminal(latest.snapshot) || !latest.matchingConfiguration) {
          trial.acceptedRunId ??= accepted.id;
          trial.observations.push(await collectTrial({ ...evidenceParams, trial, wait: true }));
          await writeTrial(directory, trial);
        }
        assertSettled(trial);
      } else if (trial.acceptedRunId || trial.observations.some(({ runId }) => runId !== null)) {
        throw new Error('A previously accepted run is missing for request key ' + trial.requestKey);
      } else if (wasRejected(trial)) {
        trial.stoppedSubmission = 'REJECTED';
        await writeTrial(directory, trial);
      } else if (!trial.stoppedSubmission) {
        pending.push(trial);
      }
    }

    if (condition.arrival === 'GROUPED' && pending.length < trials.length) {
      for (const trial of pending) {
        trial.stoppedSubmission = 'INTERRUPTED_GROUP';
        trial.observations.push(
          await collectTrial({ ...evidenceParams, trial, wait: false }, [
            'Submission omitted because the grouped arrival was interrupted',
          ]),
        );
        await writeTrial(directory, trial);
      }
      pending = [];
    }
  }
  if (pending.length === 0) {
    return Math.max(...trials.map((trial) => Date.parse(trial.observations.at(-1)?.collectedAt ?? trial.startedAt)));
  }

  await activateProfile(manager, profile);
  const forecast = await client.forecast(plan.workflowVersionId, fixture.uploadId);
  if (
    forecast.policy_version_id !== profile.definition.policy.id ||
    forecast.cost_model_id !== profile.definition.costModel.id
  ) {
    throw new Error('Runs forecast does not match the profile in the dedicated research database');
  }
  const alternative = forecast.alternatives.find(
    ({ priority }) => priority === modeDefinition[condition.mode].priority,
  );
  if (!alternative) {
    throw new Error('Runs forecast did not include the planned priority');
  }
  if ('image' in fixture) {
    const output = join(directory, 'forecasts');
    await mkdir(output, { recursive: true });
    await writeDocument(
      output,
      forecast.id + '.json',
      forecastArchiveRecord.parse({
        forecast,
        priority: alternative.priority,
        conditionId,
        requestKeys: pending.map((trial) => trial.requestKey),
      }),
    );
  }
  const startedAt = new Date().toISOString();
  for (const trial of pending) {
    if (!saved.has(trial.requestKey)) {
      trial.startedAt = startedAt;
    }
    trial.forecastId = forecast.id;
    await writeTrial(directory, trial);
  }
  const results = await Promise.allSettled(
    pending.map(async (trial) => {
      const errors: string[] = [];
      if (alternative.launch_allowed) {
        try {
          trial.acceptedRunId = await client.submit({
            plan,
            fixture,
            mode: condition.mode,
            requestKey: trial.requestKey,
            forecastId: forecast.id,
          });
        } catch (error) {
          errors.push(errorMessage(error));
          if (error instanceof ResearchHttpError && error.status >= 400 && error.status < 500 && error.status !== 408) {
            trial.stoppedSubmission = 'REJECTED';
          }
        }
        if (trial.acceptedRunId || trial.stoppedSubmission) {
          await writeTrial(directory, trial);
        }
      } else {
        trial.stoppedSubmission = 'REJECTED';
        errors.push('Launch rejected by the frozen profile forecast: ' + alternative.blocking_reason);
      }
      trial.observations.push(await collectTrial({ ...evidenceParams, trial, wait: true }, errors));
      await writeTrial(directory, trial);
    }),
  );
  for (const result of results) {
    if (result.status === 'rejected') {
      throw new Error('Could not retain all trial evidence: ' + errorMessage(result.reason));
    }
  }
  pending.forEach(assertSettled);
  return Date.now();
}

export async function runSplit(params: ResearchRunParams, dataset: Split): Promise<void> {
  const { directory, plan, manager, automatic } = params;
  if (dataset === 'EVALUATION' && !automatic) {
    throw new Error('Freeze the calibration profile before starting evaluation');
  }
  const filename = phaseFile(dataset);
  const previous = await optionalDocument(directory, filename, phase);
  if (previous?.completed) {
    return;
  }
  const initialProfile = previous?.initialProfileId
    ? await getProfile(manager, previous.initialProfileId)
    : await activeProfile(manager);
  if (!initialProfile) {
    throw new Error('The research database has no active selection profile');
  }
  const current: Phase = {
    startedAt: previous?.startedAt ?? new Date().toISOString(),
    initialProfileId: initialProfile.id,
    nextCohort: previous?.nextCohort ?? 0,
    nextCohortAt: previous?.nextCohortAt ?? null,
    finishedAt: null,
    completed: false,
    error: null,
  };
  const cohorts = plan.schedule.filter(
    ({ conditionId }) => trialContext(plan, conditionId).condition.split === dataset,
  );
  if (current.nextCohort > cohorts.length) {
    throw new Error('Phase checkpoint does not match the frozen schedule');
  }
  const saved = await readTrials(directory, plan);
  await writeDocument(directory, filename, current);
  let failure: Error | null = null;
  try {
    for (const cohort of cohorts.slice(current.nextCohort)) {
      const delay = current.nextCohortAt === null ? 0 : Date.parse(current.nextCohortAt) - Date.now();
      if (delay > 0) {
        await setTimeout(delay);
      }
      const settledAt = await runCohort(params, cohort, saved);
      current.nextCohort++;
      current.nextCohortAt =
        current.nextCohort < cohorts.length ? new Date(settledAt + plan.timing.isolatedGapMs).toISOString() : null;
      await writeDocument(directory, filename, current);
      console.log(`${dataset} ${current.nextCohort}/${cohorts.length} ${cohort.conditionId}`);
    }
  } catch (error) {
    failure = error instanceof Error ? error : new Error(errorMessage(error));
  }
  current.finishedAt = new Date().toISOString();
  try {
    await activateProfile(manager, initialProfile);
  } catch (error) {
    failure ??= error instanceof Error ? error : new Error(errorMessage(error));
  }
  current.completed = failure === null;
  current.error = failure?.message ?? null;
  await writeDocument(directory, filename, current);
  if (failure) {
    throw failure;
  }
}

export async function refreshTrials(params: ResearchRunParams): Promise<void> {
  const { directory, plan, manager, client, automatic } = params;
  for (const trial of (await readTrials(directory, plan)).values()) {
    const { condition, fixture } = trialContext(plan, trial.conditionId);
    const profile = profileFor(plan, condition, automatic);
    const evidence = await collectTrial({ plan, condition, fixture, profile, manager, client, trial, wait: false });
    trial.observations.push(evidence);
    await writeTrial(directory, trial);
  }
}

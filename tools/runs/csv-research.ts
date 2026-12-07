import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';

import type { EntityManager } from 'typeorm';
import { z } from 'zod';

import { runsDataSource } from '../../apps/runs/src/configs/runs-data-source';
import type { SelectionProfile } from '../../apps/runs/src/domain/selection/contracts/selection.types';
import { databaseEnvironment } from '../../libs/shared/src/configs/database.config';
import { collectTrial, errorMessage, isTerminal } from './research/collect-trial';
import type { Cohort, Condition, Fixture, Plan, Split } from './research/csv-protocol';
import {
  buildFixture,
  buildProfiles,
  buildSchedule,
  deployment,
  isolatedGapMs,
  modeDefinition,
  planDocument,
  protocolVersion,
  sha256,
  split,
  terminalTimeoutMs,
} from './research/csv-protocol';
import { ResearchClient, researchEnvironment, ResearchHttpError } from './research/research-client';
import { buildReport, calibrate, renderReport } from './research/research-report';
import type { Trial } from './research/research-store';
import {
  activateProfile,
  activeProfile,
  expireTrialForecasts,
  findRun,
  frozenCalibration,
  getProfile,
  readDocument,
  readTrials,
  writeDocument,
  writeTrial,
} from './research/research-store';

const command = z.enum(['prepare', 'run', 'collect', 'freeze', 'report']);
const database = databaseEnvironment.extend({
  DB_DATABASE: z.string().regex(/^[a-z0-9_]+_research$/),
});
const phase = z.object({
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
  completed: z.boolean(),
  error: z.string().nullable(),
  initialProfileId: z.uuid().optional(),
  nextCohort: z.int().nonnegative().default(0),
  nextCohortAt: z.iso.datetime().nullable().default(null),
});
type Phase = z.infer<typeof phase>;

async function optionalDocument<T>(directory: string, filename: string, schema: z.ZodType<T>): Promise<T | null> {
  try {
    return await readDocument(directory, filename, schema);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}

function phaseFile(dataset: Split): string {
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

export async function prepare(
  directory: string,
  manager: EntityManager,
  client: ResearchClient,
  settings: { stateMachineArn: string; databaseName: string },
  deploymentPath: string,
): Promise<void> {
  const payload: unknown = JSON.parse(await readFile(deploymentPath, 'utf8'));
  const metadata = deployment.parse(payload);
  const baseline = await activeProfile(manager);
  if (
    !baseline ||
    baseline.definition.runtimes.some(({ region }) => region !== settings.stateMachineArn.split(':')[3])
  ) {
    throw new Error('Activate the AWS CSV baseline for the dedicated research deployment before preparing');
  }
  const profiles = buildProfiles(baseline);
  await mkdir(directory);
  await mkdir(join(directory, 'trials'));
  const id = randomUUID();
  const workflow = await client.publishWorkflow(id);
  const fixtures: Fixture[] = [];
  for (const dataset of split.options) {
    for (const volume of ['SMALL', 'LARGE'] satisfies Fixture['volume'][]) {
      const { input, expected, definition } = buildFixture(dataset, volume);
      await writeFile(join(directory, definition.id + '.csv'), input, { flag: 'wx' });
      await writeFile(join(directory, definition.id + '-expected.csv'), expected, { flag: 'wx' });
      const uploadId = await client.uploadFixture(definition.id, input, randomUUID());
      if (sha256(await client.download(uploadId)) !== definition.inputSha256) {
        throw new Error('Uploaded fixture does not match the frozen input: ' + definition.id);
      }
      fixtures.push({ ...definition, uploadId });
    }
  }
  const plan: Plan = {
    id,
    protocol: protocolVersion,
    preparedAt: new Date().toISOString(),
    deployment: metadata,
    ...settings,
    ...workflow,
    ownerId: client.ownerId,
    ...profiles,
    fixtures,
    ...buildSchedule(fixtures, profiles),
    timing: { isolatedGapMs, terminalTimeoutMs },
  };
  await writeDocument(directory, 'plan.json', planDocument.parse(plan));
  const checksum = sha256(await readFile(join(directory, 'plan.json')));
  await writeFile(join(directory, 'plan.sha256'), checksum + '\n', { flag: 'wx' });
}

interface RunParams {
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

async function runCohort(params: RunParams, cohort: Cohort, saved: Map<string, Trial>): Promise<number> {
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

export async function runSplit(params: RunParams, dataset: Split): Promise<void> {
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

export async function refreshTrials(params: RunParams): Promise<void> {
  const { directory, plan, manager, client, automatic } = params;
  for (const trial of (await readTrials(directory, plan)).values()) {
    const { condition, fixture } = trialContext(plan, trial.conditionId);
    const profile = profileFor(plan, condition, automatic);
    const evidence = await collectTrial({ plan, condition, fixture, profile, manager, client, trial, wait: false });
    trial.observations.push(evidence);
    await writeTrial(directory, trial);
  }
}

async function main(): Promise<void> {
  const [actionValue, directoryValue, argument] = process.argv.slice(2);
  const action = command.safeParse(actionValue);
  if (!action.success || !directoryValue) {
    throw new Error(
      'Usage: csv-research.js <prepare|run|collect|freeze|report> <directory> [deployment.json|CALIBRATION|EVALUATION]',
    );
  }
  const directory = resolve(directoryValue);
  if (action.data === 'prepare' && !argument) {
    throw new Error('Provide deployment.json when preparing a plan');
  }
  const plan = action.data === 'prepare' ? null : await readDocument(directory, 'plan.json', planDocument);
  const planSha256 = plan ? sha256(await readFile(join(directory, 'plan.json'))) : null;
  if (planSha256 && (await readFile(join(directory, 'plan.sha256'), 'utf8')).trim() !== planSha256) {
    throw new Error('The plan differs from the checksum recorded before execution');
  }
  if (action.data === 'report' && plan) {
    const calibration = await loadCalibration(directory, planSha256);
    const report = buildReport(plan, await readTrials(directory, plan), calibration?.profile ?? null);
    await writeDocument(directory, 'report.json', report);
    await writeFile(join(directory, 'report.md'), renderReport(report));
    return;
  }

  const dbSettings = database.parse(process.env);
  const settings = researchEnvironment.parse(process.env);
  const connection = await runsDataSource(dbSettings).initialize();
  const runner = connection.createQueryRunner();
  try {
    const locked: unknown = await runner.query("SELECT pg_try_advisory_lock(hashtext('be-11.csv-research')) AS locked");
    if (
      !z
        .object({ locked: z.literal(true) })
        .array()
        .length(1)
        .safeParse(locked).success
    ) {
      throw new Error('Another BE-11 command is using this research database');
    }
    const client = await ResearchClient.connect(settings);
    if (!plan && argument) {
      await prepare(
        directory,
        runner.manager,
        client,
        {
          stateMachineArn: settings.AWS_STATE_MACHINE_ARN,
          databaseName: dbSettings.DB_DATABASE,
        },
        argument,
      );
    } else if (plan && planSha256) {
      const calibration = await loadCalibration(directory, planSha256);
      if (
        plan.ownerId !== client.ownerId ||
        plan.stateMachineArn !== settings.AWS_STATE_MACHINE_ARN ||
        plan.databaseName !== dbSettings.DB_DATABASE
      ) {
        throw new Error('Research account, database or state machine differs from the frozen plan');
      }
      const params = { directory, plan, manager: runner.manager, client, automatic: calibration?.profile ?? null };
      if (action.data === 'run') {
        await runSplit(params, split.parse(argument));
      } else if (action.data === 'collect') {
        await refreshTrials(params);
      } else if (action.data === 'freeze') {
        if (calibration || !(await readDocument(directory, phaseFile('CALIBRATION'), phase)).completed) {
          throw new Error('Freezing requires a completed calibration phase and can be performed once');
        }
        const result = calibrate(plan, await readTrials(directory, plan));
        await writeDocument(directory, 'calibration.json', {
          ...result,
          frozenAt: new Date().toISOString(),
          planSha256,
        });
      }
    }
  } finally {
    try {
      await runner.query("SELECT pg_advisory_unlock(hashtext('be-11.csv-research'))");
      await runner.release();
    } finally {
      await connection.destroy();
    }
  }
}

async function loadCalibration(
  directory: string,
  planSha256: string | null,
): Promise<z.infer<typeof frozenCalibration> | null> {
  const calibration = await optionalDocument(directory, 'calibration.json', frozenCalibration);
  if (calibration && calibration.planSha256 !== planSha256) {
    throw new Error('Calibration does not match the frozen plan');
  }
  return calibration;
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(errorMessage(error));
    process.exitCode = 1;
  });
}

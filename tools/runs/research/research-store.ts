import { randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { EntityManager } from 'typeorm';
import { z } from 'zod';

import type { SelectionProfile } from '../../../apps/runs/src/domain/selection/contracts/selection.types';
import {
  runtimeEnvironment,
  selectionProfile,
} from '../../../apps/runs/src/domain/selection/contracts/selection.types';
import { SelectionRepository } from '../../../apps/runs/src/domain/selection/repositories/selection.repository';
import { imageVerification } from './image-validation';
import { nodeEvidence, runEvidence } from './research-client';
import type { Plan } from './study-protocol';

const selection = new SelectionRepository();
const delivery = z.object({
  attemptId: z.uuid(),
  environment: runtimeEnvironment.nullable(),
  claimedAt: z.coerce.date().nullable(),
});
const observation = z.object({
  collectedAt: z.iso.datetime(),
  runId: z.uuid().nullable(),
  snapshot: runEvidence.nullable(),
  nodes: nodeEvidence.array(),
  deliveries: delivery.array(),
  matchingConfiguration: z.boolean(),
  verification: z.enum(['PASSED', 'MISMATCH', 'UNVERIFIED']),
  imageChecks: imageVerification.optional(),
  outputSha256: z.string().nullable(),
  errors: z.string().array(),
});
export type Observation = z.infer<typeof observation>;

const trial = z.object({
  conditionId: z.string(),
  requestKey: z.uuid(),
  startedAt: z.iso.datetime(),
  forecastId: z.uuid().nullable(),
  acceptedRunId: z.uuid().nullable(),
  stoppedSubmission: z.enum(['REJECTED', 'INTERRUPTED_GROUP']).optional(),
  observations: observation.array(),
});
export type Trial = z.infer<typeof trial>;

export async function writeDocument(directory: string, filename: string, body: object): Promise<void> {
  const temporary = join(directory, filename + '.' + randomUUID() + '.tmp');
  await writeFile(temporary, JSON.stringify(body, null, 2) + '\n', { flag: 'wx' });
  await rename(temporary, join(directory, filename));
}

export async function readDocument<T>(directory: string, filename: string, schema: z.ZodType<T>): Promise<T> {
  const body: unknown = JSON.parse(await readFile(join(directory, filename), 'utf8'));
  return schema.parse(body);
}

export async function optionalDocument<T>(
  directory: string,
  filename: string,
  schema: z.ZodType<T>,
): Promise<T | null> {
  try {
    return await readDocument(directory, filename, schema);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}

export async function readTrials(directory: string, plan: Plan): Promise<Map<string, Trial>> {
  const trials = new Map<string, Trial>();
  for (const { conditionId, requestKeys } of plan.schedule) {
    for (const key of requestKeys) {
      const saved = await readDocument(join(directory, 'trials'), key + '.json', trial).catch((error: unknown) => {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
          return null;
        }
        throw error;
      });
      if (saved) {
        if (saved.requestKey !== key || saved.conditionId !== conditionId) {
          throw new Error('Trial does not match the frozen schedule: ' + key);
        }
        trials.set(key, saved);
      }
    }
  }
  return trials;
}

export function writeTrial(directory: string, trial: Trial): Promise<void> {
  return writeDocument(join(directory, 'trials'), trial.requestKey + '.json', trial);
}

export async function activateProfile(manager: EntityManager, profile: SelectionProfile): Promise<void> {
  await manager.transaction(async (transaction) => {
    await transaction.query("SELECT pg_advisory_xact_lock(hashtext('app.selection_profiles.activation'))");
    const active = await selection.findActiveProfile(transaction);
    if (active?.id === profile.id) {
      return;
    }
    await transaction.query(
      'INSERT INTO app.selection_profiles (id, definition) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [profile.id, profile.definition],
    );
    const saved = await selection.getProfile(transaction, profile.id);
    const matching: unknown = await transaction.query(
      'SELECT definition = $2::jsonb AS matching FROM app.selection_profiles WHERE id = $1',
      [saved.id, profile.definition],
    );
    if (
      !z
        .object({ matching: z.literal(true) })
        .array()
        .length(1)
        .safeParse(matching).success
    ) {
      throw new Error('A different definition already exists for profile ' + profile.id);
    }
    await transaction.query('UPDATE app.selection_profiles SET is_active = false WHERE is_active');
    await transaction.query('UPDATE app.selection_profiles SET is_active = true WHERE id = $1', [profile.id]);
  });
}

export function activeProfile(manager: EntityManager): Promise<SelectionProfile | null> {
  return selection.findActiveProfile(manager);
}

export function getProfile(manager: EntityManager, id: string): Promise<SelectionProfile> {
  return selection.getProfile(manager, id);
}

export async function expireTrialForecasts(manager: EntityManager, plan: Plan, trials: Trial[]): Promise<void> {
  const forecastIds = [...new Set(trials.flatMap(({ forecastId }) => forecastId ?? []))];
  if (forecastIds.length === 0) {
    return;
  }
  await manager.transaction(async (transaction) => {
    for (const requestKey of trials.map((trial) => trial.requestKey).sort()) {
      // Take the same request lock as Runs so delayed submissions cannot use a retired forecast.
      await transaction.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        plan.ownerId + ':' + plan.workflowVersionId + ':' + requestKey,
      ]);
    }
    await transaction.query(
      `UPDATE app.workflow_forecasts SET expires_at = clock_timestamp()
       WHERE owner_id = $1 AND workflow_version_id = $2 AND id = ANY($3::uuid[]) AND expires_at > clock_timestamp()`,
      [plan.ownerId, plan.workflowVersionId, forecastIds],
    );
  });
}

const storedRun = z.object({
  id: z.uuid(),
  selectionProfileId: z.uuid().nullable(),
  stateMachineArn: z.string().nullable(),
  inputUploadId: z.uuid(),
  priority: z.string(),
});

export async function findRun(
  manager: EntityManager,
  plan: Plan,
  requestKey: string,
): Promise<z.infer<typeof storedRun> | null> {
  const rows: unknown = await manager.query(
    `SELECT id, selection_profile_id AS "selectionProfileId", aws_state_machine_arn AS "stateMachineArn",
            input_upload_id AS "inputUploadId", priority
     FROM app.runs WHERE owner_id = $1 AND workflow_version_id = $2 AND request_key = $3`,
    [plan.ownerId, plan.workflowVersionId, requestKey],
  );
  return storedRun.array().parse(rows)[0] ?? null;
}

export async function readDeliveries(manager: EntityManager, runId: string): Promise<Observation['deliveries']> {
  const rows: unknown = await manager.query(
    `SELECT attempt.id AS "attemptId", attempt.runtime_environment AS environment, attempt.aws_claimed_at AS "claimedAt"
     FROM app.task_attempts AS attempt JOIN app.node_executions AS node ON node.id = attempt.execution_id
     WHERE node.run_id = $1 ORDER BY node.position`,
    [runId],
  );
  return delivery.array().parse(rows);
}

export const frozenCalibration = z.object({
  planSha256: z.string(),
  frozenAt: z.iso.datetime(),
  sourceObservations: z
    .record(z.uuid(), z.object({ index: z.int().nonnegative(), sha256: z.string().regex(/^[a-f0-9]{64}$/) }))
    .optional(),
  profile: selectionProfile,
  sources: z.record(z.uuid(), z.object({ runId: z.uuid(), attemptId: z.uuid(), requestKey: z.uuid() }).array()),
});

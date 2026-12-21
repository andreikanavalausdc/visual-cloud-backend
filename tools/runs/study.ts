import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import type { EntityManager } from 'typeorm';
import { z } from 'zod';

import { runsDataSource } from '../../apps/runs/src/configs/runs-data-source';
import { databaseEnvironment } from '../../libs/shared/src/configs/database.config';
import { freezeCalibration, loadCalibration } from './research/calibration-file';
import { buildFixture, operations } from './research/csv-protocol';
import { inspectForecastArchive } from './research/forecast-archive';
import { accountingNotes } from './research/image-accounting';
import { buildImageFixture, imageOperations } from './research/image-protocol';
import { ResearchClient, researchEnvironment } from './research/research-client';
import { buildReport, renderReport } from './research/research-report';
import { activeProfile, readDocument, readTrials, writeDocument } from './research/research-store';
import { refreshTrials, runSplit } from './research/run-study-phase';
import type { Fixture, Plan } from './research/study-protocol';
import {
  buildProfiles,
  buildSchedule,
  deployment,
  imageProtocolVersion,
  isolatedGapMs,
  planDocument,
  protocolVersion,
  sha256,
  split,
  terminalTimeoutMs,
} from './research/study-protocol';

export { refreshTrials, runSplit } from './research/run-study-phase';

const command = z.enum(['prepare', 'run', 'collect', 'freeze', 'report']);
const database = databaseEnvironment.extend({
  DB_DATABASE: z.string().regex(/^[a-z0-9_]+_research$/),
});

export async function prepare(
  directory: string,
  manager: EntityManager,
  client: ResearchClient,
  settings: { stateMachineArn: string; databaseName: string },
  deploymentPath: string,
  kind: 'CSV' | 'IMAGE' = 'CSV',
): Promise<void> {
  const payload: unknown = JSON.parse(await readFile(deploymentPath, 'utf8'));
  const metadata = deployment.parse(payload);
  const studyProtocol = kind === 'IMAGE' ? imageProtocolVersion : protocolVersion;
  if (
    (metadata.protocol && metadata.protocol !== studyProtocol) ||
    (metadata.imageRelease && metadata.protocol !== imageProtocolVersion)
  ) {
    throw new Error('Deployment manifest protocol does not match the study command');
  }
  if (kind === 'IMAGE') {
    if (!client.supportsImages) throw new Error('Auth does not advertise image workflows on this deployment');
    if (metadata.dataOrigin === 'OBSERVED' && metadata.imageRelease?.stateMachineArn !== settings.stateMachineArn) {
      throw new Error('An observed image study requires the BE-13 release manifest for the active state machine');
    }
  }
  const baseline = await activeProfile(manager);
  if (
    !baseline ||
    baseline.definition.runtimes.some(({ region }) => region !== settings.stateMachineArn.split(':')[3])
  ) {
    throw new Error('Activate the AWS baseline for the dedicated research deployment before preparing');
  }
  if (
    kind === 'IMAGE' &&
    (baseline.definition.costModel.version !== 2 ||
      !baseline.definition.policy.imageModel ||
      baseline.definition.runtimes.some((runtime) => !runtime.image))
  )
    throw new Error('Activate the image-capable profile with cost model v2 first');
  const steps = kind === 'IMAGE' ? imageOperations : operations;
  const profiles = buildProfiles(baseline);
  await mkdir(directory);
  await mkdir(join(directory, 'trials'));
  const id = randomUUID();
  const workflow = await client.publishWorkflow(id, steps, kind);
  const fixtures: Fixture[] = [];
  for (const dataset of split.options) {
    for (const volume of ['SMALL', 'LARGE'] satisfies Fixture['volume'][]) {
      const { input, expected, definition } =
        kind === 'IMAGE' ? await buildImageFixture(dataset, volume) : buildFixture(dataset, volume);
      await writeFile(join(directory, definition.id + (kind === 'IMAGE' ? '.png' : '.csv')), input, { flag: 'wx' });
      await writeFile(
        join(directory, definition.id + (kind === 'IMAGE' ? '-expected.rgb' : '-expected.csv')),
        expected,
        { flag: 'wx' },
      );
      const uploadId = await client.uploadFixture(definition.id, input, randomUUID());
      if (sha256(await client.download(uploadId)) !== definition.inputSha256) {
        throw new Error('Uploaded fixture does not match the frozen input: ' + definition.id);
      }
      fixtures.push({ ...definition, uploadId });
    }
  }
  const plan: Plan = {
    id,
    protocol: studyProtocol,
    preparedAt: new Date().toISOString(),
    deployment: metadata,
    ...settings,
    ...workflow,
    ownerId: client.ownerId,
    ...profiles,
    fixtures,
    ...buildSchedule(fixtures, steps, profiles),
    timing: { isolatedGapMs, terminalTimeoutMs },
  };
  await writeDocument(directory, 'plan.json', planDocument.parse(plan));
  if (kind === 'IMAGE') await writeDocument(directory, 'accounting-notes.json', accountingNotes);
  const checksum = sha256(await readFile(join(directory, 'plan.json')));
  await writeFile(join(directory, 'plan.sha256'), checksum + '\n', { flag: 'wx' });
}

export async function main(kind: 'CSV' | 'IMAGE'): Promise<void> {
  const [actionValue, directoryValue, argument] = process.argv.slice(2);
  const action = command.safeParse(actionValue);
  if (!action.success || !directoryValue) {
    throw new Error(
      'Usage: <csv|image>-research.js <prepare|run|collect|freeze|report> <directory> [deployment.json|CALIBRATION|EVALUATION]',
    );
  }
  const directory = resolve(directoryValue);
  if (action.data === 'prepare' && !argument) {
    throw new Error('Provide deployment.json when preparing a plan');
  }
  const plan = action.data === 'prepare' ? null : await readDocument(directory, 'plan.json', planDocument);
  if (plan && plan.protocol !== (kind === 'IMAGE' ? imageProtocolVersion : protocolVersion))
    throw new Error('Protocol does not match research command');
  const planSha256 = plan ? sha256(await readFile(join(directory, 'plan.json'))) : null;
  if (planSha256 && (await readFile(join(directory, 'plan.sha256'), 'utf8')).trim() !== planSha256) {
    throw new Error('The plan differs from the checksum recorded before execution');
  }
  if (action.data === 'report' && plan) {
    const calibration = await loadCalibration(directory, planSha256, plan);
    const trials = await readTrials(directory, plan);
    const automatic = calibration?.profile ?? null;
    const forecasts = kind === 'IMAGE' ? await inspectForecastArchive(directory, plan, trials, automatic) : undefined;
    const report = buildReport(plan, trials, automatic, forecasts);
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
      throw new Error('Another research command is using this research database');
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
        kind,
      );
    } else if (plan && planSha256) {
      const calibration = await loadCalibration(directory, planSha256, plan);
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
        await freezeCalibration(directory, plan, planSha256);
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

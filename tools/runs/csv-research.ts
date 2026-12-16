import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import type { EntityManager } from 'typeorm';
import { z } from 'zod';

import { runsDataSource } from '../../apps/runs/src/configs/runs-data-source';
import { databaseEnvironment } from '../../libs/shared/src/configs/database.config';
import { errorMessage } from './research/collect-trial';
import type { Fixture, Plan } from './research/csv-protocol';
import {
  buildFixture,
  buildProfiles,
  buildSchedule,
  deployment,
  isolatedGapMs,
  planDocument,
  protocolVersion,
  sha256,
  split,
  terminalTimeoutMs,
} from './research/csv-protocol';
import { ResearchClient, researchEnvironment } from './research/research-client';
import { buildReport, calibrate, renderReport } from './research/research-report';
import {
  activeProfile,
  frozenCalibration,
  optionalDocument,
  readDocument,
  readTrials,
  writeDocument,
} from './research/research-store';
import { phase, phaseFile, refreshTrials, runSplit } from './research/run-study-phase';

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

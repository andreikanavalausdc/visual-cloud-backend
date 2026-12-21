import { randomUUID } from 'node:crypto';

import { z } from 'zod';

import { runsDataSource } from '../../apps/runs/src/configs/runs-data-source';
import { stateMachineArn } from '../../apps/runs/src/configs/schema.config';
import { runtimeEnvironment, selectionProfile } from '../../apps/runs/src/domain/selection/contracts/selection.types';
import { databaseEnvironment } from '../../libs/shared/src/configs/database.config';

const profileEnvironment = databaseEnvironment.extend({
  AWS_STATE_MACHINE_ARN: stateMachineArn,
  AWS_ENABLE_IMAGES: z.enum(['true', 'false']).default('false'),
  AWS_FIXED_TEST_ENVIRONMENT: runtimeEnvironment.optional(),
});
const csvProfileId = '16707cf1-7f6a-4f20-8d46-000000000010';

async function main(): Promise<void> {
  const settings = profileEnvironment.parse(process.env);
  const region = z.string().min(1).parse(settings.AWS_STATE_MACHINE_ARN.split(':')[3]);
  const database = await runsDataSource(settings).initialize();
  try {
    const profileId = await database.transaction(async (manager) => {
      await manager.query("SELECT pg_advisory_xact_lock(hashtext('app.selection_profiles.activation'))");
      const rows: unknown = await manager.query('SELECT id, definition FROM app.selection_profiles WHERE id = $1', [
        settings.AWS_ENABLE_IMAGES === 'true' ? '35411811-306b-43d2-be26-cb97f2649a04' : csvProfileId,
      ]);
      const [baseline] = selectionProfile.array().parse(rows);
      if (!baseline) {
        throw new Error('Selection profile is missing');
      }

      const { AWS_FIXED_TEST_ENVIRONMENT: fixed } = settings;
      const profile = selectionProfile.parse({
        id: randomUUID(),
        definition: {
          ...baseline.definition,
          costModel: {
            ...baseline.definition.costModel,
            id: '16707cf1-7f6a-4f20-8d46-000000000022',
            version: 2,
            includesWorkerIdle: true,
            accountingScope:
              'Synthetic rates for observed compute, dispatch, run overhead and accounted Worker idle. ' +
              'Storage, transfer, logging and hosting are outside this model.',
          },
          policy: {
            ...baseline.definition.policy,
            id: randomUUID(),
            version: settings.AWS_ENABLE_IMAGES === 'true' ? 5 : 2,
            fallbackOrder: fixed ? [fixed] : baseline.definition.policy.fallbackOrder,
          },
          runtimes: baseline.definition.runtimes
            .filter((runtime) => !fixed || runtime.environment === fixed)
            .map((runtime) => ({
              ...runtime,
              id: randomUUID(),
              version: settings.AWS_ENABLE_IMAGES === 'true' ? 4 : 2,
              region,
              cpuUnits: runtime.environment === 'WORKER' ? 256 : runtime.cpuUnits,
            })),
        },
      });
      await manager.query('UPDATE app.selection_profiles SET is_active = false WHERE is_active');
      await manager.query('INSERT INTO app.selection_profiles (id, definition, is_active) VALUES ($1, $2, true)', [
        profile.id,
        profile.definition,
      ]);
      return profile.id;
    });
    console.log('AWS selection profile activated: ' + profileId);
  } finally {
    await database.destroy();
  }
}

main().catch(() => {
  console.error('AWS selection profile activation failed');
  process.exitCode = 1;
});

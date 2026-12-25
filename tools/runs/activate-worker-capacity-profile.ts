import { readFile } from 'node:fs/promises';

import { z } from 'zod';

import { runsDataSource } from '../../apps/runs/src/configs/runs-data-source';
import { selectionProfile } from '../../apps/runs/src/domain/selection/contracts/selection.types';
import { workerCapacityPolicy } from '../../apps/runs/src/domain/selection/contracts/worker-capacity.types';
import { databaseEnvironment } from '../../libs/shared/src/configs/database.config';
import { activateProfile, getProfile } from './research/research-store';

const activation = z.strictObject({
  baseProfileId: z.uuid(),
  profileId: z.uuid(),
  policyId: z.uuid(),
  workerCapacity: workerCapacityPolicy,
});

async function main(): Promise<void> {
  const [file] = process.argv.slice(2);
  if (!file) throw new Error('Provide the path to the Worker capacity profile settings');
  const data: unknown = JSON.parse(await readFile(file, 'utf8'));
  const input = activation.parse(data);
  const database = await runsDataSource(databaseEnvironment.parse(process.env)).initialize();
  try {
    const base = await getProfile(database.manager, input.baseProfileId);
    if (!base.definition.runtimes.some(({ environment }) => environment === 'WORKER')) {
      throw new Error('The base profile has no Worker configuration');
    }
    if (input.profileId === base.id || input.policyId === base.definition.policy.id) {
      throw new Error('Use new profile and policy IDs for the capacity policy');
    }
    const profile = selectionProfile.parse({
      id: input.profileId,
      definition: {
        ...base.definition,
        policy: {
          ...base.definition.policy,
          id: input.policyId,
          version: base.definition.policy.version + 1,
          workerCapacity: input.workerCapacity,
        },
      },
    });
    await activateProfile(database.manager, profile);
    console.log('Worker capacity selection profile activated: ' + profile.id);
  } finally {
    await database.destroy();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Worker capacity profile activation failed');
  process.exitCode = 1;
});

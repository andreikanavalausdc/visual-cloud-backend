import { readFile } from 'node:fs/promises';

import { z } from 'zod';

import { runsDataSource } from '../../apps/runs/src/configs/runs-data-source';
import { stateMachineArn } from '../../apps/runs/src/configs/schema.config';
import { resourceId } from '../../apps/runs/src/domain/run/contracts/run-identity.schema';
import { WorkerObservationWindowError } from '../../apps/runs/src/domain/run/exceptions/run.error';
import { RunMeasurementsRepository } from '../../apps/runs/src/domain/run/repositories/run-measurements.repository';
import { RunsRepository } from '../../apps/runs/src/domain/run/repositories/runs.repository';
import { databaseEnvironment } from '../../libs/shared/src/configs/database.config';

const duration = z.int().nonnegative();
const optionalDuration = duration.optional();
const timestamp = z.iso.datetime();

const attemptObservationDTO = z
  .strictObject({
    processing_ms: optionalDuration,
    actual_cpu_microseconds: optionalDuration,
    peak_memory_bytes: optionalDuration,
    billed_ms: optionalDuration,
  })
  .refine((value) => Object.values(value).some((field) => field !== undefined));

const workerObservationWindowDTO = z
  .strictObject({
    state_machine_arn: stateMachineArn,
    selection_profile_id: z.uuid(),
    starts_at: timestamp,
    ends_at: timestamp,
    provisioned_worker_ms: duration,
  })
  .refine(({ starts_at, ends_at }) => Date.parse(starts_at) < Date.parse(ends_at));

const observationDocument = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('attempt'), attempt_id: resourceId, measurement: attemptObservationDTO }),
  z.strictObject({ kind: z.literal('worker_window'), window: workerObservationWindowDTO }),
]);

async function main(): Promise<void> {
  const file = process.argv[2];
  if (!file) {
    throw new Error('Provide a JSON observation file');
  }
  const payload: unknown = JSON.parse(await readFile(file, 'utf8'));
  const document = observationDocument.parse(payload);
  const database = await runsDataSource(databaseEnvironment.parse(process.env)).initialize();
  try {
    const runs = new RunsRepository(database, new RunMeasurementsRepository());
    if (document.kind === 'attempt') {
      const { measurement } = document;
      const accepted = await runs.recordAttemptObservation(
        { attemptId: document.attempt_id },
        {
          processingMs: measurement.processing_ms,
          actualCpuMicroseconds: measurement.actual_cpu_microseconds,
          peakMemoryBytes: measurement.peak_memory_bytes,
          billedMs: measurement.billed_ms,
        },
      );
      if (!accepted) {
        throw new Error('Observation requires an existing AWS attempt that was dispatched');
      }
      console.log(JSON.stringify({ attempt_id: document.attempt_id }));
      return;
    }

    const { window } = document;
    const result = await runs.closeWorkerObservationWindow({
      stateMachineArn: window.state_machine_arn,
      selectionProfileId: window.selection_profile_id,
      startsAt: new Date(window.starts_at),
      endsAt: new Date(window.ends_at),
      provisionedWorkerMs: window.provisioned_worker_ms,
    });
    console.log(
      JSON.stringify({
        window_id: result.id,
        idle_cost: result.idleCost,
        unallocated_idle_cost: result.unallocatedIdleCost,
      }),
    );
  } finally {
    await database.destroy();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof WorkerObservationWindowError ? error.message : 'Runs measurement import failed');
  process.exitCode = 1;
});

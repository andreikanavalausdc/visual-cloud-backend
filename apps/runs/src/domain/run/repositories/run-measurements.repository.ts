import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { z } from 'zod';

import { costModelVersion } from '../../selection/contracts/cost-model.types';
import type { RuntimeEnvironment, SelectionProfile } from '../../selection/contracts/selection.types';
import { runtimeDecision, selectionProfile } from '../../selection/contracts/selection.types';
import { formatCost } from '../../selection/services/runtime-predictor';
import type {
  AttemptMeasurements,
  CloseWorkerObservationWindowInput,
  RecordAttemptObservationInput,
  RunMeasurements,
} from '../contracts/run-measurements.types';
import { allocateWorkerIdleCost, computeCostNano } from '../helpers/calculate-runtime-cost.helper';

const integerText = z.string().regex(/^\d+$/);
const storedInteger = integerText.transform(Number).pipe(z.int().nonnegative());
const storedNano = integerText.transform(BigInt);
const rawObservation = z.object({
  processingMs: storedInteger.nullable(),
  actualCpuMicroseconds: storedInteger.nullable(),
  peakMemoryBytes: storedInteger.nullable(),
  billedMs: storedInteger.nullable(),
  modeledCostNano: storedNano.nullable(),
  recordedAt: z.date(),
});
const profileDefinition = selectionProfile.shape.definition;
const pricedAttempt = z.object({
  decision: runtimeDecision.nullable(),
  definition: profileDefinition.nullable(),
});
const workerAttempt = pricedAttempt.extend({
  runId: z.uuid(),
  awsClaimedAt: z.date().nullable(),
  attemptFinishedAt: z.date().nullable(),
  runFinishedAt: z.date().nullable(),
  processingMs: storedInteger.nullable(),
});
const workerWindow = z.object({
  id: z.uuid(),
  selectionProfileId: z.uuid(),
  startsAt: z.date(),
  endsAt: z.date(),
  provisionedWorkerMs: storedInteger,
  idleCostNano: storedNano,
  unallocatedIdleCostNano: storedNano,
});
const runMeasurementSources = z.object({
  durationMs: storedInteger.nullable(),
  isAws: z.boolean(),
  model: profileDefinition.shape.costModel.nullable(),
  missingAttemptCost: z.boolean(),
  includesWorker: z.boolean(),
  attemptCostNano: storedNano,
  idleCostNano: storedNano.nullable(),
  startsAt: z.date().nullable(),
  endsAt: z.date().nullable(),
});
const idRows = z.object({ id: z.uuid() }).array();

type Runtime = SelectionProfile['definition']['runtimes'][number];

function selectedRuntime({ decision, definition }: z.infer<typeof pricedAttempt>): Runtime | undefined {
  const configurationId = decision?.candidates.find((candidate) => candidate.id === decision.selectedCandidateId)
    ?.runtimeConfiguration.id;
  return definition?.runtimes.find((runtime) => runtime.id === configurationId);
}

function sameWorkerRates(runtime: Runtime, worker: Runtime): boolean {
  return (
    runtime.region === worker.region &&
    runtime.executionModel === worker.executionModel &&
    runtime.cpuUnits === worker.cpuUnits &&
    runtime.memoryMib === worker.memoryMib &&
    runtime.cpuSecondNano === worker.cpuSecondNano &&
    runtime.memoryGibSecondNano === worker.memoryGibSecondNano &&
    runtime.requestNano === worker.requestNano
  );
}

export class WorkerObservationWindowError extends Error {}

@Injectable()
export class RunMeasurementsRepository {
  async lockWorkerPool(manager: EntityManager, stateMachineArn: string): Promise<void> {
    await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [stateMachineArn]);
  }

  async lockRunForObservation(
    manager: EntityManager,
    params: { attemptId: string; environment?: RuntimeEnvironment },
  ): Promise<string | null> {
    const rows: unknown = await manager.query(
      `SELECT run.id FROM app.runs AS run
       JOIN app.node_executions AS node ON node.run_id = run.id
       JOIN app.task_attempts AS attempt ON attempt.execution_id = node.id
       WHERE attempt.id = $1 AND run.aws_state_machine_arn IS NOT NULL
         AND ($2::text IS NULL OR (attempt.runtime_environment = $2 AND attempt.aws_claimed_at IS NOT NULL))
         AND attempt.started_at IS NOT NULL
       FOR UPDATE OF run`,
      [params.attemptId, params.environment ?? null],
    );
    return idRows.parse(rows)[0]?.id ?? null;
  }

  async fillAttemptObservation(
    manager: EntityManager,
    attemptId: string,
    fields: RecordAttemptObservationInput,
  ): Promise<boolean> {
    const rows: unknown = await manager.query(
      `SELECT profile.definition, selection.decision,
              measurement.processing_ms::text AS "processingMs",
              measurement.actual_cpu_microseconds::text AS "actualCpuMicroseconds",
              measurement.peak_memory_bytes::text AS "peakMemoryBytes",
              measurement.billed_ms::text AS "billedMs",
              measurement.modeled_cost_nano::text AS "modeledCostNano", measurement.recorded_at AS "recordedAt"
       FROM app.task_attempts AS attempt
       JOIN app.node_executions AS node ON node.id = attempt.execution_id
       JOIN app.runs AS run ON run.id = node.run_id
       LEFT JOIN app.selection_profiles AS profile ON profile.id = run.selection_profile_id
       LEFT JOIN app.selection_decisions AS selection ON selection.id = attempt.selection_decision_id
       LEFT JOIN app.task_measurements AS measurement ON measurement.attempt_id = attempt.id
       WHERE attempt.id = $1`,
      [attemptId],
    );
    const [source] = pricedAttempt
      .extend({ ...rawObservation.shape, recordedAt: z.date().nullable() })
      .array()
      .parse(rows);
    if (!source) {
      return false;
    }

    const processingMs = source.processingMs ?? fields.processingMs ?? null;
    const actualCpuMicroseconds = source.actualCpuMicroseconds ?? fields.actualCpuMicroseconds ?? null;
    const peakMemoryBytes = source.peakMemoryBytes ?? fields.peakMemoryBytes ?? null;
    const billedMs = source.billedMs ?? fields.billedMs ?? null;
    const runtime = selectedRuntime(source);
    const chargeMs = runtime?.environment === 'WORKER' ? processingMs : billedMs;
    const modeledCostNano =
      source.modeledCostNano ??
      (runtime && chargeMs !== null ? computeCostNano(runtime, chargeMs) + BigInt(runtime.requestNano) : null);
    if (
      processingMs === source.processingMs &&
      actualCpuMicroseconds === source.actualCpuMicroseconds &&
      peakMemoryBytes === source.peakMemoryBytes &&
      billedMs === source.billedMs &&
      modeledCostNano === source.modeledCostNano
    ) {
      return false;
    }

    await manager.query(
      `INSERT INTO app.task_measurements
         (attempt_id, processing_ms, actual_cpu_microseconds, peak_memory_bytes, billed_ms, modeled_cost_nano)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (attempt_id) DO UPDATE SET
         processing_ms = EXCLUDED.processing_ms, actual_cpu_microseconds = EXCLUDED.actual_cpu_microseconds,
         peak_memory_bytes = EXCLUDED.peak_memory_bytes, billed_ms = EXCLUDED.billed_ms,
         modeled_cost_nano = EXCLUDED.modeled_cost_nano, recorded_at = clock_timestamp()`,
      [attemptId, processingMs, actualCpuMicroseconds, peakMemoryBytes, billedMs, modeledCostNano?.toString() ?? null],
    );
    return true;
  }

  async ensureAttemptMeasurement(manager: EntityManager, attemptId: string): Promise<void> {
    await manager.query(
      'INSERT INTO app.task_measurements (attempt_id) VALUES ($1) ON CONFLICT (attempt_id) DO NOTHING',
      [attemptId],
    );
  }

  async refreshRunMeasurement(manager: EntityManager, runId: string): Promise<boolean> {
    const rows: unknown = await manager.query(
      `SELECT CASE WHEN run.finished_at >= run.accepted_at
                THEN FLOOR(EXTRACT(EPOCH FROM (run.finished_at - run.accepted_at)) * 1000)::text
              END AS "durationMs",
              run.aws_state_machine_arn IS NOT NULL AS "isAws", profile.definition->'costModel' AS model,
              charges."missingAttemptCost", charges."includesWorker", charges."attemptCostNano",
              allocation.allocated_idle_cost_nano::text AS "idleCostNano",
              observation_window.starts_at AS "startsAt", observation_window.ends_at AS "endsAt"
       FROM app.runs AS run
       LEFT JOIN app.selection_profiles AS profile ON profile.id = run.selection_profile_id
       LEFT JOIN app.worker_idle_allocations AS allocation ON allocation.run_id = run.id
       LEFT JOIN app.worker_observation_windows AS observation_window ON observation_window.id = allocation.window_id
       CROSS JOIN LATERAL (
         SELECT COUNT(*) <> COUNT(measurement.modeled_cost_nano) AS "missingAttemptCost",
                COALESCE(BOOL_OR(attempt.runtime_environment = 'WORKER'), false) AS "includesWorker",
                COALESCE(SUM(measurement.modeled_cost_nano), 0)::text AS "attemptCostNano"
         FROM app.node_executions AS node
         JOIN app.task_attempts AS attempt ON attempt.execution_id = node.id
         LEFT JOIN app.task_measurements AS measurement ON measurement.attempt_id = attempt.id
         WHERE node.run_id = run.id
       ) AS charges
       WHERE run.id = $1 AND run.finished_at IS NOT NULL`,
      [runId],
    );
    const [source] = runMeasurementSources.array().parse(rows);
    if (!source) {
      return false;
    }

    const { model, isAws, includesWorker, idleCostNano } = source;
    let unavailableReason: string | null = null;
    if (!isAws) {
      unavailableReason = 'LOCAL_EXECUTION';
    } else if (!model) {
      unavailableReason = 'COST_MODEL_UNAVAILABLE';
    } else if (source.missingAttemptCost) {
      unavailableReason = 'ATTEMPT_COST_UNAVAILABLE';
    } else if (model.includesWorkerIdle && includesWorker && idleCostNano === null) {
      unavailableReason = 'WORKER_OBSERVATION_WINDOW_UNAVAILABLE';
    }
    const costNano =
      unavailableReason === null && model
        ? source.attemptCostNano + BigInt(model.runOverheadNano) + (idleCostNano ?? 0n)
        : null;
    const measurement: Omit<RunMeasurements, 'recordedAt'> = {
      endToEndMs: source.durationMs,
      modeledCost: costNano === null ? null : formatCost(costNano),
      costModel: isAws && model ? costModelVersion.parse(model) : null,
      allocatedIdleCost: idleCostNano === null ? null : formatCost(idleCostNano),
      observationWindowStart: source.startsAt?.toISOString() ?? null,
      observationWindowEnd: source.endsAt?.toISOString() ?? null,
      unavailableReason: unavailableReason ?? (source.durationMs === null ? 'RUN_DURATION_UNAVAILABLE' : null),
    };
    const changed: unknown = await manager.query(
      `WITH updated AS (
         INSERT INTO app.run_measurements AS existing (run_id, measurement)
         VALUES ($1, $2::jsonb || JSONB_BUILD_OBJECT('recordedAt', $3::text))
         ON CONFLICT (run_id) DO UPDATE SET measurement = EXCLUDED.measurement
         WHERE (existing.measurement - 'recordedAt') IS DISTINCT FROM $2::jsonb
         RETURNING run_id AS id
       )
       SELECT id FROM updated`,
      [runId, measurement, new Date().toISOString()],
    );
    return idRows.parse(changed).length > 0;
  }

  async readAttemptMeasurement(manager: EntityManager, attemptId: string): Promise<AttemptMeasurements | null> {
    const rows: unknown = await manager.query(
      `SELECT processing_ms::text AS "processingMs", actual_cpu_microseconds::text AS "actualCpuMicroseconds",
              peak_memory_bytes::text AS "peakMemoryBytes", billed_ms::text AS "billedMs",
              modeled_cost_nano::text AS "modeledCostNano", recorded_at AS "recordedAt", selection.decision
       FROM app.task_measurements AS measurement
       JOIN app.task_attempts AS attempt ON attempt.id = measurement.attempt_id
       LEFT JOIN app.selection_decisions AS selection ON selection.id = attempt.selection_decision_id
       WHERE measurement.attempt_id = $1`,
      [attemptId],
    );
    const [source] = rawObservation.extend({ decision: runtimeDecision.nullable() }).array().parse(rows);
    if (!source) {
      return null;
    }
    const { processingMs, actualCpuMicroseconds, peakMemoryBytes, billedMs, modeledCostNano } = source;
    return {
      processingMs,
      actualCpuSeconds: actualCpuMicroseconds === null ? null : actualCpuMicroseconds / 1_000_000,
      peakMemoryBytes,
      billedMs,
      modeledCost: modeledCostNano === null ? null : formatCost(modeledCostNano),
      costModel: source.decision?.costModel ?? null,
      unavailableReason:
        modeledCostNano === null
          ? 'ATTEMPT_COST_UNAVAILABLE'
          : processingMs === null || actualCpuMicroseconds === null || peakMemoryBytes === null
            ? 'RESOURCE_MEASUREMENT_UNAVAILABLE'
            : null,
      recordedAt: source.recordedAt.toISOString(),
    };
  }

  async closeWorkerObservationWindow(
    manager: EntityManager,
    input: CloseWorkerObservationWindowInput,
  ): Promise<{ id: string; affectedRunIds: string[]; idleCost: string; unallocatedIdleCost: string }> {
    const { stateMachineArn, selectionProfileId, startsAt, endsAt, provisionedWorkerMs } = input;
    await this.lockWorkerPool(manager, stateMachineArn);
    const overlapping: unknown = await manager.query(
      `SELECT id, selection_profile_id AS "selectionProfileId", starts_at AS "startsAt", ends_at AS "endsAt",
              provisioned_worker_ms::text AS "provisionedWorkerMs", idle_cost_nano::text AS "idleCostNano",
              unallocated_idle_cost_nano::text AS "unallocatedIdleCostNano"
       FROM app.worker_observation_windows
       WHERE state_machine_arn = $1 AND starts_at < $3 AND ends_at > $2`,
      [stateMachineArn, startsAt, endsAt],
    );
    const [existing] = workerWindow.array().parse(overlapping);
    if (existing) {
      if (
        existing.startsAt.getTime() !== startsAt.getTime() ||
        existing.endsAt.getTime() !== endsAt.getTime() ||
        existing.selectionProfileId !== selectionProfileId ||
        existing.provisionedWorkerMs !== provisionedWorkerMs
      ) {
        throw new WorkerObservationWindowError('Worker observation window overlaps accounting already recorded');
      }
      return {
        id: existing.id,
        affectedRunIds: [],
        idleCost: formatCost(existing.idleCostNano),
        unallocatedIdleCost: formatCost(existing.unallocatedIdleCostNano),
      };
    }

    const profileRows: unknown = await manager.query(
      'SELECT id, definition FROM app.selection_profiles WHERE id = $1 AND $2::timestamptz <= clock_timestamp()',
      [selectionProfileId, endsAt],
    );
    const [profile] = selectionProfile.array().parse(profileRows);
    const workers = profile?.definition.runtimes.filter((runtime) => runtime.environment === 'WORKER') ?? [];
    const [worker] = workers;
    if (
      !worker ||
      workers.length !== 1 ||
      !profile?.definition.costModel.includesWorkerIdle ||
      worker.region !== stateMachineArn.split(':')[3]
    ) {
      throw new WorkerObservationWindowError('Expected an elapsed window and a Worker tariff for this region');
    }

    const overlappingRuns: unknown = await manager.query(
      `SELECT run.id FROM app.runs AS run
       WHERE run.aws_state_machine_arn = $1 AND EXISTS (
         SELECT 1 FROM app.node_executions AS node
         JOIN app.task_attempts AS attempt ON attempt.execution_id = node.id
         WHERE node.run_id = run.id AND attempt.runtime_environment = 'WORKER'
           AND attempt.aws_claimed_at < $3 AND (attempt.finished_at IS NULL OR attempt.finished_at > $2)
       ) ORDER BY run.id FOR UPDATE OF run`,
      [stateMachineArn, startsAt, endsAt],
    );
    const affectedRunIds = idRows.parse(overlappingRuns).map(({ id }) => id);
    const attempts: unknown = await manager.query(
      `SELECT run.id AS "runId", run.finished_at AS "runFinishedAt", profile.definition, selection.decision,
              attempt.aws_claimed_at AS "awsClaimedAt", attempt.finished_at AS "attemptFinishedAt",
              measurement.processing_ms::text AS "processingMs"
       FROM app.runs AS run
       JOIN app.node_executions AS node ON node.run_id = run.id
       JOIN app.task_attempts AS attempt ON attempt.execution_id = node.id
       LEFT JOIN app.selection_profiles AS profile ON profile.id = run.selection_profile_id
       LEFT JOIN app.selection_decisions AS selection ON selection.id = attempt.selection_decision_id
       LEFT JOIN app.task_measurements AS measurement ON measurement.attempt_id = attempt.id
       WHERE run.id = ANY($1::uuid[]) AND attempt.runtime_environment = 'WORKER' AND attempt.aws_claimed_at IS NOT NULL`,
      [affectedRunIds],
    );
    const processingMsByRun = new Map<string, bigint>();
    let activeMs = 0n;
    for (const attempt of workerAttempt.array().parse(attempts)) {
      const { runId, runFinishedAt, attemptFinishedAt, awsClaimedAt, processingMs } = attempt;
      const runtime = selectedRuntime(attempt);
      if (
        !runFinishedAt ||
        !attemptFinishedAt ||
        !awsClaimedAt ||
        awsClaimedAt < startsAt ||
        attemptFinishedAt > endsAt ||
        processingMs === null ||
        !runtime ||
        !sameWorkerRates(runtime, worker) ||
        attempt.definition?.costModel.id !== profile.definition.costModel.id ||
        attempt.definition.costModel.version !== profile.definition.costModel.version ||
        attempt.definition.costModel.currency !== profile.definition.costModel.currency
      ) {
        throw new WorkerObservationWindowError(
          'Window must cover all observed Worker attempts of each affected run at matching rates',
        );
      }
      const duration = BigInt(processingMs);
      activeMs += duration;
      processingMsByRun.set(runId, (processingMsByRun.get(runId) ?? 0n) + duration);
    }
    if (activeMs > BigInt(provisionedWorkerMs)) {
      throw new WorkerObservationWindowError('Observed processing exceeds the provisioned Worker time');
    }
    const idleCostNano = computeCostNano(worker, Number(BigInt(provisionedWorkerMs) - activeMs));
    const allocations = allocateWorkerIdleCost(idleCostNano, processingMsByRun);
    const unallocatedIdle = allocations.size === 0 ? idleCostNano : 0n;
    const id = randomUUID();
    await manager.query(
      `INSERT INTO app.worker_observation_windows
         (id, state_machine_arn, selection_profile_id, starts_at, ends_at, provisioned_worker_ms,
          idle_cost_nano, unallocated_idle_cost_nano)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        id,
        stateMachineArn,
        selectionProfileId,
        startsAt,
        endsAt,
        provisionedWorkerMs,
        idleCostNano.toString(),
        unallocatedIdle.toString(),
      ],
    );
    // A run with observed zero work has a known zero share even when the pool has no positive processing time.
    for (const runId of affectedRunIds) {
      await manager.query('INSERT INTO app.worker_idle_allocations VALUES ($1, $2, $3)', [
        runId,
        id,
        (allocations.get(runId) ?? 0n).toString(),
      ]);
    }
    return { id, affectedRunIds, idleCost: formatCost(idleCostNano), unallocatedIdleCost: formatCost(unallocatedIdle) };
  }
}

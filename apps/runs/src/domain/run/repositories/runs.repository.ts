import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { DataSource } from 'typeorm';
import { z } from 'zod';

import type { RuntimeEnvironment } from '../../selection/contracts/selection.types';
import type { ClaimedAttempt, CompletedAttempt } from '../contracts/attempt.types';
import type { AwsAttemptClaim, ClaimAwsAttemptInput, DispatchableAttempt } from '../contracts/attempt-dispatch.types';
import {
  attemptJobSource,
  awsAttemptWindowSeconds,
  dispatchableAttempt,
  localAttemptWindowSeconds,
} from '../contracts/attempt-dispatch.types';
import type { CreateRunInput, CreateRunSnapshot } from '../contracts/inputs/create-run.input';
import type {
  CloseWorkerObservationWindowInput,
  RecordAttemptObservationInput,
} from '../contracts/inputs/run-measurement.input';
import type { CsvDelimiter, Operation } from '../contracts/operation.types';
import { operation } from '../contracts/operation.types';
import type { RunEventsParams, RunHistoryParams, RunParams, RunRequestParams } from '../contracts/params/run.params';
import { runEventsBatchSize } from '../contracts/params/run.params';
import { runMeasurements } from '../contracts/run-measurements.types';
import type { RunNode, RunNodeParams } from '../contracts/run-node.types';
import { runNode } from '../contracts/run-node.types';
import type { AcceptedRun, RunSnapshot } from '../contracts/run-snapshot.schema';
import { acceptedRun, executionSnapshot, runSnapshot, storedRunSnapshot } from '../contracts/run-snapshot.schema';
import { runPriority } from '../contracts/run-status.types';
import { listRunHistory } from './list-run-history';
import { RunMeasurementsRepository } from './run-measurements.repository';

const acceptedColumns = `
  id, status, workflow_version_id AS "workflowVersionId", input_upload_id AS "inputUploadId",
  priority, forecast_id AS "forecastId", accepted_at AS "acceptedAt"`;
const idRow = z.object({ id: z.uuid() }).array();
const nextExecution = z
  .object({
    id: z.uuid(),
    operation,
    priority: runPriority,
    profileId: z.uuid().nullable(),
    cancellationRequested: z.boolean(),
  })
  .array();
const leaseMilliseconds = 20_000;

@Injectable()
export class RunsRepository {
  constructor(
    private readonly database: DataSource,
    private readonly measurements: RunMeasurementsRepository,
  ) {}

  history(params: RunHistoryParams) {
    return listRunHistory(this.database, params);
  }

  findByRequest(params: RunRequestParams): Promise<AcceptedRun | null> {
    return this.lookupRequest(this.database.manager, params);
  }

  private async lookupRequest(manager: EntityManager, params: RunRequestParams): Promise<AcceptedRun | null> {
    const rows: unknown = await manager.query(
      `SELECT ${acceptedColumns} FROM app.runs WHERE owner_id = $1 AND workflow_version_id = $2 AND request_key = $3`,
      [params.ownerId, params.workflowVersionId, params.requestKey],
    );
    return acceptedRun.array().parse(rows)[0] ?? null;
  }

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.database.transaction(work);
  }

  async findByRequestForUpdate(manager: EntityManager, params: RunRequestParams): Promise<AcceptedRun | null> {
    await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      params.ownerId + ':' + params.workflowVersionId + ':' + params.requestKey,
    ]);
    return this.lookupRequest(manager, params);
  }

  async insertRun(
    manager: EntityManager,
    input: CreateRunInput,
    snapshot: CreateRunSnapshot,
    profileId: string,
    stateMachineArn: string | undefined,
    cancellationEnabled = false,
  ): Promise<{ run: AcceptedRun; first: { id: string; operation: Operation } }> {
    const rows: unknown = await manager.query(
      `INSERT INTO app.runs (id, owner_id, workflow_version_id, input_upload_id, request_key, priority,
                            workflow_snapshot, input_snapshot, selection_profile_id, forecast_id, aws_state_machine_arn,
                            cancellation_enabled)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING ${acceptedColumns}`,
      [
        randomUUID(),
        input.ownerId,
        input.workflowVersionId,
        input.inputUploadId,
        input.requestKey,
        input.priority,
        snapshot.workflow,
        snapshot.input,
        profileId,
        input.forecastId ?? null,
        stateMachineArn ?? null,
        cancellationEnabled,
      ],
    );
    const [run] = acceptedRun.array().parse(rows);
    if (!run) {
      throw new Error('Created run record is missing');
    }

    const steps = snapshot.steps.map((step, position) => ({
      id: randomUUID(),
      node_id: step.nodeId,
      position,
      operation: step.operation,
    }));
    const first = steps[0];
    if (!first) {
      throw new Error('Cannot create a run without blocks');
    }
    await manager.query(
      `INSERT INTO app.node_executions (id, run_id, node_id, position, operation)
       SELECT id, $1, node_id, position, operation
       FROM JSONB_TO_RECORDSET($2::jsonb) AS step(id uuid, node_id uuid, position integer, operation jsonb)`,
      [run.id, JSON.stringify(steps)],
    );
    return { run, first };
  }

  getSnapshot(params: RunParams): Promise<RunSnapshot | null> {
    return this.database.transaction('REPEATABLE READ', (manager) => this.readSnapshot(manager, params));
  }

  requestCancellation(params: RunParams): Promise<RunSnapshot | null> {
    return this.database.transaction(async (manager) => {
      // Delivery locks the outbox before the run. The request only needs the run lock.
      const rows: unknown = await manager.query(
        `SELECT status IN ('ACCEPTED','RUNNING') AND cancel_requested_at IS NULL AS available
         FROM app.runs WHERE id = $1 AND owner_id = $2 AND cancellation_enabled FOR UPDATE`,
        [params.id, params.ownerId],
      );
      const [run] = z.object({ available: z.boolean() }).array().parse(rows);
      if (!run) return null;
      if (!run.available) return this.readSnapshot(manager, params);

      await manager.query(
        'UPDATE app.runs SET cancel_requested_at = clock_timestamp(), revision = revision + 1 WHERE id = $1',
        [params.id],
      );
      return this.recordSnapshot(manager, params.id);
    });
  }

  async cancellationRequested(attemptId: string, environment: RuntimeEnvironment | 'LOCAL'): Promise<boolean | null> {
    const rows: unknown = await this.database.query(
      `SELECT run.cancel_requested_at IS NOT NULL AS requested
       FROM app.task_attempts AS attempt
       JOIN app.node_executions AS node ON node.id = attempt.execution_id
       JOIN app.runs AS run ON run.id = node.run_id
       WHERE attempt.id = $1 AND attempt.status = 'RUNNING' AND run.status = 'RUNNING' AND run.cancellation_enabled
         AND (($2::text = 'LOCAL' AND run.aws_state_machine_arn IS NULL)
           OR (run.aws_state_machine_arn IS NOT NULL AND attempt.runtime_environment = $2
               AND attempt.aws_claimed_at IS NOT NULL))`,
      [attemptId, environment],
    );
    return z.object({ requested: z.boolean() }).array().parse(rows)[0]?.requested ?? null;
  }

  async listSnapshotEvents(params: RunEventsParams): Promise<RunSnapshot[]> {
    const rows: unknown = await this.database.query(
      `SELECT event.snapshot FROM app.run_snapshot_events AS event
       JOIN app.runs AS run ON run.id = event.run_id
       WHERE run.id = $1 AND run.owner_id = $2 AND event.revision > $3
       ORDER BY event.revision LIMIT $4`,
      [params.id, params.ownerId, params.afterRevision, runEventsBatchSize],
    );
    return z
      .object({ snapshot: runSnapshot })
      .array()
      .parse(rows)
      .map((row) => row.snapshot);
  }

  private async readSnapshot(
    manager: EntityManager,
    params: { id: string; ownerId?: string },
  ): Promise<RunSnapshot | null> {
    const rows: unknown = await manager.query(
      `SELECT ${acceptedColumns}, revision, started_at AS "startedAt", finished_at AS "finishedAt",
              cancellation_enabled AS "cancellationEnabled", cancel_requested_at AS "cancelRequestedAt",
              error_code AS "errorCode", safe_error_message AS "safeErrorMessage",
              workflow_snapshot AS workflow, input_snapshot AS input,
              (SELECT measurement FROM app.run_measurements WHERE run_id = app.runs.id) AS measurements,
              (SELECT definition->'policy'->>'id' FROM app.selection_profiles WHERE id = selection_profile_id)
                AS "policyVersionId"
       FROM app.runs WHERE id = $1 AND ($2::uuid IS NULL OR owner_id = $2)`,
      [params.id, params.ownerId ?? null],
    );
    const [row] = storedRunSnapshot.extend({ measurements: runMeasurements.nullable() }).array().parse(rows);
    if (!row) {
      return null;
    }
    const { measurements, ...run } = row;

    const executions: unknown = await manager.query(
      `SELECT node.id AS "executionId", node.node_id AS "nodeId", node.status, node.status_reason AS "statusReason",
              attempt.id AS "attemptId", attempt.started_at AS "attemptStartedAt", attempt.output,
              CASE WHEN node.status_reason = 'DELIVERY_RETRY_SCHEDULED' THEN outbox.available_at END AS "retryAt"
       FROM app.node_executions AS node
       LEFT JOIN app.task_attempts AS attempt ON attempt.execution_id = node.id
       LEFT JOIN app.run_outbox AS outbox ON outbox.attempt_id = attempt.id
       WHERE node.run_id = $1 ORDER BY node.position`,
      [run.id],
    );
    return {
      observedAt: new Date().toISOString(),
      run,
      nodes: executionSnapshot.array().parse(executions),
      measurements,
    };
  }

  async recordSnapshot(manager: EntityManager, id: string): Promise<RunSnapshot> {
    const snapshot = await this.readSnapshot(manager, { id });
    if (!snapshot) {
      throw new Error('Cannot record a snapshot for a missing run');
    }
    await manager.query('INSERT INTO app.run_snapshot_events (run_id, revision, snapshot) VALUES ($1, $2, $3)', [
      id,
      snapshot.run.revision,
      snapshot,
    ]);
    return snapshot;
  }

  findNode(params: RunNodeParams): Promise<RunNode | null> {
    return this.database.transaction('REPEATABLE READ', (manager) => this.readNode(manager, params));
  }

  private async readNode(manager: EntityManager, params: RunNodeParams): Promise<RunNode | null> {
    const rows: unknown = await manager.query(
      `SELECT node.run_id AS "runId", node.id AS "executionId", node.node_id AS "nodeId",
              node.operation, node.status, node.status_reason AS "statusReason",
              COALESCE(
                (SELECT JSONB_AGG(decision ORDER BY attempt) FROM app.selection_decisions WHERE execution_id = node.id),
                '[]'::jsonb
              ) AS decisions,
              CASE WHEN current_attempt.id IS NOT NULL THEN JSONB_BUILD_OBJECT(
                'id', current_attempt.id,
                'selectionDecisionId', current_attempt.selection_decision_id,
                'status', current_attempt.status,
                'queuedAt', current_attempt.queued_at,
                'startedAt', current_attempt.started_at,
                'finishedAt', current_attempt.finished_at,
                'errorCode', CASE WHEN current_attempt.status = 'FAILED' THEN run.error_code END,
                'safeErrorMessage', CASE WHEN current_attempt.status = 'FAILED' THEN run.safe_error_message END,
                'input', CASE WHEN node.position = 0 THEN run.input_snapshot ELSE upstream_attempt.output END,
                'output', current_attempt.output
              ) END AS attempt
       FROM app.node_executions AS node
       JOIN app.runs AS run ON run.id = node.run_id
       LEFT JOIN app.task_attempts AS current_attempt ON current_attempt.execution_id = node.id
       LEFT JOIN app.node_executions AS upstream ON upstream.run_id = run.id AND upstream.position = node.position - 1
       LEFT JOIN app.task_attempts AS upstream_attempt ON upstream_attempt.execution_id = upstream.id
       WHERE node.run_id = $1 AND node.node_id = $2 AND run.owner_id = $3`,
      [params.runId, params.nodeId, params.ownerId],
    );
    const [node] = runNode.array().parse(rows);
    if (node?.attempt) {
      node.attempt.measurements = await this.measurements.readAttemptMeasurement(manager, node.attempt.id);
    }
    return node ?? null;
  }

  recordAttemptObservation(
    params: { attemptId: string; environment?: RuntimeEnvironment },
    fields: RecordAttemptObservationInput,
  ): Promise<boolean> {
    return this.database.transaction(async (manager) => {
      const runId = await this.measurements.lockRunForObservation(manager, params);
      if (!runId) {
        return false;
      }
      if (await this.measurements.fillAttemptObservation(manager, params.attemptId, fields)) {
        await this.measurements.refreshRunMeasurement(manager, runId);
        await this.advanceMeasurementRevision(manager, runId);
      }
      return true;
    });
  }

  closeWorkerObservationWindow(input: CloseWorkerObservationWindowInput): Promise<{
    id: string;
    idleCost: string;
    unallocatedIdleCost: string;
  }> {
    return this.database.transaction(async (manager) => {
      const { id, affectedRunIds, idleCost, unallocatedIdleCost } =
        await this.measurements.closeWorkerObservationWindow(manager, input);
      for (const runId of affectedRunIds) {
        if (await this.measurements.refreshRunMeasurement(manager, runId)) {
          await this.advanceMeasurementRevision(manager, runId);
        }
      }
      return { id, idleCost, unallocatedIdleCost };
    });
  }

  private async advanceMeasurementRevision(manager: EntityManager, runId: string): Promise<void> {
    const rows: unknown = await manager.query(
      `WITH changed AS (
         UPDATE app.runs SET revision = revision + 1 WHERE id = $1 AND finished_at IS NOT NULL RETURNING id
       )
       SELECT id FROM changed`,
      [runId],
    );
    if (idRow.parse(rows).length > 0) {
      await this.recordSnapshot(manager, runId);
    }
  }

  claimAttempt(): Promise<DispatchableAttempt | null> {
    return this.database.transaction(async (manager) => {
      const pending: unknown = await manager.query(
        `SELECT attempt_id AS id FROM app.run_outbox
         WHERE delivered_at IS NULL AND available_at <= NOW()
         ORDER BY available_at, attempt_id LIMIT 1 FOR UPDATE SKIP LOCKED`,
      );
      const [job] = idRow.parse(pending);
      if (!job) return null;

      // Re-read the run under lock after acquiring the lease row. A request may have
      // committed while this delivery was waiting, including on a recovered lease.
      const rows: unknown = await manager.query(
        `SELECT attempt.id, node.id AS "executionId", node.run_id AS "runId", run.owner_id AS "ownerId",
                attempt.input_upload_id AS "inputUploadId", attempt.input_delimiter AS "inputDelimiter",
                node.operation, node.position, (attempt.started_at IS NOT NULL) AS "wasClaimed",
                run.aws_state_machine_arn AS "stateMachineArn", attempt.runtime_environment AS "runtimeEnvironment",
                run.cancellation_enabled AS "cancellationEnabled", run.cancel_requested_at IS NOT NULL AS "cancelRequested",
                CASE WHEN attempt.input_kind = 'IMAGE' THEN
                  CASE WHEN node.position = 0 THEN run.input_snapshot ELSE upstream_attempt.output END
                END AS "imageInput",
                COALESCE(attempt.started_at, NOW()) +
                  (CASE WHEN run.aws_state_machine_arn IS NULL THEN $2::int ELSE $1::int END)
                  * INTERVAL '1 second' AS "deliveryDeadline"
         FROM app.task_attempts AS attempt
         JOIN app.node_executions AS node ON node.id = attempt.execution_id
         JOIN app.runs AS run ON run.id = node.run_id
         LEFT JOIN app.node_executions AS upstream
           ON attempt.input_kind = 'IMAGE' AND upstream.run_id = run.id AND upstream.position = node.position - 1
         LEFT JOIN app.task_attempts AS upstream_attempt ON upstream_attempt.execution_id = upstream.id
         WHERE attempt.id = $3 FOR UPDATE OF run`,
        [awsAttemptWindowSeconds, localAttemptWindowSeconds, job.id],
      );
      const [attempt] = dispatchableAttempt.array().parse(rows);
      if (!attempt) {
        return null;
      }
      if (attempt.cancelRequested && (!attempt.wasClaimed || attempt.stateMachineArn)) {
        if (await this.cancelUndispatchedAttempt(manager, attempt)) return null;
      }

      const leaseToken = randomUUID();
      await manager.query(
        `UPDATE app.run_outbox SET lease_token = $2, available_at = NOW() + $3 * INTERVAL '1 millisecond'
         WHERE attempt_id = $1`,
        [attempt.id, leaseToken, leaseMilliseconds],
      );
      if (attempt.wasClaimed && (attempt.stateMachineArn || attempt.cancelRequested)) {
        // An observation-only poll does not restart the attempt or change its revision.
        return { ...attempt, leaseToken };
      }
      await manager.query(
        `UPDATE app.task_attempts SET status = 'RUNNING', started_at = COALESCE(started_at, NOW()) WHERE id = $1`,
        [attempt.id],
      );
      await manager.query(`UPDATE app.node_executions SET status = 'RUNNING', status_reason = NULL WHERE id = $1`, [
        attempt.executionId,
      ]);
      await manager.query(
        `UPDATE app.runs SET status = 'RUNNING', started_at = COALESCE(started_at, NOW()), revision = revision + 1
         WHERE id = $1`,
        [attempt.runId],
      );
      await this.recordSnapshot(manager, attempt.runId);
      return { ...attempt, leaseToken };
    });
  }

  private async cancelUndispatchedAttempt(
    manager: EntityManager,
    attempt: z.infer<typeof dispatchableAttempt>,
  ): Promise<boolean> {
    // An AWS delivery may have started its state machine but not yet handed
    // the job to a runtime. Once claimed, only the executor can report its outcome.
    const rows: unknown = await manager.query(
      `WITH cancelled AS (
         UPDATE app.task_attempts SET status = 'CANCELLED', finished_at = clock_timestamp()
         WHERE id = $1 AND aws_claimed_at IS NULL AND (started_at IS NULL OR $2::boolean)
         RETURNING id
       ) SELECT id FROM cancelled`,
      [attempt.id, attempt.stateMachineArn !== null],
    );
    if (!idRow.parse(rows).length) return false;
    await manager.query(
      `UPDATE app.run_outbox SET lease_token = NULL, delivered_at = clock_timestamp() WHERE attempt_id = $1`,
      [attempt.id],
    );
    await manager.query(
      `UPDATE app.node_executions SET status = 'CANCELLED', status_reason = 'RUN_CANCELLED'
       WHERE id = $1 AND status = 'RUNNING'`,
      [attempt.executionId],
    );
    await this.markCancelled(manager, attempt.runId);
    await this.refreshMeasurementsAndRecordSnapshot(manager, attempt.runId);
    return true;
  }

  claimAwsAttempt(input: ClaimAwsAttemptInput): Promise<AwsAttemptClaim> {
    return this.database.transaction(async (manager) => {
      if (input.environment === 'WORKER') {
        const pools: unknown = await manager.query(
          `SELECT run.aws_state_machine_arn AS arn FROM app.task_attempts AS attempt
           JOIN app.node_executions AS node ON node.id = attempt.execution_id
           JOIN app.runs AS run ON run.id = node.run_id
           WHERE attempt.id = $1 AND run.aws_state_machine_arn IS NOT NULL`,
          [input.id],
        );
        const [pool] = z.object({ arn: z.string() }).array().parse(pools);
        if (!pool) {
          return null;
        }
        await this.measurements.lockWorkerPool(manager, pool.arn);
      }
      return this.claimAwsAttemptInTransaction(manager, input);
    });
  }

  private async claimAwsAttemptInTransaction(
    manager: EntityManager,
    input: ClaimAwsAttemptInput,
  ): Promise<AwsAttemptClaim> {
    const rows: unknown = await manager.query(
      `WITH available AS (
         SELECT run.owner_id, run.cancellation_enabled, node.operation
         FROM app.runs AS run
         JOIN app.node_executions AS node ON node.run_id = run.id
         JOIN app.task_attempts AS job ON job.execution_id = node.id
         WHERE job.id = $1 AND run.aws_state_machine_arn IS NOT NULL AND run.status = 'RUNNING'
           AND run.cancel_requested_at IS NULL
         FOR UPDATE OF run
       ), claimed AS (
         UPDATE app.task_attempts AS attempt SET aws_claimed_at = clock_timestamp()
         FROM available
         WHERE attempt.id = $1 AND attempt.runtime_environment = $2
           AND attempt.status = 'RUNNING' AND attempt.aws_claimed_at IS NULL
           AND attempt.started_at + $3 * INTERVAL '1 second' > clock_timestamp()
         RETURNING attempt.id, available.owner_id AS "ownerId", attempt.input_upload_id AS "inputUploadId",
                   attempt.input_delimiter AS "inputDelimiter", available.operation,
                   available.cancellation_enabled AS "cancellationEnabled"
       )
       SELECT * FROM claimed`,
      [input.id, input.environment, awsAttemptWindowSeconds],
    );
    const [claimed] = attemptJobSource.array().parse(rows);
    if (!claimed) {
      // Only a never-claimed job can safely close a waiting task on behalf of the executor.
      // A duplicate must leave the original task token alone, even during cancellation.
      const cancelled: unknown = await manager.query(
        `SELECT attempt.id FROM app.task_attempts AS attempt
         JOIN app.node_executions AS node ON node.id = attempt.execution_id
         JOIN app.runs AS run ON run.id = node.run_id
         WHERE attempt.id = $1 AND attempt.runtime_environment = $2 AND run.aws_state_machine_arn IS NOT NULL
           AND run.cancel_requested_at IS NOT NULL AND attempt.aws_claimed_at IS NULL
           AND attempt.status IN ('RUNNING', 'CANCELLED')`,
        [input.id, input.environment],
      );
      return idRow.parse(cancelled).length ? 'CANCELLED' : null;
    }
    const { cancellationEnabled, ...job } = claimed;
    return cancellationEnabled ? claimed : job;
  }

  async deferAttempt(attempt: ClaimedAttempt): Promise<void> {
    await this.database.transaction(async (manager) => {
      if (!(await this.lockClaim(manager, attempt))) {
        return;
      }
      await manager.query(
        `UPDATE app.run_outbox SET lease_token = NULL, available_at = NOW() + INTERVAL '2 seconds' WHERE attempt_id = $1`,
        [attempt.id],
      );
      const rows: unknown = await manager.query(
        `WITH resumed AS (
           UPDATE app.node_executions SET status_reason = NULL
           WHERE id = $1 AND status_reason = 'DELIVERY_RETRY_SCHEDULED' RETURNING run_id
         ), changed AS (
           UPDATE app.runs SET revision = revision + 1 WHERE id IN (SELECT run_id FROM resumed) RETURNING id
         )
         SELECT id FROM changed`,
        [attempt.executionId],
      );
      const [run] = idRow.parse(rows);
      if (run) {
        await this.recordSnapshot(manager, run.id);
      }
    });
  }

  async finishClaimedAttempt(
    manager: EntityManager,
    attempt: DispatchableAttempt,
    result: CompletedAttempt,
  ): Promise<boolean> {
    if (!(await this.lockClaim(manager, attempt))) {
      return false;
    }

    const rows: unknown = await manager.query(
      'SELECT cancel_requested_at IS NOT NULL AS requested FROM app.runs WHERE id = $1 FOR UPDATE',
      [attempt.runId],
    );
    if (result.outcome === 'CANCELLED' && !z.object({ requested: z.boolean() }).array().parse(rows)[0]?.requested) {
      throw new Error('Attempt reported cancellation without a run cancellation request');
    }
    const succeeded = result.outcome === 'SUCCEEDED';
    await manager.query(
      `UPDATE app.task_attempts SET status = $2, finished_at = clock_timestamp(), output = $3 WHERE id = $1`,
      [attempt.id, result.outcome, succeeded ? result.output : null],
    );
    if (attempt.stateMachineArn) {
      await this.measurements.ensureAttemptMeasurement(manager, attempt.id);
    }
    await manager.query(`UPDATE app.node_executions SET status = $2, status_reason = $3 WHERE id = $1`, [
      attempt.executionId,
      result.outcome,
      succeeded ? null : result.outcome === 'CANCELLED' ? 'RUN_CANCELLED' : result.code,
    ]);
    await manager.query(`UPDATE app.run_outbox SET delivered_at = NOW(), lease_token = NULL WHERE attempt_id = $1`, [
      attempt.id,
    ]);

    return true;
  }

  async findNextExecution(
    manager: EntityManager,
    attempt: ClaimedAttempt,
  ): Promise<z.infer<typeof nextExecution>[number] | undefined> {
    const rows: unknown = await manager.query(
      `SELECT node.id, node.operation, run.priority, run.selection_profile_id AS "profileId",
              run.cancel_requested_at IS NOT NULL AS "cancellationRequested"
       FROM app.node_executions AS node JOIN app.runs AS run ON run.id = node.run_id
       WHERE node.run_id = $1 AND node.position = $2`,
      [attempt.runId, attempt.position + 1],
    );
    const [next] = nextExecution.parse(rows);
    return next;
  }

  async incrementRevision(manager: EntityManager, runId: string): Promise<void> {
    await manager.query('UPDATE app.runs SET revision = revision + 1 WHERE id = $1', [runId]);
  }

  async markSucceeded(manager: EntityManager, runId: string): Promise<void> {
    await manager.query(
      "UPDATE app.runs SET status = 'SUCCEEDED', finished_at = clock_timestamp(), revision = revision + 1 WHERE id = $1",
      [runId],
    );
  }

  async markCancelled(manager: EntityManager, runId: string): Promise<void> {
    await manager.query(
      `UPDATE app.node_executions SET status = 'SKIPPED', status_reason = 'RUN_CANCELLED'
       WHERE run_id = $1 AND status = 'PENDING'`,
      [runId],
    );
    await manager.query(
      `UPDATE app.runs SET status = 'CANCELLED', finished_at = clock_timestamp(), revision = revision + 1
       WHERE id = $1`,
      [runId],
    );
  }

  async refreshMeasurementsAndRecordSnapshot(manager: EntityManager, runId: string): Promise<void> {
    await this.measurements.refreshRunMeasurement(manager, runId);
    await this.recordSnapshot(manager, runId);
  }

  retryAttempt(attempt: ClaimedAttempt): Promise<void> {
    return this.database.transaction(async (manager) => {
      if (!(await this.lockClaim(manager, attempt))) {
        return;
      }
      await manager.query(
        `UPDATE app.run_outbox SET lease_token = NULL, available_at = NOW() + INTERVAL '2 seconds' WHERE attempt_id = $1`,
        [attempt.id],
      );
      await manager.query(`UPDATE app.node_executions SET status_reason = 'DELIVERY_RETRY_SCHEDULED' WHERE id = $1`, [
        attempt.executionId,
      ]);
      await manager.query('UPDATE app.runs SET revision = revision + 1 WHERE id = $1', [attempt.runId]);
      await this.recordSnapshot(manager, attempt.runId);
    });
  }

  async failRun(
    manager: EntityManager,
    params: { runId: string; position: number },
    error: { code: string; message: string },
  ): Promise<void> {
    await manager.query(
      `UPDATE app.node_executions SET status = 'SKIPPED', status_reason = 'PREVIOUS_BLOCK_FAILED'
       WHERE run_id = $1 AND position > $2`,
      [params.runId, params.position],
    );
    await manager.query(
      `UPDATE app.runs SET status = 'FAILED', finished_at = clock_timestamp(), error_code = $2, safe_error_message = $3,
                           revision = revision + 1 WHERE id = $1`,
      [params.runId, error.code, error.message],
    );
  }

  async failBlock(
    manager: EntityManager,
    params: { runId: string; executionId: string; position: number },
    error: { code: string; message: string },
  ): Promise<void> {
    await manager.query("UPDATE app.node_executions SET status = 'FAILED', status_reason = $2 WHERE id = $1", [
      params.executionId,
      error.code,
    ]);
    await this.failRun(manager, params, error);
  }

  async enqueueAttempt(
    manager: EntityManager,
    params: {
      executionId: string;
      inputUploadId: string;
      inputKind: 'CSV' | 'IMAGE';
      delimiter: CsvDelimiter | null;
      decisionId: string | null;
      runtimeEnvironment: RuntimeEnvironment | null;
    },
  ): Promise<void> {
    const attemptId = randomUUID();
    await manager.query(
      `INSERT INTO app.task_attempts
         (id, execution_id, input_upload_id, input_delimiter, selection_decision_id, runtime_environment,input_kind)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [
        attemptId,
        params.executionId,
        params.inputUploadId,
        params.delimiter,
        params.decisionId,
        params.runtimeEnvironment,
        params.inputKind,
      ],
    );
    await manager.query('INSERT INTO app.run_outbox (attempt_id) VALUES ($1)', [attemptId]);
  }

  private async lockClaim(manager: EntityManager, attempt: ClaimedAttempt): Promise<boolean> {
    const rows: unknown = await manager.query(
      `SELECT attempt_id AS id FROM app.run_outbox
       WHERE attempt_id = $1 AND lease_token = $2 AND delivered_at IS NULL FOR UPDATE`,
      [attempt.id, attempt.leaseToken],
    );
    return idRow.parse(rows).length > 0;
  }
}

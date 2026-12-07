import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { DataSource } from 'typeorm';
import { z } from 'zod';

import type { RuntimeEnvironment } from '../../selection/contracts/selection.types';
import { SelectionService } from '../../selection/services/selection.service';
import type { AttemptJobSource, ClaimAwsAttemptInput, DispatchableAttempt } from '../contracts/attempt-dispatch.types';
import { attemptJobSource, awsAttemptWindowSeconds, dispatchableAttempt } from '../contracts/attempt-dispatch.types';
import type {
  AcceptedRun,
  ClaimedAttempt,
  CompletedAttempt,
  CreateRunInput,
  CreateRunSnapshot,
  CsvDelimiter,
  Operation,
  RunEventsParams,
  RunParams,
  RunRequestParams,
  RunSnapshot,
  UploadSnapshot,
} from '../contracts/run.types';
import {
  acceptedRun,
  executionSnapshot,
  operation,
  runEventsBatchSize,
  runPriority,
  runSnapshot,
  storedRunSnapshot,
} from '../contracts/run.types';
import type {
  CloseWorkerObservationWindowInput,
  RecordAttemptObservationInput,
} from '../contracts/run-measurements.types';
import { runMeasurements } from '../contracts/run-measurements.types';
import type { RunNode, RunNodeParams } from '../contracts/run-node.types';
import { runNode } from '../contracts/run-node.types';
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
  })
  .array();
const leaseMilliseconds = 20_000;

@Injectable()
export class RunsRepository {
  constructor(
    private readonly database: DataSource,
    private readonly selection: SelectionService,
    private readonly measurements: RunMeasurementsRepository,
  ) {}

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

  create(
    input: CreateRunInput,
    snapshot: CreateRunSnapshot,
    options?: { stateMachineArn?: string },
  ): Promise<{ run: AcceptedRun; created: boolean }> {
    return this.database.transaction(async (manager) => {
      await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        input.ownerId + ':' + input.workflowVersionId + ':' + input.requestKey,
      ]);
      const existing = await this.lookupRequest(manager, input);
      if (existing) {
        return { run: existing, created: false };
      }

      const profile = await this.selection.resolveLaunchProfile(manager, input);
      const rows: unknown = await manager.query(
        `INSERT INTO app.runs (id, owner_id, workflow_version_id, input_upload_id, request_key, priority,
                              workflow_snapshot, input_snapshot, selection_profile_id, forecast_id, aws_state_machine_arn)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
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
          profile.id,
          input.forecastId ?? null,
          options?.stateMachineArn ?? null,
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
      const failure = await this.prepareBlock(manager, {
        runId: run.id,
        executionId: first.id,
        position: 0,
        operation: first.operation,
        priority: input.priority,
        profileId: profile.id,
        upload: snapshot.input,
        delimiter: ',',
      });
      if (failure) {
        await this.measurements.refreshRunMeasurement(manager, run.id);
      }
      await this.recordSnapshot(manager, run.id);
      return { run: failure ? { ...run, status: 'FAILED' } : run, created: true };
    });
  }

  getSnapshot(params: RunParams): Promise<RunSnapshot | null> {
    return this.database.transaction('REPEATABLE READ', (manager) => this.readSnapshot(manager, params));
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

  private async recordSnapshot(manager: EntityManager, id: string): Promise<void> {
    const snapshot = await this.readSnapshot(manager, { id });
    if (!snapshot) {
      throw new Error('Cannot record a snapshot for a missing run');
    }
    await manager.query('INSERT INTO app.run_snapshot_events (run_id, revision, snapshot) VALUES ($1, $2, $3)', [
      id,
      snapshot.run.revision,
      snapshot,
    ]);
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
      const rows: unknown = await manager.query(
        `SELECT attempt.id, node.id AS "executionId", node.run_id AS "runId", run.owner_id AS "ownerId",
                attempt.input_upload_id AS "inputUploadId", attempt.input_delimiter AS "inputDelimiter",
                node.operation, node.position, (attempt.started_at IS NOT NULL) AS "wasClaimed",
                run.aws_state_machine_arn AS "stateMachineArn", attempt.runtime_environment AS "runtimeEnvironment",
                COALESCE(attempt.started_at, NOW()) + $1 * INTERVAL '1 second' AS "awsDeadline"
         FROM app.run_outbox AS outbox
         JOIN app.task_attempts AS attempt ON attempt.id = outbox.attempt_id
         JOIN app.node_executions AS node ON node.id = attempt.execution_id
         JOIN app.runs AS run ON run.id = node.run_id
         WHERE outbox.delivered_at IS NULL AND outbox.available_at <= NOW()
         ORDER BY outbox.available_at, outbox.attempt_id
         LIMIT 1 FOR UPDATE OF outbox SKIP LOCKED`,
        [awsAttemptWindowSeconds],
      );
      const [attempt] = dispatchableAttempt.array().parse(rows);
      if (!attempt) {
        return null;
      }

      const leaseToken = randomUUID();
      await manager.query(
        `UPDATE app.run_outbox SET lease_token = $2, available_at = NOW() + $3 * INTERVAL '1 millisecond'
         WHERE attempt_id = $1`,
        [attempt.id, leaseToken, leaseMilliseconds],
      );
      if (attempt.stateMachineArn && attempt.wasClaimed) {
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

  claimAwsAttempt(input: ClaimAwsAttemptInput): Promise<AttemptJobSource | null> {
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
  ): Promise<AttemptJobSource | null> {
    const rows: unknown = await manager.query(
      `WITH claimed AS (
         UPDATE app.task_attempts AS attempt SET aws_claimed_at = clock_timestamp()
         FROM app.node_executions AS node, app.runs AS run
         WHERE attempt.id = $1 AND attempt.runtime_environment = $2
           AND node.id = attempt.execution_id AND run.id = node.run_id AND run.aws_state_machine_arn IS NOT NULL
           AND attempt.status = 'RUNNING' AND attempt.aws_claimed_at IS NULL
           AND attempt.started_at + $3 * INTERVAL '1 second' > clock_timestamp()
         RETURNING attempt.id, run.owner_id AS "ownerId", attempt.input_upload_id AS "inputUploadId",
                   attempt.input_delimiter AS "inputDelimiter", node.operation
       )
       SELECT * FROM claimed`,
      [input.id, input.environment, awsAttemptWindowSeconds],
    );
    return attemptJobSource.array().parse(rows)[0] ?? null;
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

  completeAttempt(
    attempt: DispatchableAttempt,
    result: CompletedAttempt,
    outputDelimiter: CsvDelimiter,
  ): Promise<void> {
    return this.database.transaction(async (manager) => {
      if (!(await this.lockClaim(manager, attempt))) {
        return;
      }

      await manager.query('SELECT id FROM app.runs WHERE id = $1 FOR UPDATE', [attempt.runId]);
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
        succeeded ? null : result.code,
      ]);
      await manager.query(`UPDATE app.run_outbox SET delivered_at = NOW(), lease_token = NULL WHERE attempt_id = $1`, [
        attempt.id,
      ]);

      if (!succeeded) {
        await this.failRun(manager, attempt, result);
        await this.measurements.refreshRunMeasurement(manager, attempt.runId);
        await this.recordSnapshot(manager, attempt.runId);
        return;
      }

      const rows: unknown = await manager.query(
        `SELECT node.id, node.operation, run.priority, run.selection_profile_id AS "profileId"
         FROM app.node_executions AS node JOIN app.runs AS run ON run.id = node.run_id
         WHERE node.run_id = $1 AND node.position = $2`,
        [attempt.runId, attempt.position + 1],
      );
      const [next] = nextExecution.parse(rows);
      if (next) {
        const failure = await this.prepareBlock(manager, {
          runId: attempt.runId,
          executionId: next.id,
          position: attempt.position + 1,
          operation: next.operation,
          priority: next.priority,
          profileId: next.profileId,
          upload: result.output,
          delimiter: outputDelimiter,
        });
        if (!failure) {
          await manager.query('UPDATE app.runs SET revision = revision + 1 WHERE id = $1', [attempt.runId]);
        }
      } else {
        await manager.query(
          `UPDATE app.runs SET status = 'SUCCEEDED', finished_at = clock_timestamp(), revision = revision + 1 WHERE id = $1`,
          [attempt.runId],
        );
      }
      await this.measurements.refreshRunMeasurement(manager, attempt.runId);
      await this.recordSnapshot(manager, attempt.runId);
    });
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

  private async failRun(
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

  private async prepareBlock(
    manager: EntityManager,
    params: {
      runId: string;
      executionId: string;
      position: number;
      upload: UploadSnapshot;
      delimiter: CsvDelimiter;
      operation: Operation;
      priority: z.infer<typeof runPriority>;
      profileId: string | null;
    },
  ): Promise<boolean> {
    let decisionId: string | null = null;
    let runtimeEnvironment: string | null = null;
    if (params.profileId) {
      const decision = await this.selection.selectRuntime(manager, {
        executionId: params.executionId,
        attempt: 1,
        input: params.upload,
        operation: params.operation,
        priority: params.priority,
        profileId: params.profileId,
      });
      if (decision.failureCode) {
        await manager.query("UPDATE app.node_executions SET status = 'FAILED', status_reason = $2 WHERE id = $1", [
          params.executionId,
          decision.failureCode,
        ]);
        await this.failRun(manager, params, { code: decision.failureCode, message: decision.explanation });
        return true;
      }
      decisionId = decision.id;
      const candidate = decision.candidates.find((item) => item.id === decision.selectedCandidateId);
      if (!candidate?.eligible) {
        throw new Error('Stored selection has no eligible runtime');
      }
      runtimeEnvironment = candidate.runtimeConfiguration.environment;
    }

    const attemptId = randomUUID();
    await manager.query(
      `INSERT INTO app.task_attempts
         (id, execution_id, input_upload_id, input_delimiter, selection_decision_id, runtime_environment)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [attemptId, params.executionId, params.upload.id, params.delimiter, decisionId, runtimeEnvironment],
    );
    await manager.query('INSERT INTO app.run_outbox (attempt_id) VALUES ($1)', [attemptId]);
    return false;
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

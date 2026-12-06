import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { DataSource } from 'typeorm';
import { z } from 'zod';

import type {
  AcceptedRun,
  ClaimedAttempt,
  CompletedAttempt,
  CreateRunInput,
  CreateRunSnapshot,
  CsvDelimiter,
  RunParams,
  RunRequestParams,
  RunSnapshot,
} from '../contracts/run.types';
import { acceptedRun, claimedAttempt, executionSnapshot, storedRunSnapshot } from '../contracts/run.types';

const acceptedColumns = `
  id, status, workflow_version_id AS "workflowVersionId", input_upload_id AS "inputUploadId",
  priority, accepted_at AS "acceptedAt"`;
const idRow = z.object({ id: z.uuid() }).array();
const leaseMilliseconds = 20_000;

@Injectable()
export class RunsRepository {
  constructor(private readonly database: DataSource) {}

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

  create(input: CreateRunInput, snapshot: CreateRunSnapshot): Promise<{ run: AcceptedRun; created: boolean }> {
    return this.database.transaction(async (manager) => {
      const rows: unknown = await manager.query(
        `INSERT INTO app.runs (id, owner_id, workflow_version_id, input_upload_id, request_key, priority,
                              workflow_snapshot, input_snapshot)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (owner_id, workflow_version_id, request_key) DO NOTHING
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
        ],
      );
      const [run] = acceptedRun.array().parse(rows);
      if (!run) {
        const existing = await this.lookupRequest(manager, input);
        if (!existing) {
          throw new Error('Concurrent run record is missing');
        }
        return { run: existing, created: false };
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
      await this.prepareAttempt(manager, first.id, run.inputUploadId, ',');
      return { run, created: true };
    });
  }

  getSnapshot(params: RunParams): Promise<RunSnapshot | null> {
    return this.database.transaction('REPEATABLE READ', async (manager) => {
      const rows: unknown = await manager.query(
        `SELECT ${acceptedColumns}, revision, started_at AS "startedAt", finished_at AS "finishedAt",
                error_code AS "errorCode", safe_error_message AS "safeErrorMessage",
                workflow_snapshot AS workflow, input_snapshot AS input
         FROM app.runs WHERE id = $1 AND owner_id = $2`,
        [params.id, params.ownerId],
      );
      const [run] = storedRunSnapshot.array().parse(rows);
      if (!run) {
        return null;
      }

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
      return { run, nodes: executionSnapshot.array().parse(executions) };
    });
  }

  claimAttempt(): Promise<ClaimedAttempt | null> {
    return this.database.transaction(async (manager) => {
      const rows: unknown = await manager.query(
        `SELECT attempt.id, node.id AS "executionId", node.run_id AS "runId", run.owner_id AS "ownerId",
                attempt.input_upload_id AS "inputUploadId", attempt.input_delimiter AS "inputDelimiter",
                node.operation, node.position, (attempt.started_at IS NOT NULL) AS "wasClaimed"
         FROM app.run_outbox AS outbox
         JOIN app.task_attempts AS attempt ON attempt.id = outbox.attempt_id
         JOIN app.node_executions AS node ON node.id = attempt.execution_id
         JOIN app.runs AS run ON run.id = node.run_id
         WHERE outbox.delivered_at IS NULL AND outbox.available_at <= NOW()
         ORDER BY outbox.available_at, outbox.attempt_id
         LIMIT 1 FOR UPDATE OF outbox SKIP LOCKED`,
      );
      const [attempt] = claimedAttempt.array().parse(rows);
      if (!attempt) {
        return null;
      }

      const leaseToken = randomUUID();
      await manager.query(
        `UPDATE app.run_outbox SET lease_token = $2, available_at = NOW() + $3 * INTERVAL '1 millisecond'
         WHERE attempt_id = $1`,
        [attempt.id, leaseToken, leaseMilliseconds],
      );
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
      return { ...attempt, leaseToken };
    });
  }

  completeAttempt(attempt: ClaimedAttempt, result: CompletedAttempt, outputDelimiter: CsvDelimiter): Promise<void> {
    return this.database.transaction(async (manager) => {
      if (!(await this.lockClaim(manager, attempt))) {
        return;
      }

      const succeeded = result.outcome === 'SUCCEEDED';
      await manager.query(`UPDATE app.task_attempts SET status = $2, finished_at = NOW(), output = $3 WHERE id = $1`, [
        attempt.id,
        result.outcome,
        succeeded ? result.output : null,
      ]);
      await manager.query(`UPDATE app.node_executions SET status = $2, status_reason = $3 WHERE id = $1`, [
        attempt.executionId,
        result.outcome,
        succeeded ? null : result.code,
      ]);
      await manager.query(`UPDATE app.run_outbox SET delivered_at = NOW(), lease_token = NULL WHERE attempt_id = $1`, [
        attempt.id,
      ]);

      if (!succeeded) {
        await manager.query(
          `UPDATE app.node_executions SET status = 'SKIPPED', status_reason = 'PREVIOUS_BLOCK_FAILED'
           WHERE run_id = $1 AND position > $2`,
          [attempt.runId, attempt.position],
        );
        await manager.query(
          `UPDATE app.runs SET status = 'FAILED', finished_at = NOW(), error_code = $2, safe_error_message = $3,
                               revision = revision + 1 WHERE id = $1`,
          [attempt.runId, result.code, result.message],
        );
        return;
      }

      const rows: unknown = await manager.query(
        `SELECT id FROM app.node_executions WHERE run_id = $1 AND position = $2`,
        [attempt.runId, attempt.position + 1],
      );
      const [next] = idRow.parse(rows);
      if (next) {
        await this.prepareAttempt(manager, next.id, result.output.id, outputDelimiter);
        await manager.query('UPDATE app.runs SET revision = revision + 1 WHERE id = $1', [attempt.runId]);
      } else {
        await manager.query(
          `UPDATE app.runs SET status = 'SUCCEEDED', finished_at = NOW(), revision = revision + 1 WHERE id = $1`,
          [attempt.runId],
        );
      }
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
    });
  }

  private async prepareAttempt(
    manager: EntityManager,
    executionId: string,
    uploadId: string,
    delimiter: CsvDelimiter,
  ): Promise<void> {
    const attemptId = randomUUID();
    await manager.query(
      `INSERT INTO app.task_attempts (id, execution_id, input_upload_id, input_delimiter) VALUES ($1, $2, $3, $4)`,
      [attemptId, executionId, uploadId, delimiter],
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

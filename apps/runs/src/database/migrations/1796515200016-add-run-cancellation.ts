import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddRunCancellation1796515200016 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE app.runs
        ADD COLUMN cancellation_enabled boolean NOT NULL DEFAULT false,
        ADD COLUMN cancel_requested_at timestamptz,
        DROP CONSTRAINT runs_status_check,
        ADD CONSTRAINT runs_status_check CHECK (status IN ('ACCEPTED','RUNNING','SUCCEEDED','FAILED','CANCELLED')),
        ADD CONSTRAINT runs_cancel_request_enabled CHECK (cancel_requested_at IS NULL OR cancellation_enabled),
        ADD CONSTRAINT runs_cancelled_after_request CHECK (
          status <> 'CANCELLED' OR (cancel_requested_at IS NOT NULL AND finished_at IS NOT NULL)
        );
      ALTER TABLE app.node_executions
        DROP CONSTRAINT node_executions_status_check,
        ADD CONSTRAINT node_executions_status_check
          CHECK (status IN ('PENDING','RUNNING','SUCCEEDED','FAILED','SKIPPED','CANCELLED'));
      ALTER TABLE app.task_attempts
        DROP CONSTRAINT task_attempts_status_check,
        ADD CONSTRAINT task_attempts_status_check CHECK (status IN ('QUEUED','RUNNING','SUCCEEDED','FAILED','CANCELLED'));
    `);
  }

  down(): never {
    throw new Error('Cancellation requests and their snapshot history must be preserved. Use a forward migration.');
  }
}

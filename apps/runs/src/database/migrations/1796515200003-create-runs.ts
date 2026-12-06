import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateRuns1796515200003 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE SCHEMA IF NOT EXISTS app;

      CREATE TABLE app.runs (
        id uuid PRIMARY KEY,
        owner_id uuid NOT NULL,
        workflow_version_id uuid NOT NULL,
        input_upload_id uuid NOT NULL,
        request_key uuid NOT NULL,
        priority text NOT NULL CHECK (priority IN ('BALANCED', 'FASTEST', 'CHEAPEST')),
        workflow_snapshot jsonb NOT NULL,
        input_snapshot jsonb NOT NULL,
        status text NOT NULL DEFAULT 'ACCEPTED' CHECK (status IN ('ACCEPTED', 'RUNNING', 'SUCCEEDED', 'FAILED')),
        revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
        accepted_at timestamptz NOT NULL DEFAULT NOW(),
        started_at timestamptz,
        finished_at timestamptz,
        error_code text,
        safe_error_message text,
        CONSTRAINT runs_request_key_unique UNIQUE (owner_id, workflow_version_id, request_key)
      );

      CREATE TABLE app.node_executions (
        id uuid PRIMARY KEY,
        run_id uuid NOT NULL REFERENCES app.runs (id),
        node_id uuid NOT NULL,
        position integer NOT NULL CHECK (position >= 0),
        operation jsonb NOT NULL,
        status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','RUNNING','SUCCEEDED','FAILED','SKIPPED')),
        status_reason text,
        CONSTRAINT node_executions_order_unique UNIQUE (run_id, position),
        CONSTRAINT node_executions_node_unique UNIQUE (run_id, node_id)
      );

      CREATE TABLE app.task_attempts (
        id uuid PRIMARY KEY,
        execution_id uuid NOT NULL UNIQUE REFERENCES app.node_executions (id),
        input_upload_id uuid NOT NULL,
        input_delimiter text NOT NULL CHECK (input_delimiter IN (',', ';')),
        status text NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED','RUNNING','SUCCEEDED','FAILED')),
        queued_at timestamptz NOT NULL DEFAULT NOW(),
        started_at timestamptz,
        finished_at timestamptz,
        output jsonb,
        CONSTRAINT task_attempts_output_matches_status CHECK ((status = 'SUCCEEDED') = (output IS NOT NULL))
      );

      CREATE TABLE app.run_outbox (
        attempt_id uuid PRIMARY KEY REFERENCES app.task_attempts (id),
        available_at timestamptz NOT NULL DEFAULT NOW(),
        lease_token uuid,
        delivered_at timestamptz,
        CONSTRAINT run_outbox_delivery_releases_lease CHECK (delivered_at IS NULL OR lease_token IS NULL)
      );

      CREATE INDEX run_outbox_pending_idx ON app.run_outbox (available_at, attempt_id) WHERE delivered_at IS NULL;
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE app.run_outbox, app.task_attempts, app.node_executions, app.runs');
  }
}

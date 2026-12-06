import type { MigrationInterface, QueryRunner } from 'typeorm';

const operations = ['validate', 'filter', 'transform', 'export'].map((code) => ({ code, version: 1 }));
const defaults = { version: 1, region: 'synthetic-region', operations, maxInputBytes: 10 * 1024 * 1024 };

const initialProfile = {
  policy: {
    id: '16707cf1-7f6a-4f20-8d46-000000000001',
    version: 1,
    balancedTimeWeight: 0.5,
    minimumSamples: 5,
    referenceBytes: 1024 * 1024,
    referenceMs: 650,
    workflowOverheadMs: 150,
    operationFactors: { validate: 1, filter: 1.2, transform: 1.1, export: 1 },
    fallbackOrder: ['WORKER', 'LAMBDA', 'FARGATE'],
  },
  costModel: {
    id: '16707cf1-7f6a-4f20-8d46-000000000002',
    version: 1,
    currency: 'USD',
    rateDate: '2026-11-24',
    accountingScope:
      'Synthetic rates for compute, dispatch and run overhead. Worker idle, storage, transfer, logging and hosting are outside this model.',
    runOverheadNano: 100_000,
  },
  runtimes: [
    {
      ...defaults,
      id: '16707cf1-7f6a-4f20-8d46-000000000003',
      environment: 'WORKER',
      executionModel: 'persistent-process',
      cpuUnits: 1024,
      memoryMib: 512,
      timeoutMs: 60_000,
      overheadMs: 100,
      processingFactor: 1,
      cpuSecondNano: 100_000,
      memoryGibSecondNano: 10_000,
      requestNano: 0,
    },
    {
      ...defaults,
      id: '16707cf1-7f6a-4f20-8d46-000000000004',
      environment: 'LAMBDA',
      executionModel: 'invocation',
      cpuUnits: null,
      memoryMib: 512,
      timeoutMs: 60_000,
      overheadMs: 400,
      processingFactor: 0.8,
      cpuSecondNano: 0,
      memoryGibSecondNano: 20_000,
      requestNano: 200,
    },
    {
      ...defaults,
      id: '16707cf1-7f6a-4f20-8d46-000000000005',
      environment: 'FARGATE',
      executionModel: 'run-task',
      cpuUnits: 1024,
      memoryMib: 2048,
      timeoutMs: 60_000,
      overheadMs: 2800,
      processingFactor: 1.5,
      cpuSecondNano: 100_000,
      memoryGibSecondNano: 10_000,
      requestNano: 0,
    },
  ],
  observations: [],
};

export class AddRuntimeSelection1796515200004 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE app.selection_profiles (
        id uuid PRIMARY KEY,
        definition jsonb NOT NULL,
        is_active boolean NOT NULL DEFAULT false
      );
      CREATE UNIQUE INDEX selection_profiles_one_active ON app.selection_profiles (is_active) WHERE is_active;

      CREATE FUNCTION app.guard_selection_profile() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.id IS DISTINCT FROM OLD.id OR NEW.definition IS DISTINCT FROM OLD.definition THEN
          RAISE EXCEPTION 'Selection profiles are immutable';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER selection_profiles_immutable BEFORE UPDATE ON app.selection_profiles
        FOR EACH ROW EXECUTE FUNCTION app.guard_selection_profile();

      CREATE TABLE app.workflow_forecasts (
        id uuid PRIMARY KEY,
        owner_id uuid NOT NULL,
        workflow_version_id uuid NOT NULL,
        input_upload_id uuid NOT NULL,
        profile_id uuid NOT NULL REFERENCES app.selection_profiles (id),
        expires_at timestamptz NOT NULL,
        forecast jsonb NOT NULL
      );

      ALTER TABLE app.runs
        ADD COLUMN selection_profile_id uuid REFERENCES app.selection_profiles (id),
        ADD COLUMN forecast_id uuid REFERENCES app.workflow_forecasts (id);

      CREATE TABLE app.selection_decisions (
        id uuid PRIMARY KEY,
        execution_id uuid NOT NULL REFERENCES app.node_executions (id),
        attempt integer NOT NULL CHECK (attempt > 0),
        input_upload_id uuid NOT NULL,
        decision jsonb NOT NULL,
        CONSTRAINT selection_decisions_attempt_unique UNIQUE (execution_id, attempt),
        CONSTRAINT selection_decisions_exact_input_unique UNIQUE (id, execution_id, input_upload_id)
      );

      ALTER TABLE app.task_attempts
        ADD COLUMN selection_decision_id uuid,
        ADD CONSTRAINT task_attempts_exact_decision_input FOREIGN KEY (selection_decision_id, execution_id, input_upload_id)
          REFERENCES app.selection_decisions (id, execution_id, input_upload_id);
    `);
    await queryRunner.query('INSERT INTO app.selection_profiles (id, definition, is_active) VALUES ($1, $2, true)', [
      '16707cf1-7f6a-4f20-8d46-000000000010',
      initialProfile,
    ]);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE app.task_attempts DROP COLUMN selection_decision_id;
      DROP TABLE app.selection_decisions;
      ALTER TABLE app.runs DROP COLUMN forecast_id, DROP COLUMN selection_profile_id;
      DROP TABLE app.workflow_forecasts, app.selection_profiles;
      DROP FUNCTION app.guard_selection_profile();
    `);
  }
}

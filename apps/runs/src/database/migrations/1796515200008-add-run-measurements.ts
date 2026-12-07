import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddRunMeasurements1796515200008 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE app.task_measurements (
        attempt_id uuid PRIMARY KEY REFERENCES app.task_attempts (id),
        processing_ms bigint CHECK (processing_ms >= 0),
        actual_cpu_microseconds bigint CHECK (actual_cpu_microseconds >= 0),
        peak_memory_bytes bigint CHECK (peak_memory_bytes >= 0),
        billed_ms bigint CHECK (billed_ms >= 0),
        modeled_cost_nano numeric(40, 0) CHECK (modeled_cost_nano >= 0),
        recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
      );

      CREATE TABLE app.worker_observation_windows (
        id uuid PRIMARY KEY,
        state_machine_arn text NOT NULL,
        selection_profile_id uuid NOT NULL REFERENCES app.selection_profiles (id),
        starts_at timestamptz NOT NULL,
        ends_at timestamptz NOT NULL CHECK (ends_at > starts_at),
        provisioned_worker_ms bigint NOT NULL CHECK (provisioned_worker_ms >= 0),
        idle_cost_nano numeric(40, 0) NOT NULL CHECK (idle_cost_nano >= 0),
        unallocated_idle_cost_nano numeric(40, 0) NOT NULL
          CHECK (unallocated_idle_cost_nano BETWEEN 0 AND idle_cost_nano),
        UNIQUE (state_machine_arn, starts_at, ends_at)
      );

      CREATE TABLE app.worker_idle_allocations (
        run_id uuid PRIMARY KEY REFERENCES app.runs (id),
        window_id uuid NOT NULL REFERENCES app.worker_observation_windows (id),
        allocated_idle_cost_nano numeric(40, 0) NOT NULL CHECK (allocated_idle_cost_nano >= 0)
      );

      CREATE TABLE app.run_measurements (
        run_id uuid PRIMARY KEY REFERENCES app.runs (id),
        measurement jsonb NOT NULL
      );

      CREATE INDEX worker_attempt_claims ON app.task_attempts (aws_claimed_at)
        WHERE runtime_environment = 'WORKER' AND aws_claimed_at IS NOT NULL;

      INSERT INTO app.run_measurements (run_id, measurement)
      SELECT run.id, JSONB_BUILD_OBJECT(
        'endToEndMs', CASE WHEN run.finished_at >= run.accepted_at
          THEN FLOOR(EXTRACT(EPOCH FROM (run.finished_at - run.accepted_at)) * 1000) END,
        'modeledCost', NULL,
        'costModel', CASE WHEN run.aws_state_machine_arn IS NOT NULL
          THEN (profile.definition->'costModel') - 'runOverheadNano' - 'includesWorkerIdle' END,
        'allocatedIdleCost', NULL,
        'observationWindowStart', NULL,
        'observationWindowEnd', NULL,
        'unavailableReason', CASE WHEN run.aws_state_machine_arn IS NOT NULL
          THEN 'HISTORICAL_MEASUREMENT_UNAVAILABLE' ELSE 'LOCAL_EXECUTION' END,
        'recordedAt', TO_CHAR(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      )
      FROM app.runs AS run
      LEFT JOIN app.selection_profiles AS profile ON profile.id = run.selection_profile_id
      WHERE run.finished_at IS NOT NULL;
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP INDEX app.worker_attempt_claims;
      DROP TABLE app.run_measurements, app.worker_idle_allocations, app.worker_observation_windows,
                 app.task_measurements;
    `);
  }
}

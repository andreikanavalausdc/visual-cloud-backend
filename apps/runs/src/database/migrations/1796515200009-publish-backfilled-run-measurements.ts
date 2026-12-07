import type { MigrationInterface, QueryRunner } from 'typeorm';

export class PublishBackfilledRunMeasurements1796515200009 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      WITH revised AS (
        UPDATE app.runs AS run
        SET revision = run.revision + 1
        FROM app.run_measurements AS measurement
        WHERE measurement.run_id = run.id
          AND measurement.measurement IS DISTINCT FROM (
            SELECT event.snapshot->'measurements'
            FROM app.run_snapshot_events AS event
            WHERE event.run_id = run.id AND event.revision = run.revision
          )
        RETURNING run.id, run.revision, measurement.measurement
      )
      INSERT INTO app.run_snapshot_events (run_id, revision, snapshot)
      SELECT revised.id, revised.revision,
             JSONB_SET(
               event.snapshot || JSONB_BUILD_OBJECT(
                 'measurements', revised.measurement,
                 'observedAt', TO_CHAR(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
               ),
               '{run,revision}', TO_JSONB(revised.revision)
             )
      FROM revised
      JOIN app.run_snapshot_events AS event ON event.run_id = revised.id AND event.revision = revised.revision - 1;
    `);
  }

  async down(): Promise<void> {
    // Keep revisions that may already have been delivered to clients.
  }
}

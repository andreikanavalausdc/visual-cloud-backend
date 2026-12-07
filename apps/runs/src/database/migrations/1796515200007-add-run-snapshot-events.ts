import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddRunSnapshotEvents1796515200007 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE app.run_snapshot_events (
        run_id uuid NOT NULL REFERENCES app.runs (id) ON DELETE CASCADE,
        revision integer NOT NULL CHECK (revision >= 0),
        snapshot jsonb NOT NULL,
        PRIMARY KEY (run_id, revision)
      )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE app.run_snapshot_events');
  }
}

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class IndexWorkflowRunHistory1796515200019 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE INDEX runs_owner_workflow_history_idx
      ON app.runs (owner_id, (workflow_snapshot->>'id'), accepted_at DESC, id DESC)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX app.runs_owner_workflow_history_idx');
  }
}

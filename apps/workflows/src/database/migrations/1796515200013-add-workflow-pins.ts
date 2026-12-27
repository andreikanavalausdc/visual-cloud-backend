import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddWorkflowPins1796515200013 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      -- A workflow has one owner. Its primary key makes a second pin on the same workflow impossible.
      ALTER TABLE app.workflows
        ADD COLUMN is_pinned boolean NOT NULL DEFAULT false,
        ADD CONSTRAINT workflows_pin_active_check CHECK (archived_at IS NULL OR NOT is_pinned);

      CREATE INDEX workflows_pinned_owner_created_idx ON app.workflows (owner_id, created_at DESC, id DESC)
        WHERE is_pinned AND archived_at IS NULL;

      CREATE FUNCTION app.clear_archived_workflow_pin() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        NEW.is_pinned := false;
        RETURN NEW;
      END $$;

      CREATE TRIGGER workflows_unpin_on_archive
        BEFORE UPDATE OF archived_at ON app.workflows
        FOR EACH ROW WHEN (NEW.archived_at IS NOT NULL AND NEW.is_pinned)
        EXECUTE FUNCTION app.clear_archived_workflow_pin();
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP TRIGGER workflows_unpin_on_archive ON app.workflows;
      DROP FUNCTION app.clear_archived_workflow_pin();
      DROP INDEX app.workflows_pinned_owner_created_idx;
      ALTER TABLE app.workflows DROP CONSTRAINT workflows_pin_active_check, DROP COLUMN is_pinned;
    `);
  }
}

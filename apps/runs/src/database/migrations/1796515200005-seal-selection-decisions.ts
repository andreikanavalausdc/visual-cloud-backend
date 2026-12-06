import type { MigrationInterface, QueryRunner } from 'typeorm';

export class SealSelectionDecisions1796515200005 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE FUNCTION app.reject_selection_decision_change() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'Sealed selection decisions cannot be modified' USING ERRCODE = '55000';
      END;
      $$;
      CREATE TRIGGER selection_decisions_immutable
        BEFORE UPDATE OR DELETE OR TRUNCATE ON app.selection_decisions
        FOR EACH STATEMENT EXECUTE FUNCTION app.reject_selection_decision_change();

      UPDATE app.workflow_forecasts
      SET expires_at = clock_timestamp()
      WHERE expires_at > clock_timestamp()
        AND forecast->'alternatives' @> '[{"launchAllowed":false}]'::jsonb;
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP TRIGGER selection_decisions_immutable ON app.selection_decisions;
      DROP FUNCTION app.reject_selection_decision_change();
    `);
  }
}

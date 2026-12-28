import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddFileRetention1796515200018 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    // Use the row's actual creation instant, including when a previous service
    // version writes an explicit NULL during rollout. Calendar days vary with DST.
    await queryRunner.query(`
      CREATE FUNCTION set_upload_expiry() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        NEW.expires_at := NEW.created_at + INTERVAL '720 hours';
        RETURN NEW;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER uploads_assign_expiry BEFORE INSERT ON uploads
        FOR EACH ROW WHEN (NEW.expires_at IS NULL) EXECUTE FUNCTION set_upload_expiry()
    `);
    await queryRunner.query(`
      UPDATE uploads SET expires_at = created_at + INTERVAL '720 hours' WHERE expires_at IS NULL
    `);
    await queryRunner.query('ALTER TABLE uploads ALTER COLUMN expires_at SET NOT NULL');
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Keep assigned deadlines. Clearing them would make expired files accessible again.
    await queryRunner.query('ALTER TABLE uploads ALTER COLUMN expires_at DROP NOT NULL');
    await queryRunner.query('DROP TRIGGER uploads_assign_expiry ON uploads');
    await queryRunner.query('DROP FUNCTION set_upload_expiry()');
  }
}

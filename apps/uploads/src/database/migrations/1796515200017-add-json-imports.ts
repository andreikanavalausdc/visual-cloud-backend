import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddJsonImports1796515200017 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE uploads ADD COLUMN json_request_sha256 text
        CHECK (json_request_sha256 IS NULL OR
          (upload_request_key IS NOT NULL AND media_kind = 'CSV' AND json_request_sha256 ~ '^[0-9a-f]{64}$'))
    `);
  }

  down(): never {
    throw new Error('JSON retry identities must be preserved. Use a forward migration.');
  }
}

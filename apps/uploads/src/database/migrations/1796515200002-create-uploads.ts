import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateUploads1796515200002 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE uploads (
        id uuid PRIMARY KEY,
        owner_id uuid NOT NULL,
        storage_key uuid NOT NULL UNIQUE,
        original_name text NOT NULL CHECK (CHAR_LENGTH(BTRIM(original_name)) BETWEEN 1 AND 255),
        media_kind text NOT NULL CHECK (media_kind = 'CSV'),
        size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 10485760),
        sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
        state text NOT NULL CHECK (state IN ('COMPLETE', 'EXPIRED', 'DELETED')),
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        expires_at timestamptz CHECK (expires_at > created_at),
        upload_request_key uuid,
        source_attempt_id uuid,
        CONSTRAINT uploads_owner_request_key UNIQUE (owner_id, upload_request_key),
        CONSTRAINT uploads_attempt_output UNIQUE (source_attempt_id),
        CONSTRAINT uploads_origin_check CHECK (num_nonnulls(upload_request_key, source_attempt_id) = 1)
      )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE uploads');
  }
}

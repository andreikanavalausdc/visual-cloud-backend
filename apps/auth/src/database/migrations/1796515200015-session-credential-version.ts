import type { MigrationInterface, QueryRunner } from 'typeorm';

export class SessionCredentialVersion1796515200015 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE public.auth_sessions ADD COLUMN credential_version integer NOT NULL DEFAULT 0',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Older builds do not check credential versions. Never revive stale sessions.
    await queryRunner.query('DELETE FROM public.auth_sessions');
    await queryRunner.query('ALTER TABLE public.auth_sessions DROP COLUMN credential_version');
  }
}

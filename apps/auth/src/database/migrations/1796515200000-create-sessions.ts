import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateSessions1796515200000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'CREATE TABLE public.auth_sessions (' +
        'token_hash varchar(64) PRIMARY KEY, user_id uuid NOT NULL, expires_at timestamptz NOT NULL)',
    );
    await queryRunner.query('CREATE INDEX auth_sessions_expires_at_idx ON public.auth_sessions (expires_at)');
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE public.auth_sessions');
  }
}

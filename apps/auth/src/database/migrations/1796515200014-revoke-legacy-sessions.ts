import type { MigrationInterface, QueryRunner } from 'typeorm';

export class RevokeLegacySessions1796515200014 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    // A cookie issued before verification was mandatory must never become usable again.
    await queryRunner.query('DELETE FROM public.auth_sessions');
  }

  async down(): Promise<void> {
    // Revoked sessions cannot be restored.
  }
}

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddAwsAttemptDelivery1796515200006 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE app.runs ADD COLUMN aws_state_machine_arn text;
      ALTER TABLE app.task_attempts
        ADD COLUMN runtime_environment text,
        ADD COLUMN aws_claimed_at timestamptz,
        ADD CONSTRAINT task_attempts_runtime_environment_valid
          CHECK (runtime_environment IN ('LAMBDA', 'WORKER', 'FARGATE')),
        ADD CONSTRAINT task_attempts_aws_claim_has_environment
          CHECK (aws_claimed_at IS NULL OR runtime_environment IS NOT NULL);
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE app.task_attempts DROP COLUMN runtime_environment, DROP COLUMN aws_claimed_at;
      ALTER TABLE app.runs DROP COLUMN aws_state_machine_arn;
    `);
  }
}

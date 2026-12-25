import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddImageExecution1796515200012 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
   ALTER TABLE app.task_attempts ALTER COLUMN input_delimiter DROP NOT NULL;
   ALTER TABLE app.task_attempts ADD COLUMN input_kind text NOT NULL DEFAULT 'CSV';
   ALTER TABLE app.task_attempts ADD CONSTRAINT task_attempts_input_kind_check CHECK (
    (input_kind='CSV' AND input_delimiter IS NOT NULL) OR (input_kind='IMAGE' AND input_delimiter IS NULL)
   );
   -- Activate only when upgrading the synthetic default, never a deployed or study profile.
   WITH original AS (
    UPDATE app.selection_profiles SET is_active=false
    WHERE id='16707cf1-7f6a-4f20-8d46-000000000010' AND is_active RETURNING id
   )
   INSERT INTO app.selection_profiles(id,definition,is_active)
   SELECT '35411811-306b-43d2-be26-cb97f2649a04', definition || jsonb_build_object(
     'policy', (definition->'policy') || '{"id":"e47054ce-95e3-48de-91f7-f9420293f285","version":4,"imageModel":{"baseMs":50,"inputMsPerMP":120,"outputMsPerMP":180}}'::jsonb,
     'runtimes',(SELECT jsonb_agg(runtime || jsonb_build_object(
      'id',gen_random_uuid(),'version',3,
      'operations',(runtime->'operations') || '[{"input_kind":"IMAGE","code":"resize","version":1},{"input_kind":"IMAGE","code":"export","version":1}]'::jsonb,
      'image','{"formats":["JPEG","PNG"],"maxPixels":20000000,"reserveMib":128,"bytesPerPixel":12}'::jsonb
     ) ORDER BY ordinal) FROM jsonb_array_elements(definition->'runtimes') WITH ORDINALITY AS entry(runtime,ordinal))
   ), EXISTS(SELECT 1 FROM original)
   FROM app.selection_profiles WHERE id='16707cf1-7f6a-4f20-8d46-000000000010'
  `);
  }
  down(): never {
    throw new Error('Image runs and profiles must be preserved. Use a forward migration.');
  }
}

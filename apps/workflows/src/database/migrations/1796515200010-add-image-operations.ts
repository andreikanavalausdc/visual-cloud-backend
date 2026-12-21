import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddImageOperations1796515200010 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
    INSERT INTO app.operation_versions (id,code,title,version,input_kind,output_kind,parameter_contract,description)
    VALUES
    ('98c39e4e-aa98-45e2-b1d2-baa2d7403d13','resize','Resize',1,'IMAGE','IMAGE',
     '{"type":"object","required":["max_width","max_height"],"properties":{"max_width":{"type":"integer","minimum":1,"maximum":20000000},"max_height":{"type":"integer","minimum":1,"maximum":20000000}},"additionalProperties":false}',
     'Fit inside the bounds without cropping or enlarging. Output PNG.'),
    ('7e36fa68-73e4-4d05-b0e6-587e53dd8ffe','export','Export image',1,'IMAGE','IMAGE',
     '{"type":"object","required":["format"],"properties":{"format":{"enum":["PNG","JPEG"]},"quality":{"type":"integer","minimum":1,"maximum":100}},"additionalProperties":false,"if":{"properties":{"format":{"const":"JPEG"}}},"then":{"required":["quality"]},"else":{"not":{"required":["quality"]}}}',
     'Export PNG or JPEG. Quality is required for JPEG only. Transparent pixels use a white JPEG background.')
  `);
  }
  down(): never {
    throw new Error('Published image graphs may reference these versions. Use a forward migration.');
  }
}

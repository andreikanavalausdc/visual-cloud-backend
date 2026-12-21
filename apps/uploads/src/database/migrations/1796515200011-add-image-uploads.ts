import type { MigrationInterface, QueryRunner } from 'typeorm';
export class AddImageUploads1796515200011 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
  ALTER TABLE uploads
    DROP CONSTRAINT uploads_media_kind_check,
    ADD COLUMN image_format text,
    ADD COLUMN width integer,
    ADD COLUMN height integer,
    ADD CONSTRAINT uploads_media_metadata_check CHECK (
      (media_kind='CSV' AND num_nonnulls(image_format,width,height)=0)
      OR (media_kind='IMAGE' AND num_nonnulls(image_format,width,height)=3
        AND image_format IN ('PNG','JPEG') AND width>0 AND height>0 AND width::bigint*height<=20000000)
    )
 `);
  }
  down(): never {
    throw new Error('Image metadata must be preserved. Use a forward migration.');
  }
}

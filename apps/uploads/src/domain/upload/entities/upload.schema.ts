import { EntitySchema } from 'typeorm';

export interface Upload {
  id: string;
  ownerId: string;
  storageKey: string;
  originalName: string;
  mediaKind: 'CSV' | 'IMAGE';
  imageFormat: 'PNG' | 'JPEG' | null;
  width: number | null;
  height: number | null;
  sizeBytes: number;
  sha256: string;
  jsonRequestSha256: string | null;
  state: 'COMPLETE' | 'EXPIRED' | 'DELETED';
  createdAt: Date;
  expiresAt: Date | null;
  uploadRequestKey: string | null;
  sourceAttemptId: string | null;
}

export const uploadSchema = new EntitySchema<Upload>({
  name: 'Upload',
  tableName: 'uploads',
  columns: {
    id: { type: 'uuid', primary: true },
    ownerId: { name: 'owner_id', type: 'uuid' },
    storageKey: { name: 'storage_key', type: 'uuid' },
    originalName: { name: 'original_name', type: 'text' },
    mediaKind: { name: 'media_kind', type: 'text' },
    imageFormat: { name: 'image_format', type: 'text', nullable: true },
    width: { type: 'integer', nullable: true },
    height: { type: 'integer', nullable: true },
    sizeBytes: { name: 'size_bytes', type: 'integer' },
    sha256: { type: 'text' },
    jsonRequestSha256: { name: 'json_request_sha256', type: 'text', nullable: true },
    state: { type: 'text' },
    createdAt: { name: 'created_at', type: 'timestamptz', default: () => 'clock_timestamp()' },
    expiresAt: { name: 'expires_at', type: 'timestamptz', nullable: true },
    uploadRequestKey: { name: 'upload_request_key', type: 'uuid', nullable: true },
    sourceAttemptId: { name: 'source_attempt_id', type: 'uuid', nullable: true },
  },
});

import { EntitySchema } from 'typeorm';

export interface Upload {
  id: string;
  ownerId: string;
  storageKey: string;
  originalName: string;
  mediaKind: 'CSV';
  sizeBytes: number;
  sha256: string;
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
    sizeBytes: { name: 'size_bytes', type: 'integer' },
    sha256: { type: 'text' },
    state: { type: 'text' },
    createdAt: { name: 'created_at', type: 'timestamptz', default: () => 'clock_timestamp()' },
    expiresAt: { name: 'expires_at', type: 'timestamptz', nullable: true },
    uploadRequestKey: { name: 'upload_request_key', type: 'uuid', nullable: true },
    sourceAttemptId: { name: 'source_attempt_id', type: 'uuid', nullable: true },
  },
});

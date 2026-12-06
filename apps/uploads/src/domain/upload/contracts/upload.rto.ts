import type { Upload } from '../entities/upload.schema';

export interface UploadRTO {
  id: string;
  original_name: string;
  media_kind: 'CSV';
  size_bytes: number;
  decoded_pixels: null;
  state: 'COMPLETE';
  created_at: string;
  expires_at: string | null;
  availability: { can_download: false; reason: string };
  validation: { state: 'PASSED'; safe_message: null };
}

export function mapUploadToRTO(upload: Upload): UploadRTO {
  return {
    id: upload.id,
    original_name: upload.originalName,
    media_kind: upload.mediaKind,
    size_bytes: upload.sizeBytes,
    decoded_pixels: null,
    state: 'COMPLETE',
    created_at: upload.createdAt.toISOString(),
    expires_at: upload.expiresAt?.toISOString() ?? null,
    availability: { can_download: false, reason: 'DOWNLOAD_NOT_AVAILABLE' },
    validation: { state: 'PASSED', safe_message: null },
  };
}

import type { UploadRTO } from '../contracts/rto/upload.rto';
import type { Upload } from '../entities/upload.schema';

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
    availability: { can_download: true, reason: null },
    validation: { state: 'PASSED', safe_message: null },
  };
}

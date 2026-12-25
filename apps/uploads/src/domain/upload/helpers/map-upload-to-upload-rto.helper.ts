import type { UploadRTO } from '../contracts/rto/upload.rto';
import type { Upload } from '../entities/upload.schema';

export function mapUploadToRTO(upload: Upload): UploadRTO {
  const file = {
    id: upload.id,
    original_name: upload.originalName,
    size_bytes: upload.sizeBytes,
    state: 'COMPLETE',
    created_at: upload.createdAt.toISOString(),
    expires_at: upload.expiresAt?.toISOString() ?? null,
    availability: { can_download: true, reason: null },
    validation: { state: 'PASSED', safe_message: null },
  } satisfies Pick<
    UploadRTO,
    'id' | 'original_name' | 'size_bytes' | 'state' | 'created_at' | 'expires_at' | 'validation' | 'availability'
  >;
  if (upload.mediaKind === 'CSV') return { ...file, media_kind: 'CSV', decoded_pixels: null };
  const { imageFormat, width, height } = upload;
  if (!imageFormat || !width || !height) throw new Error('Stored image metadata is incomplete');
  return { ...file, media_kind: 'IMAGE', image_format: imageFormat, width, height, decoded_pixels: width * height };
}

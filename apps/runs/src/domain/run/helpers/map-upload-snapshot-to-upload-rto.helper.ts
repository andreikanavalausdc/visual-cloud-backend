import type { UploadSnapshot } from '../contracts/source-snapshots';

export type RunUploadRTO = Omit<UploadSnapshot, 'availability' | 'state'> &
  (
    | { state: 'COMPLETE'; availability: { can_download: true; reason: null } }
    | { state: 'EXPIRED'; availability: { can_download: false; reason: 'UPLOAD_EXPIRED' } }
  );

export function mapUploadSnapshotToUploadRTO(upload: UploadSnapshot, now: number): RunUploadRTO {
  const file = {
    id: upload.id,
    original_name: upload.original_name,
    media_kind: upload.media_kind,
    size_bytes: upload.size_bytes,
    decoded_pixels: upload.decoded_pixels,
    created_at: upload.created_at,
    expires_at: upload.expires_at,
    validation: { state: upload.validation.state, safe_message: upload.validation.safe_message },
  };
  if (upload.expires_at !== null && Date.parse(upload.expires_at) <= now) {
    return { ...file, state: 'EXPIRED', availability: { can_download: false, reason: 'UPLOAD_EXPIRED' } };
  }
  return { ...file, state: 'COMPLETE', availability: { can_download: true, reason: null } };
}

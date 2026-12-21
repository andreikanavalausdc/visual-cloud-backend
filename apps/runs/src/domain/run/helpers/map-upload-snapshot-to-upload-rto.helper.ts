import type { RunUploadRTO } from '../contracts/rto/run-upload.rto';
import type { UploadSnapshot } from '../contracts/source-snapshots';

export function mapUploadSnapshotToUploadRTO(file: UploadSnapshot, now: number): RunUploadRTO {
  if (file.expires_at !== null && Date.parse(file.expires_at) <= now) {
    return { ...file, state: 'EXPIRED', availability: { can_download: false, reason: 'UPLOAD_EXPIRED' } };
  }
  return { ...file, state: 'COMPLETE', availability: { can_download: true, reason: null } };
}

import type { RunUploadRTO } from '../contracts/rto/run-upload.rto';
import type { UploadSnapshot } from '../contracts/source-snapshots';

const retentionMs = 30 * 24 * 60 * 60 * 1000;

export function mapUploadSnapshotToUploadRTO(file: UploadSnapshot, now: number): RunUploadRTO {
  // Old snapshots and SSE events remain immutable. Mirror the Uploads backfill
  // when presenting them, never restarting the clock on a read or a replay.
  const expiresAt = file.expires_at ?? new Date(Date.parse(file.created_at) + retentionMs).toISOString();
  const metadata = { ...file, expires_at: expiresAt };
  if (Date.parse(expiresAt) <= now) {
    return { ...metadata, state: 'EXPIRED', availability: { can_download: false, reason: 'UPLOAD_EXPIRED' } };
  }
  return { ...metadata, state: 'COMPLETE', availability: { can_download: true, reason: null } };
}

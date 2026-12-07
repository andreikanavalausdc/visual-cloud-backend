import { once } from 'node:events';

import type { Response } from 'express';

import type { RunSnapshotRTO } from '../contracts/run.rto';

export async function writeRunEvent(
  response: Response,
  signal: AbortSignal,
  event?: { name: 'run_snapshot' | 'resync'; snapshot: RunSnapshotRTO },
): Promise<void> {
  signal.throwIfAborted();
  const frame = event
    ? `event: ${event.name}\nid: ${event.snapshot.revision}\ndata: ${JSON.stringify(event.snapshot)}\n\n`
    : ': heartbeat\n\n';
  if (!response.write(frame)) {
    await once(response, 'drain', { signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) });
  }
}

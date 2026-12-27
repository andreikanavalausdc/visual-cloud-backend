import { z } from 'zod';

import { runMeasurements } from './run-measurements.types';
import { nodeStatus, runPriority, runStatus } from './run-status.types';
import { uploadSnapshot, workflowSnapshot } from './source-snapshots';

export const acceptedRun = z.object({
  id: z.uuid(),
  status: runStatus,
  workflowVersionId: z.uuid(),
  inputUploadId: z.uuid(),
  priority: runPriority,
  forecastId: z.uuid().nullable(),
  acceptedAt: z.date(),
});
export type AcceptedRun = z.infer<typeof acceptedRun>;

const snapshotDate = z.union([z.date().transform((date) => date.toISOString()), z.iso.datetime()]);

export const storedRunSnapshot = acceptedRun.extend({
  acceptedAt: snapshotDate,
  revision: z.int().nonnegative(),
  policyVersionId: z.uuid().nullable(),
  startedAt: snapshotDate.nullable(),
  finishedAt: snapshotDate.nullable(),
  // Snapshots stored before cancellation support must remain replayable.
  cancelRequestedAt: snapshotDate.nullable().default(null),
  cancellationEnabled: z.boolean().default(false),
  errorCode: z.string().nullable(),
  safeErrorMessage: z.string().nullable(),
  workflow: workflowSnapshot,
  input: uploadSnapshot,
});
export const executionSnapshot = z.object({
  executionId: z.uuid(),
  nodeId: z.uuid(),
  status: nodeStatus,
  statusReason: z.string().nullable(),
  attemptId: z.uuid().nullable(),
  attemptStartedAt: snapshotDate.nullable(),
  retryAt: snapshotDate.nullable(),
  output: uploadSnapshot.nullable(),
});

export const runSnapshot = z.object({
  observedAt: z.iso.datetime(),
  run: storedRunSnapshot,
  nodes: executionSnapshot.array(),
  measurements: runMeasurements.nullable().default(null),
});
export type RunSnapshot = z.infer<typeof runSnapshot>;

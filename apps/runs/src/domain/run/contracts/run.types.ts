import { z } from 'zod';

import { runMeasurements } from './run-measurements.types';

export const resourceId = z.uuid().transform((id) => id.toLowerCase());
export const runPriority = z.enum(['BALANCED', 'FASTEST', 'CHEAPEST']);
export const runStatus = z.enum(['ACCEPTED', 'RUNNING', 'SUCCEEDED', 'FAILED']);
export const nodeStatus = z.enum(['PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED', 'SKIPPED']);
export const csvDelimiter = z.enum([',', ';']);
export type CsvDelimiter = z.infer<typeof csvDelimiter>;

const jsonObject = z.record(z.string(), z.json());
export const operation = z.object({
  code: z.enum(['validate', 'filter', 'transform', 'export']),
  version: z.literal(1),
  parameters: jsonObject,
});
export const workflowGraph = z.object({
  nodes: z
    .array(
      z.object({
        id: z.uuid(),
        operation_version_id: z.uuid(),
        title: z.string(),
        parameters: jsonObject,
        position_x: z.number(),
        position_y: z.number(),
      }),
    )
    .min(1)
    .max(30),
  edges: z.array(z.object({ source_node_id: z.uuid(), target_node_id: z.uuid() })),
});
export const workflowSnapshot = z.object({
  id: z.uuid(),
  name: z.string(),
  version: z.object({ id: z.uuid(), version: z.int().positive() }),
  graph: workflowGraph,
});
export const uploadSnapshot = z.object({
  id: z.uuid(),
  original_name: z.string(),
  media_kind: z.literal('CSV'),
  size_bytes: z.int().positive(),
  decoded_pixels: z.null(),
  state: z.literal('COMPLETE'),
  created_at: z.iso.datetime(),
  expires_at: z.iso.datetime().nullable(),
  availability: z.discriminatedUnion('can_download', [
    z.object({ can_download: z.literal(true), reason: z.null() }),
    z.object({ can_download: z.literal(false), reason: z.literal('DOWNLOAD_NOT_AVAILABLE') }),
  ]),
  validation: z.object({ state: z.literal('PASSED'), safe_message: z.null() }),
});

export type WorkflowSnapshot = z.infer<typeof workflowSnapshot>;
export type UploadSnapshot = z.infer<typeof uploadSnapshot>;
export type Operation = z.infer<typeof operation>;

export interface PublishedWorkflow {
  snapshot: WorkflowSnapshot;
  operations: { id: string; code: Operation['code']; version: Operation['version'] }[];
}

export interface RunRequestParams {
  ownerId: string;
  workflowVersionId: string;
  requestKey: string;
}

export interface CreateRunInput extends RunRequestParams {
  inputUploadId: string;
  priority: z.infer<typeof runPriority>;
  forecastId?: string;
}

export interface RunParams {
  ownerId: string;
  id: string;
}

export interface RunEventsParams extends RunParams {
  afterRevision: number;
}

export const runEventsBatchSize = 16;

export interface SessionCredentials {
  cookieName: string;
  token: string;
}

export interface CreateRunSnapshot {
  workflow: WorkflowSnapshot;
  input: UploadSnapshot;
  steps: { nodeId: string; operation: Operation }[];
}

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

export const claimedAttempt = z.object({
  id: z.uuid(),
  executionId: z.uuid(),
  runId: z.uuid(),
  ownerId: z.uuid(),
  inputUploadId: z.uuid(),
  inputDelimiter: csvDelimiter,
  operation,
  position: z.int().nonnegative(),
  wasClaimed: z.boolean(),
});
export type ClaimedAttempt = z.infer<typeof claimedAttempt> & { leaseToken: string };

export const attemptErrorCode = z.enum([
  'INPUT_CSV_INVALID',
  'INPUT_COLUMN_MISSING',
  'INPUT_NUMBER_INVALID',
  'INPUT_COLUMN_CONFLICT',
  'INPUT_UNAVAILABLE',
  'OUTPUT_INVALID',
]);
type ExecutorRejectionCode =
  'EXECUTOR_JOB_REJECTED' | 'EXECUTOR_JOB_TOO_LARGE' | 'EXECUTOR_CONFIGURATION_ERROR' | 'EXECUTOR_ENVIRONMENT_FAILED';

export type CompletedAttempt =
  | { outcome: 'SUCCEEDED'; output: UploadSnapshot }
  | { outcome: 'FAILED'; code: z.infer<typeof attemptErrorCode> | ExecutorRejectionCode; message: string };

import { z } from 'zod';

import { runtimeDecision } from '../../selection/contracts/selection.types';
import { nodeStatus, operation, uploadSnapshot } from './run.types';
import { attemptMeasurements } from './run-measurements.types';

export interface RunNodeParams {
  ownerId: string;
  runId: string;
  nodeId: string;
}

export const runNode = z.object({
  runId: z.uuid(),
  executionId: z.uuid(),
  nodeId: z.uuid(),
  operation,
  status: nodeStatus,
  statusReason: z.string().nullable(),
  decisions: runtimeDecision.array(),
  attempt: z
    .object({
      id: z.uuid(),
      selectionDecisionId: z.uuid().nullable(),
      status: z.enum(['QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED']),
      queuedAt: z.iso.datetime({ offset: true }),
      startedAt: z.iso.datetime({ offset: true }).nullable(),
      finishedAt: z.iso.datetime({ offset: true }).nullable(),
      errorCode: z.string().nullable(),
      safeErrorMessage: z.string().nullable(),
      input: uploadSnapshot,
      output: uploadSnapshot.nullable(),
      measurements: attemptMeasurements.nullable().default(null),
    })
    .nullable(),
});

export type RunNode = z.infer<typeof runNode>;

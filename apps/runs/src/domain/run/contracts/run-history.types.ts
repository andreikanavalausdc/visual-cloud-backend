import { z } from 'zod';

import { runtimeEnvironment } from '../../selection/contracts/selection.types';
import { operationReference } from './operation.types';
import { nodeStatus, runPriority, runStatus } from './run-status.types';

export const historyStep = z.object({
  node_id: z.uuid(),
  operation: operationReference.shape.code,
  status: nodeStatus,
  selected_environment: runtimeEnvironment.nullable(),
});

export const historyRow = z.object({
  id: z.uuid(),
  workflowVersionId: z.uuid(),
  workflowVersion: z.int().positive(),
  priority: runPriority,
  status: runStatus,
  acceptedAt: z.date(),
  startedAt: z.date().nullable(),
  finishedAt: z.date().nullable(),
  steps: historyStep.array(),
  errorCode: z.string().nullable(),
});

export type RunHistoryRow = z.infer<typeof historyRow>;
export type RunHistoryPage = { items: RunHistoryRow[]; nextCursor: string | null };

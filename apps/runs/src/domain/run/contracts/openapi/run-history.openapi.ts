import type { SchemaObject } from '@nestjs/swagger';

import {
  nullSchema,
  objectSchema,
  timestampSchema,
  uuidSchema,
} from '../../../../../../../libs/bootstrap/src/openapi-schema';
import { forecastBlockReason, runtimeEnvironment } from '../../../selection/contracts/selection.types';
import { attemptErrorCode, executorRejectionCode } from '../attempt.types';
import { operationReference } from '../operation.types';
import { runHistoryPageSize } from '../params/run.params';
import { nodeStatus, runPriority, runStatus } from '../run-status.types';

const operation: SchemaObject = { type: 'string', enum: operationReference.shape.code.options };
const step = objectSchema({
  node_id: uuidSchema,
  operation,
  status: { type: 'string', enum: nodeStatus.options },
  selected_environment: { oneOf: [{ type: 'string', enum: runtimeEnvironment.options }, nullSchema] },
});

const failure = objectSchema({
  node_id: { ...uuidSchema, nullable: true },
  operation: { oneOf: [operation, nullSchema] },
  category: { type: 'string', enum: ['INPUT', 'OUTPUT', 'EXECUTOR', 'SELECTION', 'UNKNOWN'] },
  code: {
    type: 'string',
    enum: [...attemptErrorCode.options, ...executorRejectionCode.options, ...forecastBlockReason.options, 'RUN_FAILED'],
  },
  safe_message: { type: 'string' },
});

const item = objectSchema({
  run_id: uuidSchema,
  workflow_version_id: uuidSchema,
  workflow_version: { type: 'integer', minimum: 1 },
  status: { type: 'string', enum: runStatus.options },
  priority: { type: 'string', enum: runPriority.options },
  accepted_at: timestampSchema,
  started_at: { ...timestampSchema, nullable: true },
  finished_at: { ...timestampSchema, nullable: true },
  steps: { type: 'array', items: step },
  failure: { ...failure, nullable: true },
});

export const runHistorySchema = objectSchema({
  items: { type: 'array', maxItems: runHistoryPageSize, items: item },
  next_cursor: { ...uuidSchema, nullable: true },
});

import type { SchemaObject } from '@nestjs/swagger';

import {
  nullSchema,
  objectSchema,
  timestampSchema,
  uuidSchema,
} from '../../../../../../../libs/bootstrap/src/openapi-schema';
import { uploadOpenApiSchema } from '../../../../../../../libs/bootstrap/src/upload.openapi';
import { nodeStatus, runPriority, runStatus } from '../run-status.types';
import { runMeasurementsOpenApiSchema } from './selection.openapi';

const text: SchemaObject = { type: 'string' };
const number: SchemaObject = { type: 'number' };
const integer: SchemaObject = { type: 'integer', minimum: 1 };
const common = {
  status: { ...text, enum: runStatus.options },
  workflow_version_id: uuidSchema,
  input_upload_id: uuidSchema,
  priority: { ...text, enum: runPriority.options },
  accepted_at: timestampSchema,
};
export const acceptedRunSchema = objectSchema({ run_id: uuidSchema, ...common });
const graph = objectSchema({
  nodes: {
    type: 'array',
    items: objectSchema({
      id: uuidSchema,
      operation_version_id: uuidSchema,
      title: text,
      parameters: { type: 'object', additionalProperties: true },
      position_x: number,
      position_y: number,
    }),
  },
  edges: { type: 'array', items: objectSchema({ source_node_id: uuidSchema, target_node_id: uuidSchema }) },
});
const file = objectSchema({ upload: uploadOpenApiSchema(true), source_attempt_id: uuidSchema });
export const runSnapshotSchema = objectSchema({
  revision: { ...integer, minimum: 0 },
  observed_at: timestampSchema,
  run: objectSchema({
    id: uuidSchema,
    ...common,
    policy_version_id: { ...uuidSchema, nullable: true },
    started_at: { ...timestampSchema, nullable: true },
    finished_at: { ...timestampSchema, nullable: true },
    error_code: { ...text, nullable: true },
    safe_error_message: { ...text, nullable: true },
    cancel_requested_at: nullSchema,
  }),
  workflow: objectSchema({
    id: uuidSchema,
    name: text,
    version: objectSchema({ id: uuidSchema, version: integer }),
    graph,
  }),
  input: uploadOpenApiSchema(true),
  nodes: {
    type: 'array',
    items: objectSchema({
      execution_id: uuidSchema,
      node_id: uuidSchema,
      status: { ...text, enum: nodeStatus.options },
      status_reason: { ...text, nullable: true },
      current_attempt: { ...integer, nullable: true },
      retry: {
        ...objectSchema({ scheduled: { type: 'boolean', enum: [true] }, next_at: timestampSchema }),
        nullable: true,
      },
    }),
  },
  results: { type: 'array', items: file },
  intermediate_files: { type: 'array', items: file },
  measurements: { ...runMeasurementsOpenApiSchema, nullable: true },
  capabilities: objectSchema({
    can_cancel: { type: 'boolean', enum: [false] },
    can_run_again: { type: 'boolean', enum: [true] },
  }),
});

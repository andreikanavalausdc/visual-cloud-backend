import { objectSchema, timestampSchema, uuidSchema } from '../../../../../../../libs/bootstrap/src/openapi-schema';

const item = {
  is_pinned: { type: 'boolean' },
  id: uuidSchema,
  name: { type: 'string' },
  created_at: timestampSchema,
  archived_at: { ...timestampSchema, nullable: true },
  latest_version: {
    ...objectSchema({ id: uuidSchema, version: { type: 'integer', minimum: 1 }, created_at: timestampSchema }),
    nullable: true,
  },
};

export const workflowDetailOpenApiSchema = objectSchema({
  ...item,
  capabilities: objectSchema({ workflow_management: { type: 'boolean' } }),
});

export const setWorkflowPinOpenApiSchema = objectSchema({ is_pinned: { type: 'boolean' } });
export const workflowPinOpenApiSchema = objectSchema({ id: uuidSchema, is_pinned: { type: 'boolean' } });

const card = objectSchema({
  ...item,
  input_kind: { type: 'string', nullable: true, enum: ['CSV', 'IMAGE', null] },
  node_count: { type: 'integer', minimum: 0, maximum: 30 },
  operation_codes: { type: 'array', maxItems: 30, items: { type: 'string' } },
});

export const workflowListOpenApiSchema = objectSchema({
  items: { type: 'array', maxItems: 50, items: card },
  next_cursor: { type: 'string', nullable: true },
});

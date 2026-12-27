import { objectSchema, timestampSchema, uuidSchema } from '../../../../../../../libs/bootstrap/src/openapi-schema';

const workflow = {
  id: uuidSchema,
  name: { type: 'string' },
  created_at: timestampSchema,
  archived_at: { ...timestampSchema, nullable: true },
};
const metadata = { ...workflow, is_pinned: { type: 'boolean' } };
export const workflowMetadataOpenApiSchema = objectSchema(metadata);
const item = {
  ...metadata,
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

const name = { type: 'string', minLength: 1, maxLength: 120, description: 'Trimmed workflow name' };
export const renameWorkflowOpenApiSchema = objectSchema({ name });
const node = {
  operation_version_id: uuidSchema,
  title: { type: 'string', minLength: 1, maxLength: 80 },
  parameters: { type: 'object', additionalProperties: true },
  position_x: { type: 'number' },
  position_y: { type: 'number' },
};
const clientId = { type: 'string', minLength: 1, maxLength: 128 };
const graph = objectSchema({
  nodes: { type: 'array', minItems: 1, maxItems: 30, items: objectSchema({ client_id: clientId, ...node }) },
  edges: {
    type: 'array',
    maxItems: 29,
    items: objectSchema({ source_client_id: clientId, target_client_id: clientId }),
  },
});
export const createWorkflowOpenApiSchema = {
  oneOf: [
    objectSchema({ request_key: uuidSchema, name, graph }),
    objectSchema({ request_key: uuidSchema, name, source_version_id: uuidSchema }),
  ],
};
export const savedWorkflowOpenApiSchema = objectSchema({
  workflow: objectSchema(workflow),
  version: objectSchema({
    id: uuidSchema,
    workflow_id: uuidSchema,
    version: { type: 'integer', minimum: 1 },
    created_at: timestampSchema,
    published_at: timestampSchema,
  }),
  graph: objectSchema({
    nodes: { type: 'array', items: objectSchema({ id: uuidSchema, ...node }) },
    edges: { type: 'array', items: objectSchema({ source_node_id: uuidSchema, target_node_id: uuidSchema }) },
  }),
  node_id_map: { type: 'array', items: objectSchema({ client_id: clientId, node_id: uuidSchema }) },
});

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

import { nullSchema, objectSchema, uuidSchema } from '../../../../../../../libs/bootstrap/src/openapi-schema';

const operationSchema = objectSchema({
  id: uuidSchema,
  code: { type: 'string' },
  title: { type: 'string' },
  description: { type: 'string' },
  version: { type: 'integer', minimum: 1 },
  input_kind: { type: 'string', enum: ['CSV', 'IMAGE'] },
  output_kind: { type: 'string', enum: ['CSV', 'IMAGE'] },
  parameter_contract: { type: 'object', additionalProperties: true },
});
export const operationsOpenApiSchema = objectSchema({
  items: { type: 'array', items: operationSchema },
  next_cursor: nullSchema,
});

import type { SchemaObject } from '@nestjs/swagger';

export const uuidSchema: SchemaObject = { type: 'string', format: 'uuid' };
export const timestampSchema: SchemaObject = { type: 'string', format: 'date-time' };
export const nullSchema: SchemaObject = { type: 'object', nullable: true, enum: [null] };

export function objectSchema(properties: Record<string, SchemaObject>): SchemaObject {
  return { type: 'object', additionalProperties: false, required: Object.keys(properties), properties };
}

import type { SchemaObject } from '@nestjs/swagger';

export const credentialsOpenApiSchema: SchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: ['email', 'password'],
  properties: {
    email: {
      type: 'string',
      format: 'email',
      maxLength: 254,
      description: 'Leading and trailing whitespace is removed and the email is lowercased before validation.',
    },
    password: { type: 'string', format: 'password', minLength: 1, maxLength: 1024, writeOnly: true },
  },
};

export const publicUserOpenApiSchema: SchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'email', 'username'],
  properties: {
    id: { type: 'string', format: 'uuid' },
    email: { type: 'string', minLength: 1 },
    username: { type: 'string', minLength: 1, maxLength: 100 },
  },
};

export const userReplyOpenApiSchema: SchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: ['user'],
  properties: { user: { ...publicUserOpenApiSchema, nullable: true } },
};

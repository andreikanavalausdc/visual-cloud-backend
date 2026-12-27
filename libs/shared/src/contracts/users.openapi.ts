import type { SchemaObject } from '@nestjs/swagger';

import { avatarColor } from './user-profile';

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

export const registrationOpenApiSchema: SchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: ['email', 'username', 'password'],
  properties: {
    ...credentialsOpenApiSchema.properties,
    username: {
      type: 'string',
      minLength: 3,
      maxLength: 32,
      pattern: '^[a-z0-9][a-z0-9_.-]{2,31}$',
      description: 'The pattern applies after trimming whitespace and converting to lowercase.',
    },
    password: {
      type: 'string',
      format: 'password',
      writeOnly: true,
      minLength: 15,
      maxLength: 1024,
      description: 'At least 15 Unicode code points and at most 1024 UTF-16 code units. Whitespace is preserved.',
    },
  },
};

const displayName: SchemaObject = {
  type: 'string',
  minLength: 1,
  maxLength: 40,
  description: 'Single line, trimmed, up to 40 UTF-16 code units.',
};

export const profileUpdateOpenApiSchema: SchemaObject = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: {
    display_name: { ...displayName, nullable: true },
    avatar_color: { type: 'string', nullable: true, enum: [...avatarColor.options, null] },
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
    display_name: displayName,
    avatar_color: { type: 'string', enum: [...avatarColor.options] },
  },
};

export const userReplyOpenApiSchema: SchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: ['user'],
  properties: { user: { ...publicUserOpenApiSchema, nullable: true } },
};

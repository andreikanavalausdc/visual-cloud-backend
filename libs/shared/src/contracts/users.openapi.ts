import type { SchemaObject } from '@nestjs/swagger';

import { nullSchema, objectSchema, uuidSchema } from '../../../bootstrap/src/openapi-schema';
import { avatarColor } from './user-profile';

const email: SchemaObject = {
  type: 'string',
  format: 'email',
  maxLength: 254,
  description: 'Leading and trailing whitespace is removed and the email is lowercased before validation.',
};

export const credentialsOpenApiSchema: SchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: ['email', 'password'],
  properties: {
    email,
    password: { type: 'string', format: 'password', minLength: 1, maxLength: 1024, writeOnly: true },
  },
};

const token: SchemaObject = {
  type: 'string',
  pattern: '^[A-Za-z0-9_-]{43}$',
  minLength: 43,
  maxLength: 43,
  writeOnly: true,
};
export const resendVerificationOpenApiSchema = objectSchema({ email });
export const confirmEmailOpenApiSchema = objectSchema({ token });

const tokenDigest: SchemaObject = {
  type: 'string',
  pattern: '^[0-9a-f]{64}$',
  minLength: 64,
  maxLength: 64,
  writeOnly: true,
};
export const issueVerificationOpenApiSchema = objectSchema({ email, token_hash: tokenDigest });
export const verificationDigestOpenApiSchema = objectSchema({ token_hash: tokenDigest });
export const verificationResultOpenApiSchema = objectSchema({ success: { type: 'boolean' } });

const newPassword: SchemaObject = {
  type: 'string',
  format: 'password',
  writeOnly: true,
  minLength: 15,
  maxLength: 1024,
  description: 'At least 15 Unicode code points and at most 1024 UTF-16 code units. Whitespace is preserved.',
};

export const credentialVersionOpenApiSchema: SchemaObject = { type: 'integer', minimum: 0, maximum: 2147483647 };
export const requestPasswordResetOpenApiSchema = objectSchema({ email });
export const confirmPasswordResetOpenApiSchema = objectSchema({ token, new_password: newPassword });
export const internalConfirmPasswordResetOpenApiSchema = objectSchema({
  token_hash: tokenDigest,
  new_password: newPassword,
});
export const passwordResetReplyOpenApiSchema = objectSchema({
  reset: {
    ...objectSchema({ user_id: uuidSchema, credential_version: { ...credentialVersionOpenApiSchema, minimum: 1 } }),
    nullable: true,
  },
});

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
    password: newPassword,
  },
};

export const internalRegistrationOpenApiSchema = objectSchema({
  ...registrationOpenApiSchema.properties,
  token_hash: tokenDigest,
});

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

export const credentialReplyOpenApiSchema: SchemaObject = {
  oneOf: [
    objectSchema({
      user: publicUserOpenApiSchema,
      email_verified: { type: 'boolean', enum: [true] },
      credential_version: credentialVersionOpenApiSchema,
    }),
    objectSchema({ user: nullSchema, email_verified: { type: 'boolean', enum: [false] } }),
    objectSchema({ user: nullSchema }),
  ],
};

import { applyDecorators } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiOperation, ApiParam } from '@nestjs/swagger';

import { ApiHttpError } from '../../../../../../libs/bootstrap/src/swagger';
import {
  credentialsOpenApiSchema,
  profileUpdateOpenApiSchema,
  registrationOpenApiSchema,
  userReplyOpenApiSchema,
} from '../../../../../../libs/shared/src/contracts/users.openapi';

export function ApiRegisterAccount(): MethodDecorator {
  return applyDecorators(
    ApiHttpError('REQUEST_TOO_LARGE'),
    ApiOkResponse({
      description: 'Public profile on creation. A duplicate email or username returns a null user.',
      schema: userReplyOpenApiSchema,
    }),
    ApiBody({ schema: registrationOpenApiSchema }),
    ApiOperation({ summary: 'Create an active account' }),
  );
}

export function ApiVerifyCredentials(): MethodDecorator {
  return applyDecorators(
    ApiHttpError('REQUEST_TOO_LARGE'),
    ApiOkResponse({
      description: 'Public profile if credentials are valid and the account is active. Otherwise user is null.',
      schema: userReplyOpenApiSchema,
    }),
    ApiBody({ schema: credentialsOpenApiSchema }),
    ApiOperation({ summary: 'Verify credentials for an active account' }),
  );
}

export function ApiUpdateProfile(): MethodDecorator {
  return applyDecorators(
    ApiHttpError('REQUEST_TOO_LARGE'),
    ApiOkResponse({
      description: 'Updated profile, or a null user for an inactive or missing account.',
      schema: userReplyOpenApiSchema,
    }),
    ApiBody({ schema: profileUpdateOpenApiSchema }),
    ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } }),
    ApiOperation({ summary: 'Apply profile changes for a session validated by Auth' }),
  );
}

export function ApiGetActiveProfile(): MethodDecorator {
  return applyDecorators(
    ApiOkResponse({
      description: 'Public profile if the account exists and is active. Otherwise user is null.',
      schema: userReplyOpenApiSchema,
    }),
    ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } }),
    ApiOperation({ summary: 'Find an active account by ID' }),
  );
}

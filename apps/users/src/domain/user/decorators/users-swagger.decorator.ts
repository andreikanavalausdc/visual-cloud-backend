import { applyDecorators } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiOperation, ApiParam } from '@nestjs/swagger';

import { ApiHttpError } from '../../../../../../libs/bootstrap/src/swagger';
import {
  credentialsOpenApiSchema,
  userReplyOpenApiSchema,
} from '../../../../../../libs/shared/src/contracts/users.openapi';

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

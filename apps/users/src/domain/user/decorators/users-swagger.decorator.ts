import { applyDecorators } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiOperation, ApiParam } from '@nestjs/swagger';

import { ApiHttpError } from '../../../../../../libs/bootstrap/src/swagger';
import {
  credentialReplyOpenApiSchema,
  credentialsOpenApiSchema,
  internalRegistrationOpenApiSchema,
  issueVerificationOpenApiSchema,
  profileUpdateOpenApiSchema,
  userReplyOpenApiSchema,
  verificationDigestOpenApiSchema,
  verificationResultOpenApiSchema,
} from '../../../../../../libs/shared/src/contracts/users.openapi';

export function ApiRegisterAccount(): MethodDecorator {
  return applyDecorators(
    ApiHttpError('REQUEST_TOO_LARGE'),
    ApiOkResponse({
      description: 'Public profile on creation. A duplicate email or username returns a null user.',
      schema: userReplyOpenApiSchema,
    }),
    ApiBody({ schema: internalRegistrationOpenApiSchema }),
    ApiOperation({ summary: 'Create an account pending email verification' }),
  );
}

export function ApiVerifyCredentials(): MethodDecorator {
  return applyDecorators(
    ApiHttpError('REQUEST_TOO_LARGE'),
    ApiOkResponse({
      description:
        'A valid password for an active account returns email_verified. Only verified accounts include a profile. Invalid credentials return a null user alone.',
      schema: credentialReplyOpenApiSchema,
    }),
    ApiBody({ schema: credentialsOpenApiSchema }),
    ApiOperation({ summary: 'Verify credentials for an active account' }),
  );
}

export function ApiEmailVerification(action: 'issue' | 'confirm'): MethodDecorator {
  const issue = action === 'issue';
  return applyDecorators(
    ApiHttpError('REQUEST_TOO_LARGE'),
    ApiBody({ schema: issue ? issueVerificationOpenApiSchema : verificationDigestOpenApiSchema }),
    ApiOkResponse({
      description: issue
        ? 'Success means a new token hash was stored for an active, unverified account outside the 60-second cooldown.'
        : 'Success means a matching, unexpired token was consumed and the email address was verified.',
      schema: verificationResultOpenApiSchema,
    }),
    ApiOperation({
      summary: issue ? 'Store a verification token hash for 24 hours' : 'Consume a verification token hash',
    }),
  );
}

export function ApiUpdateProfile(): MethodDecorator {
  return applyDecorators(
    ApiHttpError('REQUEST_TOO_LARGE'),
    ApiOkResponse({
      description: 'Updated profile, or a null user for an unverified, inactive or missing account.',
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
      description: 'Public profile if the account is active and its email is verified. Otherwise user is null.',
      schema: userReplyOpenApiSchema,
    }),
    ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } }),
    ApiOperation({ summary: 'Find an active account by ID' }),
  );
}

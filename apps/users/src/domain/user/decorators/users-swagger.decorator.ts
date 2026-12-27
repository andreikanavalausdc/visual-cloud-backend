import { applyDecorators } from '@nestjs/common';
import { ApiBody, ApiHeader, ApiOkResponse, ApiOperation, ApiParam } from '@nestjs/swagger';

import { ApiHttpError } from '../../../../../../libs/bootstrap/src/swagger';
import {
  credentialReplyOpenApiSchema,
  credentialsOpenApiSchema,
  credentialVersionOpenApiSchema,
  internalConfirmPasswordResetOpenApiSchema,
  internalRegistrationOpenApiSchema,
  issueVerificationOpenApiSchema,
  passwordResetReplyOpenApiSchema,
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
        'A valid password for an active account returns email_verified. Only verified accounts include a profile and credential_version. Invalid credentials return a null user alone.',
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

export function ApiPasswordReset(action: 'issue' | 'confirm'): MethodDecorator {
  const issue = action === 'issue';
  return applyDecorators(
    ApiHttpError('REQUEST_TOO_LARGE'),
    ApiBody({ schema: issue ? issueVerificationOpenApiSchema : internalConfirmPasswordResetOpenApiSchema }),
    ApiOkResponse({
      description: issue
        ? 'Success means a reset token hash was stored for an active, verified account outside the 60-second cooldown.'
        : 'Returns the account ID and incremented credential version on success. Otherwise reset is null.',
      schema: issue ? verificationResultOpenApiSchema : passwordResetReplyOpenApiSchema,
    }),
    ApiOperation({
      summary: issue
        ? 'Store a password reset token hash for 30 minutes'
        : 'Consume a reset token hash and change the password',
    }),
  );
}

function credentialVersionHeader(): MethodDecorator {
  return ApiHeader({
    name: 'X-Credential-Version',
    required: true,
    schema: credentialVersionOpenApiSchema,
    description:
      'Credential version from the Auth session, in decimal without leading zeros. A missing or malformed header returns 400.',
  });
}

export function ApiUpdateProfile(): MethodDecorator {
  return applyDecorators(
    credentialVersionHeader(),
    ApiHttpError('REQUEST_TOO_LARGE'),
    ApiOkResponse({
      description:
        'Returns the updated profile. A stale credential version or an unverified, inactive or missing account returns a null user.',
      schema: userReplyOpenApiSchema,
    }),
    ApiBody({ schema: profileUpdateOpenApiSchema }),
    ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } }),
    ApiOperation({ summary: 'Apply profile changes for a session validated by Auth' }),
  );
}

export function ApiGetActiveProfile(): MethodDecorator {
  return applyDecorators(
    credentialVersionHeader(),
    ApiOkResponse({
      description:
        'Returns the profile for an active, verified account with a matching credential version. Otherwise user is null.',
      schema: userReplyOpenApiSchema,
    }),
    ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } }),
    ApiOperation({ summary: 'Find an active account by ID' }),
  );
}

import { applyDecorators } from '@nestjs/common';
import {
  ApiBody,
  ApiCookieAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiSecurity,
} from '@nestjs/swagger';

import { objectSchema } from '../../../../../../libs/bootstrap/src/openapi-schema';
import { ApiHttpError } from '../../../../../../libs/bootstrap/src/swagger';
import {
  confirmEmailOpenApiSchema,
  confirmPasswordResetOpenApiSchema,
  credentialsOpenApiSchema,
  profileUpdateOpenApiSchema,
  registrationOpenApiSchema,
  requestPasswordResetOpenApiSchema,
  resendVerificationOpenApiSchema,
} from '../../../../../../libs/shared/src/contracts/users.openapi';
import { sessionOpenApiSchema } from '../contracts/openapi/session.openapi';

export function ApiAuthRegistration(): MethodDecorator {
  return applyDecorators(
    ApiOkResponse({
      description: 'Self-registration availability for this deployment',
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['enabled'],
        properties: { enabled: { type: 'boolean' } },
      },
    }),
    ApiOperation({ summary: 'Check whether self-registration is enabled' }),
  );
}

export function ApiAuthRegister(): MethodDecorator {
  return applyDecorators(
    ApiHttpError('SERVICE_UNAVAILABLE'),
    ApiHttpError('REGISTRATION_RATE_LIMITED'),
    ApiHttpError('REQUEST_TOO_LARGE'),
    ApiHttpError('REGISTRATION_UNAVAILABLE'),
    ApiHttpError('RESOURCE_UNAVAILABLE'),
    ApiHttpError('ORIGIN_FORBIDDEN'),
    ApiHttpError('INVALID_REQUEST'),
    ApiNoContentResponse({ description: 'Account created. Verify the email address before signing in.' }),
    ApiBody({ schema: registrationOpenApiSchema }),
    ApiOperation({
      summary: 'Register a new account',
      description: 'Requires the Origin header to match APP_ORIGIN. Returns 404 when self-registration is disabled.',
    }),
  );
}

export function ApiAuthEmailVerification(action: 'resend' | 'confirm'): MethodDecorator {
  const confirm = action === 'confirm';
  return applyDecorators(
    ApiHttpError('SERVICE_UNAVAILABLE'),
    ApiHttpError('EMAIL_VERIFICATION_RATE_LIMITED'),
    ApiHttpError('REQUEST_TOO_LARGE'),
    ApiHttpError('ORIGIN_FORBIDDEN'),
    ApiHttpError('INVALID_REQUEST'),
    ...(confirm ? [ApiHttpError('EMAIL_VERIFICATION_INVALID')] : []),
    ApiNoContentResponse({
      description: confirm
        ? 'Email verified. Sign in separately to start a session.'
        : 'Request accepted. The response is the same for unknown, disabled and verified accounts and during the 60-second resend cooldown.',
    }),
    ApiBody({ schema: confirm ? confirmEmailOpenApiSchema : resendVerificationOpenApiSchema }),
    ApiOperation({
      summary: confirm ? 'Confirm an email address' : 'Request a new verification email',
      description: confirm
        ? 'Requires the matching browser Origin. The 43-character URL-safe token is single-use and expires after 24 hours.'
        : 'Requires the matching browser Origin. Issuing a new verification link replaces the previous one.',
    }),
  );
}

export function ApiAuthPasswordResetAvailability(): MethodDecorator {
  return applyDecorators(
    ApiOkResponse({
      description: 'Whether this deployment can send new password reset emails.',
      schema: objectSchema({ enabled: { type: 'boolean' } }),
    }),
    ApiOperation({ summary: 'Check password reset email availability' }),
  );
}

export function ApiAuthPasswordReset(action: 'request' | 'confirm'): MethodDecorator {
  const confirm = action === 'confirm';
  return applyDecorators(
    ApiHttpError('SERVICE_UNAVAILABLE'),
    ApiHttpError('PASSWORD_RESET_RATE_LIMITED'),
    ApiHttpError('REQUEST_TOO_LARGE'),
    ApiHttpError('ORIGIN_FORBIDDEN'),
    ApiHttpError('INVALID_REQUEST'),
    ...(confirm ? [ApiHttpError('PASSWORD_RESET_INVALID')] : []),
    ApiNoContentResponse({
      description: confirm
        ? 'Password changed and previous sessions revoked. Sign in again with the new password.'
        : 'The response is the same for unknown, disabled and unverified accounts, during the 60-second cooldown and when email delivery is off.',
    }),
    ApiBody({ schema: confirm ? confirmPasswordResetOpenApiSchema : requestPasswordResetOpenApiSchema }),
    ApiOperation({
      summary: confirm ? 'Set a new password with a reset token' : 'Request a password reset email',
      description: confirm
        ? 'Requires the matching browser Origin. The single-use token expires after 30 minutes. This request does not start a session.'
        : 'Requires the matching browser Origin. No session is required.',
    }),
  );
}

export function ApiAuthLogin(): MethodDecorator {
  return applyDecorators(
    ApiHttpError('SERVICE_UNAVAILABLE'),
    ApiHttpError('REQUEST_TOO_LARGE'),
    ApiHttpError('ORIGIN_FORBIDDEN', 'EMAIL_VERIFICATION_REQUIRED'),
    ApiHttpError('INVALID_CREDENTIALS'),
    ApiHttpError('INVALID_REQUEST'),
    ApiOkResponse({
      description: 'Signed in',
      schema: sessionOpenApiSchema,
      headers: {
        'Set-Cookie': {
          description: 'HttpOnly session cookie with SameSite=Lax and an eight-hour lifetime. Secure over HTTPS.',
          schema: { type: 'string' },
        },
      },
    }),
    ApiBody({ schema: credentialsOpenApiSchema }),
    ApiOperation({
      summary: 'Sign in',
      description:
        'Requires the Origin header to match APP_ORIGIN. A correct password for an unverified account returns 403 EMAIL_VERIFICATION_REQUIRED without creating a session.',
    }),
  );
}

export function ApiAuthSession(): MethodDecorator {
  return applyDecorators(
    ApiHttpError('SERVICE_UNAVAILABLE'),
    ApiHttpError('AUTH_REQUIRED'),
    ApiOkResponse({ description: 'Current user and capabilities', schema: sessionOpenApiSchema }),
    ApiCookieAuth('session'),
    ApiOperation({ summary: 'Get the current session' }),
  );
}

export function ApiAuthProfile(): MethodDecorator {
  return applyDecorators(
    ApiHttpError('SERVICE_UNAVAILABLE'),
    ApiHttpError('REQUEST_TOO_LARGE'),
    ApiHttpError('ORIGIN_FORBIDDEN'),
    ApiHttpError('AUTH_REQUIRED'),
    ApiHttpError('INVALID_REQUEST'),
    ApiOkResponse({ description: 'Updated user and current capabilities', schema: sessionOpenApiSchema }),
    ApiBody({ schema: profileUpdateOpenApiSchema }),
    ApiCookieAuth('session'),
    ApiOperation({
      summary: 'Edit your display name or avatar color',
      description:
        'Requires the matching browser Origin. Send at least one field. Omit a field to keep it or send null to reset it. Unset fields are omitted from user.',
    }),
  );
}

export function ApiAuthLogout(): MethodDecorator {
  return applyDecorators(
    ApiHttpError('ORIGIN_FORBIDDEN'),
    ApiNoContentResponse({
      description: 'Session cleared',
      headers: {
        'Set-Cookie': { description: 'Expires the session cookie.', schema: { type: 'string' } },
      },
    }),
    ApiCookieAuth('session'),
    ApiSecurity({}),
    ApiOperation({
      summary: 'Sign out',
      description:
        'Requires the Origin header to match APP_ORIGIN. A valid origin also allows signing out anonymously.',
    }),
  );
}

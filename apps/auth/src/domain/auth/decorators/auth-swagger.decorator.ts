import { applyDecorators } from '@nestjs/common';
import {
  ApiBody,
  ApiCookieAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiSecurity,
} from '@nestjs/swagger';

import { ApiHttpError } from '../../../../../../libs/bootstrap/src/swagger';
import {
  credentialsOpenApiSchema,
  profileUpdateOpenApiSchema,
  registrationOpenApiSchema,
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
    ApiNoContentResponse({ description: 'Account created. Sign in separately to start a session.' }),
    ApiBody({ schema: registrationOpenApiSchema }),
    ApiOperation({
      summary: 'Register a new account',
      description: 'Requires the Origin header to match APP_ORIGIN. Returns 404 when self-registration is disabled.',
    }),
  );
}

export function ApiAuthLogin(): MethodDecorator {
  return applyDecorators(
    ApiHttpError('SERVICE_UNAVAILABLE'),
    ApiHttpError('REQUEST_TOO_LARGE'),
    ApiHttpError('ORIGIN_FORBIDDEN'),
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
      description: 'Requires the Origin header to match APP_ORIGIN. The browser sends the header automatically.',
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

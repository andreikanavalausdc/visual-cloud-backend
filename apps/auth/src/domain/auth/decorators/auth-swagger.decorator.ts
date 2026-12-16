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
import { credentialsOpenApiSchema } from '../../../../../../libs/shared/src/contracts/users.openapi';
import { sessionOpenApiSchema } from '../contracts/openapi/session.openapi';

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

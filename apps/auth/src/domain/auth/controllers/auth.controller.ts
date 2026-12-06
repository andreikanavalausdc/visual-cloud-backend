import { Body, Controller, Get, Header, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import type { SchemaObject } from '@nestjs/swagger';
import {
  ApiBody,
  ApiCookieAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import { parse } from 'cookie';
import type { CookieOptions, Request, Response } from 'express';

import { RequestError } from '../../../../../../libs/bootstrap/src/http';
import { ApiHttpError } from '../../../../../../libs/bootstrap/src/swagger';
import { sessionCookieName } from '../../../../../../libs/shared/src/contracts/session-cookie';
import type { PublicUser } from '../../../../../../libs/shared/src/contracts/users.contract';
import { credentialsSchema } from '../../../../../../libs/shared/src/contracts/users.contract';
import {
  credentialsOpenApiSchema,
  publicUserOpenApiSchema,
} from '../../../../../../libs/shared/src/contracts/users.openapi';
import type { AuthEnvironment } from '../../../configs/schema.config';
import { AUTH_SETTINGS } from '../../../modules/users-client/services/users-client.service';
import { AuthService, sessionLifetimeMs } from '../services/auth.service';

const featureFlags = {
  registration: false,
  workflow_management: false,
  history: false,
  detailed_measurements: false,
  cancellation: false,
  mobile_saved_run: false,
  research: false,
};

const capabilities = {
  ...featureFlags,
  supported_input_kinds: ['CSV'],
  max_upload_bytes: 10_485_760,
  max_graph_nodes: 30,
};

interface SessionReply {
  user: PublicUser;
  capabilities: typeof capabilities;
}

const sessionReplySchema: SchemaObject = {
  type: 'object',
  required: ['user', 'capabilities'],
  properties: {
    user: publicUserOpenApiSchema,
    capabilities: {
      type: 'object',
      required: Object.keys(capabilities),
      properties: {
        ...Object.fromEntries(
          Object.entries(featureFlags).map(([name, value]) => [name, { type: 'boolean', example: value }]),
        ),
        supported_input_kinds: {
          type: 'array',
          items: { type: 'string' },
          example: capabilities.supported_input_kinds,
        },
        max_upload_bytes: { type: 'integer', example: capabilities.max_upload_bytes },
        max_graph_nodes: { type: 'integer', example: capabilities.max_graph_nodes },
      },
    },
  },
};

@Controller('api/v1/auth')
@ApiTags('Auth')
@ApiHttpError('INTERNAL_ERROR')
export class AuthController {
  private readonly cookieName: string;
  private readonly cookieOptions: CookieOptions;

  constructor(
    private readonly auth: AuthService,
    @Inject(AUTH_SETTINGS) private readonly settings: AuthEnvironment,
  ) {
    const secure = new URL(settings.APP_ORIGIN).protocol === 'https:';
    this.cookieName = sessionCookieName(settings.APP_ORIGIN);
    this.cookieOptions = { httpOnly: true, sameSite: 'lax', secure, path: '/' };
  }

  @Post('login')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Sign in',
    description: 'Requires the Origin header to match APP_ORIGIN. The browser sends the header automatically.',
  })
  @ApiBody({ schema: credentialsOpenApiSchema })
  @ApiOkResponse({
    description: 'Signed in',
    schema: sessionReplySchema,
    headers: {
      'Set-Cookie': {
        description: 'HttpOnly session cookie with SameSite=Lax and an eight-hour lifetime. Secure over HTTPS.',
        schema: { type: 'string' },
      },
    },
  })
  @ApiHttpError('INVALID_REQUEST')
  @ApiHttpError('INVALID_CREDENTIALS')
  @ApiHttpError('ORIGIN_FORBIDDEN')
  @ApiHttpError('REQUEST_TOO_LARGE')
  @ApiHttpError('SERVICE_UNAVAILABLE')
  async login(
    @Body() payload: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<SessionReply> {
    this.requireBrowserOrigin(request);
    const input = credentialsSchema.safeParse(payload);
    if (!input.success) {
      throw new RequestError('INVALID_REQUEST');
    }

    const { user, token } = await this.auth.login(input.data, this.readToken(request));
    response.cookie(this.cookieName, token, { ...this.cookieOptions, maxAge: sessionLifetimeMs });
    return { user, capabilities };
  }

  @Get('session')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Get the current session' })
  @ApiCookieAuth('session')
  @ApiOkResponse({ description: 'Current user and capabilities', schema: sessionReplySchema })
  @ApiHttpError('AUTH_REQUIRED')
  @ApiHttpError('SERVICE_UNAVAILABLE')
  async session(@Req() request: Request): Promise<SessionReply> {
    return { user: await this.auth.session(this.readToken(request)), capabilities };
  }

  @Post('logout')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Sign out',
    description: 'Requires the Origin header to match APP_ORIGIN. A valid origin also allows signing out anonymously.',
  })
  @ApiSecurity({})
  @ApiCookieAuth('session')
  @ApiNoContentResponse({
    description: 'Session cleared',
    headers: {
      'Set-Cookie': { description: 'Expires the session cookie.', schema: { type: 'string' } },
    },
  })
  @ApiHttpError('ORIGIN_FORBIDDEN')
  async logout(@Req() request: Request, @Res({ passthrough: true }) response: Response): Promise<void> {
    this.requireBrowserOrigin(request);
    await this.auth.logout(this.readToken(request));
    response.clearCookie(this.cookieName, this.cookieOptions);
  }

  private requireBrowserOrigin(request: Request): void {
    if (request.get('origin') !== this.settings.APP_ORIGIN) {
      throw new RequestError('ORIGIN_FORBIDDEN');
    }
  }

  private readToken(request: Request): string | undefined {
    const token = parse(request.get('cookie') ?? '')[this.cookieName];
    return token !== undefined && /^[A-Za-z0-9_-]{43}$/.test(token) ? token : undefined;
  }
}

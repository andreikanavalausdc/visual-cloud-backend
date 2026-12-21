import { Body, Get, Header, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { parse } from 'cookie';
import type { CookieOptions, Request, Response } from 'express';

import { RequestError } from '../../../../../../libs/bootstrap/src/http';
import { ApiHttpError } from '../../../../../../libs/bootstrap/src/swagger';
import { sessionCookieName } from '../../../../../../libs/shared/src/contracts/session-cookie';
import { credentialsSchema } from '../../../../../../libs/shared/src/contracts/users.contract';
import { WebController } from '../../../../../../libs/shared/src/decorators/web-controller.decorator';
import type { AuthEnvironment } from '../../../configs/schema.config';
import { AUTH_SETTINGS } from '../../../modules/users-client/services/users-client.service';
import { sessionCapabilities } from '../constants/session-capabilities.constants';
import type { SessionRTO } from '../contracts/rto/session.rto';
import { ApiAuthLogin, ApiAuthLogout, ApiAuthSession } from '../decorators/auth-swagger.decorator';
import { toAuthHttpError } from '../helpers/to-auth-http-error.helper';
import { AuthService, sessionLifetimeMs } from '../services/auth.service';

@WebController('auth', 1)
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
  @ApiAuthLogin()
  async login(
    @Body() payload: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<SessionRTO> {
    this.requireBrowserOrigin(request);
    const input = credentialsSchema.safeParse(payload);
    if (!input.success) {
      throw new RequestError('INVALID_REQUEST');
    }

    const { user, token } = await this.auth.login(input.data, this.readToken(request)).catch(toAuthHttpError);
    response.cookie(this.cookieName, token, { ...this.cookieOptions, maxAge: sessionLifetimeMs });
    return { user, capabilities: this.capabilities() };
  }

  @Get('session')
  @Header('Cache-Control', 'no-store')
  @ApiAuthSession()
  async session(@Req() request: Request): Promise<SessionRTO> {
    const user = await this.auth.session(this.readToken(request)).catch(toAuthHttpError);
    return { user, capabilities: this.capabilities() };
  }

  @Post('logout')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  @ApiAuthLogout()
  async logout(@Req() request: Request, @Res({ passthrough: true }) response: Response): Promise<void> {
    this.requireBrowserOrigin(request);
    await this.auth.logout(this.readToken(request));
    response.clearCookie(this.cookieName, this.cookieOptions);
  }

  private capabilities(): SessionRTO['capabilities'] {
    return this.settings.AUTH_ADVERTISE_IMAGES === 'false'
      ? { ...sessionCapabilities, supported_input_kinds: ['CSV'], supported_image_formats: [] }
      : sessionCapabilities;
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

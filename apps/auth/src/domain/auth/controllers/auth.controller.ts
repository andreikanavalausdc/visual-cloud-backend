import { Body, Get, Header, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { parse } from 'cookie';
import type { CookieOptions, Request, Response } from 'express';

import { RequestError } from '../../../../../../libs/bootstrap/src/http';
import { ApiHttpError } from '../../../../../../libs/bootstrap/src/swagger';
import { sessionCookieName } from '../../../../../../libs/shared/src/contracts/session-cookie';
import {
  confirmEmailSchema,
  credentialsSchema,
  passwordResetSchema,
  profileUpdateSchema,
  registrationSchema,
  resendVerificationSchema,
} from '../../../../../../libs/shared/src/contracts/users.contract';
import { WebController } from '../../../../../../libs/shared/src/decorators/web-controller.decorator';
import type { AuthEnvironment } from '../../../configs/schema.config';
import { AUTH_SETTINGS } from '../../../modules/users-client/services/users-client.service';
import { sessionCapabilities } from '../constants/session-capabilities.constants';
import type { SessionRTO } from '../contracts/rto/session.rto';
import {
  ApiAuthEmailVerification,
  ApiAuthLogin,
  ApiAuthLogout,
  ApiAuthPasswordReset,
  ApiAuthPasswordResetAvailability,
  ApiAuthProfile,
  ApiAuthRegister,
  ApiAuthRegistration,
  ApiAuthSession,
} from '../decorators/auth-swagger.decorator';
import { RegistrationRateLimit } from '../helpers/registration-rate-limit';
import { toAuthHttpError } from '../helpers/to-auth-http-error.helper';
import { AuthService, sessionLifetimeMs } from '../services/auth.service';

@WebController('auth', 1)
@ApiTags('Auth')
@ApiHttpError('INTERNAL_ERROR')
export class AuthController {
  private readonly registrationLimit = new RegistrationRateLimit();
  private readonly resendLimit = new RegistrationRateLimit();
  private readonly confirmLimit = new RegistrationRateLimit();
  private readonly resetRequestLimit = new RegistrationRateLimit();
  private readonly resetConfirmLimit = new RegistrationRateLimit();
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

  @Get('registration')
  @Header('Cache-Control', 'no-store')
  @ApiAuthRegistration()
  registration(): { enabled: boolean } {
    return { enabled: this.settings.AUTH_SELF_REGISTRATION === 'true' };
  }

  @Post('register')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  @ApiAuthRegister()
  async register(
    @Body() payload: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    if (!this.registration().enabled) {
      throw new RequestError('RESOURCE_UNAVAILABLE');
    }
    this.requireBrowserOrigin(request);
    const input = registrationSchema.safeParse(payload);
    if (!input.success) {
      throw new RequestError('INVALID_REQUEST');
    }
    this.checkLimit(this.registrationLimit, request, response, 'REGISTRATION_RATE_LIMITED');
    if (!(await this.auth.register(input.data).catch(toAuthHttpError))) {
      throw new RequestError('REGISTRATION_UNAVAILABLE');
    }
  }

  @Post('email-verification/resend')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  @ApiAuthEmailVerification('resend')
  async resendVerification(
    @Body() payload: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    this.requireBrowserOrigin(request);
    const input = resendVerificationSchema.safeParse(payload);
    if (!input.success) throw new RequestError('INVALID_REQUEST');
    this.checkLimit(this.resendLimit, request, response, 'EMAIL_VERIFICATION_RATE_LIMITED');
    await this.auth.resendVerification(input.data.email).catch(toAuthHttpError);
  }

  @Post('email-verification/confirm')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  @ApiAuthEmailVerification('confirm')
  async confirmEmail(
    @Body() payload: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    this.requireBrowserOrigin(request);
    const input = confirmEmailSchema.safeParse(payload);
    if (!input.success) throw new RequestError('INVALID_REQUEST');
    this.checkLimit(this.confirmLimit, request, response, 'EMAIL_VERIFICATION_RATE_LIMITED');
    if (!(await this.auth.confirmEmail(input.data.token).catch(toAuthHttpError))) {
      throw new RequestError('EMAIL_VERIFICATION_INVALID');
    }
  }

  @Get('password-reset')
  @Header('Cache-Control', 'no-store')
  @ApiAuthPasswordResetAvailability()
  passwordResetAvailability(): { enabled: boolean } {
    return { enabled: this.settings.AUTH_PASSWORD_RESET_EMAILS !== 'false' };
  }

  @Post('password-reset/request')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  @ApiAuthPasswordReset('request')
  async requestPasswordReset(
    @Body() payload: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    this.requireBrowserOrigin(request);
    const input = resendVerificationSchema.safeParse(payload);
    if (!input.success) throw new RequestError('INVALID_REQUEST');
    this.checkLimit(this.resetRequestLimit, request, response, 'PASSWORD_RESET_RATE_LIMITED');
    if (this.passwordResetAvailability().enabled) {
      await this.auth.requestPasswordReset(input.data.email).catch(toAuthHttpError);
    }
  }

  @Post('password-reset/confirm')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  @ApiAuthPasswordReset('confirm')
  async resetPassword(
    @Body() payload: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    this.requireBrowserOrigin(request);
    const input = passwordResetSchema.safeParse(payload);
    if (!input.success) throw new RequestError('INVALID_REQUEST');
    this.checkLimit(this.resetConfirmLimit, request, response, 'PASSWORD_RESET_RATE_LIMITED');
    if (!(await this.auth.resetPassword(input.data.token, input.data.new_password).catch(toAuthHttpError))) {
      throw new RequestError('PASSWORD_RESET_INVALID');
    }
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

  @Post('profile')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiAuthProfile()
  async updateProfile(@Body() payload: unknown, @Req() request: Request): Promise<SessionRTO> {
    this.requireBrowserOrigin(request);
    const token = this.readToken(request);
    if (!token) throw new RequestError('AUTH_REQUIRED');
    const changes = profileUpdateSchema.safeParse(payload);
    if (!changes.success) throw new RequestError('INVALID_REQUEST');
    const user = await this.auth.updateProfile(token, changes.data).catch(toAuthHttpError);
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
    const features = {
      ...sessionCapabilities,
      registration: this.registration().enabled,
      cancellation: this.settings.RUNS_CANCELLATION === 'true',
    };
    return this.settings.AUTH_ADVERTISE_IMAGES === 'false'
      ? { ...features, supported_input_kinds: ['CSV'], supported_image_formats: [] }
      : features;
  }

  private checkLimit(
    limit: RegistrationRateLimit,
    request: Request,
    response: Response,
    code: 'REGISTRATION_RATE_LIMITED' | 'EMAIL_VERIFICATION_RATE_LIMITED' | 'PASSWORD_RESET_RATE_LIMITED',
  ): void {
    const retryAfter = limit.reserve(request.ip ?? 'unknown');
    if (retryAfter !== 0) {
      response.set('Retry-After', String(retryAfter));
      throw new RequestError(code);
    }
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

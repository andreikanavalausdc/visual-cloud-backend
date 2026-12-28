import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type { ArgumentsHost, DynamicModule, ExceptionFilter } from '@nestjs/common';
import { Catch, HttpException } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import { json } from 'express';
import { tap } from 'rxjs';
import { ZodError } from 'zod';

const serverTimeHeader = 'X-Server-Time-Ms';

// Sample after the handler (including multipart upload), using the clock that enforces file access.
// Streaming controllers may already have sent their response headers.
function stampServerTime(response: Response): void {
  if (!response.headersSent && response.req.path.startsWith('/api/')) {
    response.setHeader(serverTimeHeader, String(Date.now()));
  }
}

export const publicErrors = {
  INVALID_REQUEST: { status: 400, message: 'Invalid request' },
  AUTH_REQUIRED: { status: 401, message: 'Sign in to continue' },
  INVALID_CREDENTIALS: { status: 401, message: 'Email or password is incorrect' },
  ORIGIN_FORBIDDEN: { status: 403, message: 'Request origin is not allowed' },
  EMAIL_VERIFICATION_REQUIRED: { status: 403, message: 'Verify your email address before signing in' },
  PASSWORD_RESET_INVALID: { status: 410, message: 'This password reset link is invalid or has expired' },
  PASSWORD_RESET_RATE_LIMITED: { status: 429, message: 'Too many password reset attempts. Try again shortly' },
  EMAIL_VERIFICATION_INVALID: { status: 410, message: 'This verification link is invalid or has expired' },
  EMAIL_VERIFICATION_RATE_LIMITED: { status: 429, message: 'Too many verification attempts. Try again shortly' },
  RESOURCE_UNAVAILABLE: { status: 404, message: 'Resource is unavailable' },
  REGISTRATION_UNAVAILABLE: { status: 409, message: 'Could not register with those details' },
  REGISTRATION_RATE_LIMITED: { status: 429, message: 'Too many registration attempts. Try again shortly' },
  VERSION_CONFLICT: { status: 409, message: 'Workflow has a newer published version' },
  REQUEST_KEY_CONFLICT: { status: 409, message: 'Request key was already used for a different request' },
  FORECAST_STALE: { status: 409, message: 'Refresh the workflow forecast before starting a run' },
  REQUEST_TOO_LARGE: { status: 413, message: 'Request is too large' },
  UPLOAD_EXPIRED: { status: 410, message: 'Upload has expired' },
  UPLOAD_DELETED: { status: 410, message: 'Upload has been deleted' },
  UPLOAD_TOO_LARGE: { status: 413, message: 'Upload exceeds 10 MiB' },
  UNSUPPORTED_FILE_TYPE: { status: 415, message: 'Choose a CSV, JSON, JPEG or PNG file' },
  INVALID_JSON: {
    status: 422,
    message:
      'Use a non-empty UTF-8 JSON array of flat objects with identical unique fields and string, number or boolean values.',
  },
  IMAGE_INVALID: { status: 422, message: 'Image content is invalid' },
  IMAGE_PIXEL_LIMIT_EXCEEDED: { status: 422, message: 'Image exceeds 20,000,000 pixels' },
  IMAGE_ANIMATION_UNSUPPORTED: { status: 422, message: 'Animated images are not supported' },
  INPUT_KIND_MISMATCH: { status: 422, message: 'File type does not match the first workflow operation' },
  INPUT_INVALID: { status: 422, message: 'CSV content is invalid' },
  NO_ELIGIBLE_RUNTIME: { status: 422, message: 'No runtime supports the block input' },
  FORECAST_UNAVAILABLE: { status: 422, message: 'A runtime forecast is unavailable' },
  ATTEMPT_OUTPUT_CONFLICT: { status: 409, message: 'Attempt already has a different output' },
  GRAPH_INVALID: { status: 422, message: 'Workflow graph is invalid' },
  PARAMETERS_INVALID: { status: 422, message: 'Operation parameters are invalid' },
  SERVICE_UNAVAILABLE: { status: 503, message: 'Service is temporarily unavailable' },
  INTERNAL_ERROR: { status: 500, message: 'Unexpected service error' },
};

type ErrorCode = keyof typeof publicErrors;

export function isRetryableError(code: ErrorCode): boolean {
  return code === 'SERVICE_UNAVAILABLE' || publicErrors[code].status === 429;
}

interface RequestErrorOptions extends ErrorOptions {
  fieldErrors?: {
    path: string;
    code: string;
    message: string;
    node_client_id?: string;
    edge?: { source_client_id: string; target_client_id: string };
  }[];
  currentVersionId?: string;
}

export class RequestError extends Error {
  constructor(
    readonly code: ErrorCode,
    readonly details?: RequestErrorOptions,
  ) {
    super(publicErrors[code].message, details);
  }
}

@Catch()
class SafeHttpErrors implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const status =
      error instanceof HttpException
        ? error.getStatus()
        : error instanceof Error && 'status' in error && typeof error.status === 'number'
          ? error.status
          : 500;
    const codesByStatus: Record<number, ErrorCode> = {
      400: 'INVALID_REQUEST',
      401: 'AUTH_REQUIRED',
      404: 'RESOURCE_UNAVAILABLE',
      413: 'REQUEST_TOO_LARGE',
    };
    const code = error instanceof RequestError ? error.code : (codesByStatus[status] ?? 'INTERNAL_ERROR');
    const details = publicErrors[code];
    const requestDetails = error instanceof RequestError ? error.details : undefined;
    stampServerTime(response);
    response
      .set('Cache-Control', 'no-store')
      .status(details.status)
      .json({
        error: {
          code,
          message: details.message,
          field_errors: requestDetails?.fieldErrors ?? [],
          current_version_id: requestDetails?.currentVersionId,
          retryable: isRetryableError(code),
          correlation_id: randomUUID(),
        },
      });
  }
}

export async function createHttpApp(
  module: DynamicModule,
  browserOrigin?: string,
  bodyLimit = '8kb',
): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(module, {
    abortOnError: false,
    bodyParser: false,
    logger: false,
  });
  app.disable('x-powered-by');
  if (browserOrigin !== undefined) {
    app.enableCors({
      origin: browserOrigin,
      credentials: true,
      methods: ['GET', 'POST'],
      exposedHeaders: [serverTimeHeader],
    });
    app.useGlobalInterceptors({
      intercept(context, next) {
        const response = context.switchToHttp().getResponse<Response>();
        return next.handle().pipe(tap(() => stampServerTime(response)));
      },
    });
  }
  app.use(json({ limit: bodyLimit }));
  app.useGlobalFilters(new SafeHttpErrors());
  return app;
}

export function allowsBrowserWriteOrigin(request: Request, appOrigin: string): boolean {
  const origin = request.get('origin');
  if (origin === appOrigin) {
    return true;
  }

  const localOrigin = new URL(appOrigin);
  const { localAddress, localPort } = request.socket;
  if (
    process.env.NODE_ENV === 'production' ||
    localOrigin.protocol !== 'http:' ||
    (localOrigin.hostname !== '127.0.0.1' && localOrigin.hostname !== 'localhost') ||
    localAddress !== '127.0.0.1' ||
    localPort === undefined
  ) {
    return false;
  }

  localOrigin.port = String(localPort);
  return origin === localOrigin.origin;
}

export async function listenOnLoopback(app: NestExpressApplication, port: number): Promise<void> {
  app.enableShutdownHooks();
  try {
    await app.listen(port, '127.0.0.1');
  } catch (error) {
    await app.close();
    throw error;
  }
}

export function reportStartupFailure(component: string, error: unknown): void {
  if (error instanceof ZodError) {
    const fields = error.issues.map((issue) => issue.path.join('.')).join(', ');
    console.error(component + ': invalid configuration (' + fields + ')');
  } else {
    console.error(component + ': startup failed');
  }
  process.exitCode = 1;
}

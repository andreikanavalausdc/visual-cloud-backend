import type { INestApplication } from '@nestjs/common';
import type { OpenAPIObject, SwaggerCustomOptions } from '@nestjs/swagger';
import { ApiResponse, SwaggerModule } from '@nestjs/swagger';

import type { RequestError } from './http';
import { isRetryableError, publicErrors } from './http';

export function setupSwagger(
  app: INestApplication,
  config: Omit<OpenAPIObject, 'paths'>,
  swaggerOptions: SwaggerCustomOptions['swaggerOptions'],
): void {
  if (process.env.NODE_ENV === 'production') {
    return;
  }

  SwaggerModule.setup('swagger', app, () => SwaggerModule.createDocument(app, config), {
    customSiteTitle: config.info.title,
    jsonDocumentUrl: 'swagger/json',
    raw: ['json'],
    swaggerOptions: { ...swaggerOptions, validatorUrl: null },
  });
}

export function ApiHttpError(
  code: RequestError['code'],
  ...otherCodes: RequestError['code'][]
): MethodDecorator & ClassDecorator {
  const { status, message } = publicErrors[code];
  const responses = otherCodes.map((otherCode) => publicErrors[otherCode]);
  if (responses.some((response) => response.status !== status)) {
    throw new Error('ApiHttpError codes must share a status');
  }
  return ApiResponse({
    status,
    ...(code === 'REGISTRATION_RATE_LIMITED'
      ? {
          headers: {
            'Retry-After': {
              description: 'Seconds until the next registration window.',
              schema: { type: 'integer', minimum: 1, maximum: 60 },
            },
          },
        }
      : {}),
    description: [message, ...responses.map((response) => response.message)].join(' / '),
    schema: {
      type: 'object',
      required: ['error'],
      properties: {
        error: {
          type: 'object',
          required: ['code', 'message', 'field_errors', 'retryable', 'correlation_id'],
          properties: {
            code: { type: 'string', enum: [code, ...otherCodes] },
            message: { type: 'string', example: message },
            field_errors: { type: 'array', items: {}, maxItems: 0 },
            retryable: { type: 'boolean', example: isRetryableError(code) },
            correlation_id: { type: 'string', format: 'uuid' },
          },
        },
      },
    },
  });
}

import type { INestApplication } from '@nestjs/common';
import type { OpenAPIObject, SwaggerCustomOptions } from '@nestjs/swagger';
import { ApiResponse, SwaggerModule } from '@nestjs/swagger';

import type { RequestError } from './http';
import { publicErrors } from './http';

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

export function ApiHttpError(code: RequestError['code']): MethodDecorator & ClassDecorator {
  const { status, message } = publicErrors[code];
  return ApiResponse({
    status,
    description: message,
    schema: {
      type: 'object',
      required: ['error'],
      properties: {
        error: {
          type: 'object',
          required: ['code', 'message', 'field_errors', 'retryable', 'correlation_id'],
          properties: {
            code: { type: 'string', enum: [code] },
            message: { type: 'string', example: message },
            field_errors: { type: 'array', items: {}, maxItems: 0 },
            retryable: { type: 'boolean', example: code === 'SERVICE_UNAVAILABLE' },
            correlation_id: { type: 'string', format: 'uuid' },
          },
        },
      },
    },
  });
}

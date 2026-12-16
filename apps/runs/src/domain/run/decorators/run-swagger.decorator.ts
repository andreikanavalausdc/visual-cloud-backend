import { applyDecorators } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiQuery,
} from '@nestjs/swagger';

import { ApiHttpError } from '../../../../../../libs/bootstrap/src/swagger';
import { forecastSetOpenApiSchema, runNodeOpenApiSchema } from '../contracts/openapi/selection.openapi';
import { runPriority } from '../contracts/run-status.types';

export function ApiRunForecast(): MethodDecorator {
  return applyDecorators(
    ApiBody({
      schema: {
        type: 'object',
        required: ['input_upload_id'],
        properties: { input_upload_id: { type: 'string', format: 'uuid' } },
      },
    }),
    ApiHttpError('FORECAST_UNAVAILABLE'),
    ApiHttpError('RESOURCE_UNAVAILABLE'),
    ApiHttpError('ORIGIN_FORBIDDEN'),
    ApiHttpError('AUTH_REQUIRED'),
    ApiCreatedResponse({
      description: 'Forecasts for the three workflow priorities',
      schema: forecastSetOpenApiSchema,
    }),
  );
}

export function ApiCreateRun(): MethodDecorator {
  return applyDecorators(
    ApiBody({
      schema: {
        type: 'object',
        required: ['workflow_version_id', 'input_upload_id', 'priority', 'request_key'],
        properties: {
          workflow_version_id: { type: 'string', format: 'uuid' },
          input_upload_id: { type: 'string', format: 'uuid' },
          priority: { type: 'string', enum: runPriority.options },
          request_key: { type: 'string', format: 'uuid' },
          forecast_id: {
            oneOf: [
              { type: 'string', format: 'uuid' },
              { type: 'string', enum: ['local'] },
            ],
          },
        },
      },
    }),
    ApiHttpError('SERVICE_UNAVAILABLE'),
    ApiHttpError('INTERNAL_ERROR'),
    ApiHttpError('REQUEST_TOO_LARGE'),
    ApiHttpError('FORECAST_UNAVAILABLE', 'NO_ELIGIBLE_RUNTIME'),
    ApiHttpError('REQUEST_KEY_CONFLICT', 'FORECAST_STALE'),
    ApiHttpError('RESOURCE_UNAVAILABLE'),
    ApiHttpError('ORIGIN_FORBIDDEN'),
    ApiHttpError('AUTH_REQUIRED'),
    ApiBadRequestResponse({ description: 'Invalid run request' }),
    ApiOkResponse({ description: 'Existing run for the same request' }),
    ApiCreatedResponse({ description: 'Run accepted' }),
  );
}

export function ApiRunEvents(): MethodDecorator {
  return applyDecorators(
    ApiHttpError('RESOURCE_UNAVAILABLE'),
    ApiHttpError('AUTH_REQUIRED'),
    ApiHttpError('INVALID_REQUEST'),
    ApiQuery({ name: 'after_revision', required: false, type: Number, description: 'Initial snapshot revision' }),
    ApiHeader({ name: 'Last-Event-ID', required: false, description: 'Resume revision supplied by EventSource' }),
    ApiOkResponse({
      description: 'Run snapshots and resynchronization over Server-Sent Events',
      content: { 'text/event-stream': { schema: { type: 'string' } } },
    }),
  );
}

export function ApiRunNode(): MethodDecorator {
  return applyDecorators(
    ApiHttpError('RESOURCE_UNAVAILABLE'),
    ApiHttpError('AUTH_REQUIRED'),
    ApiOkResponse({ description: 'Block details and recorded runtime selections', schema: runNodeOpenApiSchema }),
  );
}

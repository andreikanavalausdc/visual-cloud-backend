import { applyDecorators } from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBadRequestResponse,
  ApiBody,
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
} from '@nestjs/swagger';

import { ApiHttpError } from '../../../../../../libs/bootstrap/src/swagger';
import { acceptedRunSchema, cancellationRequestedSchema, runSnapshotSchema } from '../contracts/openapi/run.openapi';
import { runHistorySchema } from '../contracts/openapi/run-history.openapi';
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
    ApiHttpError('INPUT_KIND_MISMATCH', 'FORECAST_UNAVAILABLE'),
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
    ApiHttpError('INPUT_KIND_MISMATCH', 'FORECAST_UNAVAILABLE', 'NO_ELIGIBLE_RUNTIME'),
    ApiHttpError('REQUEST_KEY_CONFLICT', 'FORECAST_STALE'),
    ApiHttpError('RESOURCE_UNAVAILABLE'),
    ApiHttpError('ORIGIN_FORBIDDEN'),
    ApiHttpError('AUTH_REQUIRED'),
    ApiBadRequestResponse({ description: 'Invalid run request' }),
    ApiOkResponse({ description: 'Existing run for the same request', schema: acceptedRunSchema }),
    ApiCreatedResponse({ description: 'Run accepted', schema: acceptedRunSchema }),
  );
}

export function ApiCancelRun(): MethodDecorator {
  return applyDecorators(
    ApiOperation({
      summary: 'Request cancellation of a run',
      description:
        'Requires a matching browser Origin. Omit the body or send {}. Repeating the request preserves its first timestamp. Follow GET or SSE for the final outcome. Completed work and measurements are retained.',
    }),
    ApiParam({ name: 'id', type: String, format: 'uuid' }),
    ApiBody({ required: false, schema: { type: 'object', additionalProperties: false } }),
    ApiHttpError('SERVICE_UNAVAILABLE'),
    ApiHttpError('INTERNAL_ERROR'),
    ApiHttpError('REQUEST_TOO_LARGE'),
    ApiHttpError('RESOURCE_UNAVAILABLE'),
    ApiHttpError('ORIGIN_FORBIDDEN'),
    ApiHttpError('AUTH_REQUIRED'),
    ApiBadRequestResponse({ description: 'INVALID_REQUEST. Supply a run UUID and no request fields.' }),
    ApiAcceptedResponse({
      description: 'Cancellation was requested. The run is still active.',
      schema: cancellationRequestedSchema,
    }),
    ApiOkResponse({
      description: 'Terminal snapshot. A run that already succeeded or failed keeps its actual outcome.',
      schema: runSnapshotSchema,
    }),
  );
}

export function ApiRunHistory(): MethodDecorator {
  return applyDecorators(
    ApiOperation({
      summary: 'List runs across all versions of an owned workflow, including archived workflows',
      description: 'Newest acceptance first, then descending run ID. Use next_cursor to continue.',
    }),
    ApiQuery({ name: 'workflow_id', type: String, format: 'uuid', required: true }),
    ApiQuery({ name: 'cursor', type: String, format: 'uuid', required: false }),
    ApiHttpError('AUTH_REQUIRED'),
    ApiHttpError('RESOURCE_UNAVAILABLE'),
    ApiHttpError('INVALID_REQUEST'),
    ApiHttpError('SERVICE_UNAVAILABLE'),
    ApiOkResponse({ description: 'One page of run summaries in execution order per run', schema: runHistorySchema }),
  );
}

export function ApiGetRun(byRequest = false): MethodDecorator {
  return applyDecorators(
    ApiHttpError('RESOURCE_UNAVAILABLE'),
    ApiHttpError('AUTH_REQUIRED'),
    ApiHttpError('INVALID_REQUEST'),
    ApiOkResponse({
      description: byRequest ? 'Accepted run for the request key' : 'Current run snapshot',
      schema: byRequest ? acceptedRunSchema : runSnapshotSchema,
    }),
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
      description:
        'Each event data field contains the JSON snapshot documented by GET /runs/{id}. Resync uses the same snapshot shape.',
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

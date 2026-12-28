import { applyDecorators } from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';

import { ApiHttpError } from '../../../../../../libs/bootstrap/src/swagger';
import { uploadOpenApiSchema } from '../../../../../../libs/bootstrap/src/upload.openapi';

export function ApiGetUpload(): MethodDecorator {
  return applyDecorators(
    ApiHttpError('UPLOAD_EXPIRED', 'UPLOAD_DELETED'),
    ApiHttpError('RESOURCE_UNAVAILABLE'),
    ApiHttpError('AUTH_REQUIRED'),
    ApiHttpError('INVALID_REQUEST'),
    ApiOkResponse({ description: 'Confirmed file metadata', schema: uploadOpenApiSchema() }),
  );
}

export function ApiCreateUpload(): MethodDecorator {
  return applyDecorators(
    ApiBody({
      schema: {
        type: 'object',
        required: ['upload_request_key', 'file'],
        properties: {
          upload_request_key: { type: 'string', format: 'uuid' },
          file: {
            type: 'string',
            format: 'binary',
            description: 'CSV, PNG, JPEG, or a .json array of flat records converted on upload to CSV (10 MiB each).',
          },
        },
      },
    }),
    ApiConsumes('multipart/form-data'),
    ApiHttpError('SERVICE_UNAVAILABLE'),
    ApiHttpError('INTERNAL_ERROR'),
    ApiHttpError(
      'INPUT_INVALID',
      'INVALID_JSON',
      'IMAGE_INVALID',
      'IMAGE_PIXEL_LIMIT_EXCEEDED',
      'IMAGE_ANIMATION_UNSUPPORTED',
    ),
    ApiHttpError('UNSUPPORTED_FILE_TYPE'),
    ApiHttpError('UPLOAD_TOO_LARGE'),
    ApiHttpError('UPLOAD_EXPIRED', 'UPLOAD_DELETED'),
    ApiHttpError('REQUEST_KEY_CONFLICT'),
    ApiHttpError('RESOURCE_UNAVAILABLE'),
    ApiHttpError('ORIGIN_FORBIDDEN'),
    ApiHttpError('AUTH_REQUIRED'),
    ApiHttpError('INVALID_REQUEST'),
    ApiCreatedResponse({
      description: 'Confirmed file metadata. JSON imports return the converted CSV.',
      schema: uploadOpenApiSchema(),
    }),
  );
}

export function ApiDownloadUpload(): MethodDecorator {
  return applyDecorators(
    ApiHttpError('UPLOAD_EXPIRED', 'UPLOAD_DELETED'),
    ApiHttpError('RESOURCE_UNAVAILABLE'),
    ApiHttpError('AUTH_REQUIRED'),
    ApiOkResponse({
      description: 'CSV or image attachment',
      content: {
        'image/jpeg': { schema: { type: 'string', format: 'binary' } },
        'image/png': { schema: { type: 'string', format: 'binary' } },
        'text/csv': { schema: { type: 'string', format: 'binary' } },
      },
    }),
  );
}

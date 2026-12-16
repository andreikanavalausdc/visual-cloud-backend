import { applyDecorators } from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';

import { ApiHttpError } from '../../../../../../libs/bootstrap/src/swagger';

export function ApiCreateUpload(): MethodDecorator {
  return applyDecorators(
    ApiBody({
      schema: {
        type: 'object',
        required: ['upload_request_key', 'file'],
        properties: {
          upload_request_key: { type: 'string', format: 'uuid' },
          file: { type: 'string', format: 'binary' },
        },
      },
    }),
    ApiConsumes('multipart/form-data'),
    ApiHttpError('SERVICE_UNAVAILABLE'),
    ApiHttpError('INTERNAL_ERROR'),
    ApiHttpError('INPUT_INVALID'),
    ApiHttpError('UNSUPPORTED_FILE_TYPE'),
    ApiHttpError('UPLOAD_TOO_LARGE'),
    ApiHttpError('UPLOAD_EXPIRED', 'UPLOAD_DELETED'),
    ApiHttpError('REQUEST_KEY_CONFLICT'),
    ApiHttpError('RESOURCE_UNAVAILABLE'),
    ApiHttpError('ORIGIN_FORBIDDEN'),
    ApiHttpError('AUTH_REQUIRED'),
    ApiHttpError('INVALID_REQUEST'),
    ApiCreatedResponse({ description: 'CSV upload confirmed' }),
  );
}

export function ApiDownloadUpload(): MethodDecorator {
  return applyDecorators(
    ApiHttpError('UPLOAD_EXPIRED', 'UPLOAD_DELETED'),
    ApiHttpError('RESOURCE_UNAVAILABLE'),
    ApiHttpError('AUTH_REQUIRED'),
    ApiOkResponse({
      description: 'CSV attachment',
      content: { 'text/csv': { schema: { type: 'string', format: 'binary' } } },
    }),
  );
}

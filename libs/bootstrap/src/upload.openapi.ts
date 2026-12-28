import type { SchemaObject } from '@nestjs/swagger';

import { maxFileBytes } from '../../shared/src/contracts/file-metadata.contract';
import { imageFormat, maxImagePixels } from '../../shared/src/contracts/image.contract';
import { nullSchema, objectSchema, timestampSchema, uuidSchema } from './openapi-schema';

export function uploadOpenApiSchema(includeExpired = false) {
  const available = objectSchema({
    can_download: { type: 'boolean', enum: [true] },
    reason: nullSchema,
  });
  const expired = objectSchema({
    can_download: { type: 'boolean', enum: [false] },
    reason: { type: 'string', enum: ['UPLOAD_EXPIRED'] },
  });
  const common: Record<string, SchemaObject> = {
    id: uuidSchema,
    original_name: { type: 'string' },
    size_bytes: { type: 'integer', minimum: 1, maximum: maxFileBytes },
    created_at: timestampSchema,
    expires_at: {
      ...timestampSchema,
      description: 'Exclusive UTC deadline. New files expire 720 hours after their own creation.',
    },
    validation: objectSchema({ state: { type: 'string', enum: ['PASSED'] }, safe_message: nullSchema }),
    state: { type: 'string', enum: includeExpired ? ['COMPLETE', 'EXPIRED'] : ['COMPLETE'] },
    availability: includeExpired ? { oneOf: [available, expired] } : available,
  };
  return {
    oneOf: [
      objectSchema({ ...common, media_kind: { type: 'string', enum: ['CSV'] }, decoded_pixels: nullSchema }),
      objectSchema({
        ...common,
        media_kind: { type: 'string', enum: ['IMAGE'] },
        image_format: { type: 'string', enum: imageFormat.options },
        width: { type: 'integer', minimum: 1 },
        height: { type: 'integer', minimum: 1 },
        decoded_pixels: { type: 'integer', minimum: 1, maximum: maxImagePixels },
      }),
    ],
  } satisfies SchemaObject;
}

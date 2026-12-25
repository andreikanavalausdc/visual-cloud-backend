import type { SchemaObject } from '@nestjs/swagger';

import { publicUserOpenApiSchema } from '../../../../../../../libs/shared/src/contracts/users.openapi';
import { sessionCapabilities, sessionFeatureFlags } from '../../constants/session-capabilities.constants';

export const sessionOpenApiSchema: SchemaObject = {
  type: 'object',
  required: ['user', 'capabilities'],
  properties: {
    user: publicUserOpenApiSchema,
    capabilities: {
      type: 'object',
      required: Object.keys(sessionCapabilities),
      properties: {
        ...Object.fromEntries(
          Object.entries(sessionFeatureFlags).map(([name, value]) => [name, { type: 'boolean', example: value }]),
        ),
        supported_input_kinds: {
          type: 'array',
          items: { type: 'string' },
          example: sessionCapabilities.supported_input_kinds,
        },
        max_image_pixels: { type: 'integer', example: sessionCapabilities.max_image_pixels },
        supported_image_formats: {
          type: 'array',
          items: { type: 'string' },
          example: sessionCapabilities.supported_image_formats,
        },
        max_upload_bytes: { type: 'integer', example: sessionCapabilities.max_upload_bytes },
        max_graph_nodes: { type: 'integer', example: sessionCapabilities.max_graph_nodes },
      },
    },
  },
};

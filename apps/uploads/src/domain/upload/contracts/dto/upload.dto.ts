import { z } from 'zod';

import { RequestError } from '../../../../../../../libs/bootstrap/src/http';

export const uploadIdDTO = z.uuid().transform((id) => id.toLowerCase());

export const createUploadDTO = z.strictObject({ upload_request_key: uploadIdDTO });
export const uploadOwnerDTO = z.strictObject({ owner_id: uploadIdDTO });
export const registerOutputDTO = z.union([
  uploadOwnerDTO.extend({ delimiter: z.enum([',', ';']).default(',') }),
  uploadOwnerDTO.extend({ image_format: z.enum(['PNG', 'JPEG']) }),
]);

export const uploadFileDTO = z.object({
  originalname: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .regex(/^[^\p{Cc}/\\]+$/u),
  buffer: z.instanceof(Buffer),
});

export function parseUploadDTO<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new RequestError('INVALID_REQUEST');
  }
  return result.data;
}

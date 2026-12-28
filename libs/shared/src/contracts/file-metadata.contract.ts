import { z } from 'zod';

import { imageFormat, maxImagePixels } from './image.contract';

export const maxFileBytes = 10 * 1024 * 1024;
export const fileMetadata = z.object({
  id: z.uuid(),
  original_name: z.string(),
  size_bytes: z.int().positive(),
  created_at: z.iso.datetime(),
  expires_at: z.iso.datetime().nullable(),
  validation: z.object({ state: z.literal('PASSED'), safe_message: z.null() }),
});
export const csvFileMetadata = fileMetadata.extend({ media_kind: z.literal('CSV'), decoded_pixels: z.null() });
export const imageFileMetadata = fileMetadata
  .extend({
    media_kind: z.literal('IMAGE'),
    image_format: imageFormat,
    width: z.int().positive(),
    height: z.int().positive(),
    decoded_pixels: z.int().positive().max(maxImagePixels),
  })
  .refine((file) => file.width * file.height === file.decoded_pixels);
// Historical snapshots can contain null, but both public response mappers supply a deadline.
export type FileMetadataRTO = (z.infer<typeof csvFileMetadata> | z.infer<typeof imageFileMetadata>) & {
  expires_at: string;
};
export interface AvailableFileRTO {
  state: 'COMPLETE';
  availability: { can_download: true; reason: null };
}

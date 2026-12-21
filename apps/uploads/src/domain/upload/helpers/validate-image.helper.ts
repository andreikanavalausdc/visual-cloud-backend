import sharp from 'sharp';

import type { ImageFormat } from '../../../../../../libs/shared/src/contracts/image.contract';
import { maxImagePixels } from '../../../../../../libs/shared/src/contracts/image.contract';
import { UploadError } from '../exceptions/upload.error';
import { decodeImage } from './image-decode-queue.helper';
import { inspectPng } from './inspect-png.helper';

const jpegHeader = Buffer.from([255, 216, 255]);

export function uploadMimeType(format: ImageFormat | null): string {
  return format === 'PNG' ? 'image/png' : format === 'JPEG' ? 'image/jpeg' : 'text/csv; charset=utf-8';
}

export async function validateImage(
  content: Buffer,
  imageFormat: ImageFormat,
): Promise<{ mediaKind: 'IMAGE'; imageFormat: ImageFormat; width: number; height: number }> {
  if (imageFormat === 'PNG') {
    const status = inspectPng(content);
    if (status === 'NOT_PNG') throw new UploadError('UNSUPPORTED_FILE_TYPE');
    if (status === 'ANIMATED') throw new UploadError('IMAGE_ANIMATION_UNSUPPORTED');
    if (status === 'INVALID') throw new UploadError('IMAGE_INVALID');
  } else if (!content.subarray(0, jpegHeader.length).equals(jpegHeader)) {
    throw new UploadError('UNSUPPORTED_FILE_TYPE');
  }
  try {
    const image = sharp(content, { limitInputPixels: maxImagePixels, failOn: 'warning' });
    const metadata = await image.metadata();
    if (metadata.format !== imageFormat.toLowerCase()) throw new UploadError('IMAGE_INVALID');
    if ((metadata.pages ?? 1) !== 1) throw new UploadError('IMAGE_ANIMATION_UNSUPPORTED');
    const { width, height } = metadata.autoOrient;
    if (width * height > maxImagePixels) throw new UploadError('IMAGE_PIXEL_LIMIT_EXCEEDED');
    // Force the complete decode. Header inspection alone accepts truncated files.
    await decodeImage(() => image.raw().toBuffer());
    return { mediaKind: 'IMAGE', imageFormat, width, height };
  } catch (error) {
    if (error instanceof UploadError) throw error;
    if (error instanceof Error && /pixel limit/i.test(error.message))
      throw new UploadError('IMAGE_PIXEL_LIMIT_EXCEEDED');
    throw new UploadError('IMAGE_INVALID', { cause: error });
  }
}

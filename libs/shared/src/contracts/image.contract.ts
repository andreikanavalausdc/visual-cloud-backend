import { z } from 'zod';

export const maxImagePixels = 20_000_000;
export const maxJpegSide = 65_500;
export const imageFormat = z.enum(['PNG', 'JPEG']);
export type ImageFormat = z.infer<typeof imageFormat>;
const dimension = z.int().min(1).max(maxImagePixels);
export const resizeParameters = z.strictObject({ max_width: dimension, max_height: dimension });
export const exportParameters = z.discriminatedUnion('format', [
  z.strictObject({ format: z.literal('PNG') }),
  z.strictObject({ format: z.literal('JPEG'), quality: z.int().min(1).max(100) }),
]);

// Round the constrained side's ratio once. All products fit safely within
// integer precision for the 20 MP input and 20,000,000 px parameter bounds.
export function resizedDimensions(
  input: { width: number; height: number },
  bounds: z.infer<typeof resizeParameters>,
): { width: number; height: number } {
  const { width, height } = input;
  const maxWidth = Math.min(width, bounds.max_width);
  const maxHeight = Math.min(height, bounds.max_height);
  if (maxWidth * height <= maxHeight * width) {
    return { width: maxWidth, height: Math.max(1, Math.round((height * maxWidth) / width)) };
  }
  return { width: Math.max(1, Math.round((width * maxHeight) / height)), height: maxHeight };
}

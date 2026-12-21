import type { ImageFormat } from '../../../../../../libs/shared/src/contracts/image.contract';
import { resizedDimensions } from '../../../../../../libs/shared/src/contracts/image.contract';
import type { Operation } from '../../run/contracts/operation.types';

export interface ImageInput {
  width: number;
  height: number;
  image_format: ImageFormat;
}
type ImageOperation = Extract<Operation, { input_kind: 'IMAGE' }>;
export function imageOutput(input: ImageInput, operation: ImageOperation): ImageInput {
  if (operation.code === 'resize') return { ...resizedDimensions(input, operation.parameters), image_format: 'PNG' };
  return { width: input.width, height: input.height, image_format: operation.parameters.format };
}

export function matchesImageOutput(input: ImageInput, operation: ImageOperation, output: Partial<ImageInput>): boolean {
  const expected = imageOutput(input, operation);
  return (
    output.image_format === expected.image_format &&
    output.width === expected.width &&
    output.height === expected.height
  );
}

// Operation identity and runtime configuration are matched separately.
export function imageSampleKey(input: ImageInput, operation: ImageOperation): string {
  const output = imageOutput(input, operation);
  const quality =
    operation.code === 'export' && operation.parameters.format === 'JPEG' ? operation.parameters.quality : null;
  return [
    input.image_format,
    input.width,
    input.height,
    output.image_format,
    output.width,
    output.height,
    quality,
  ].join('/');
}

import sharp from 'sharp';
import type { z } from 'zod';

import type { Operation } from '../../../apps/runs/src/domain/run/contracts/operation.types';
import type { Artifact, imageVerification } from './image-validation';
import { inspectArtifact } from './image-validation';
import { jpegQuantization } from './jpeg-profile';
import type { Fixture, Split } from './study-protocol';
import { sha256 } from './study-protocol';

export const imageOperations: Operation[] = [
  {
    input_kind: 'IMAGE',
    output_kind: 'IMAGE',
    code: 'resize',
    version: 1,
    parameters: { max_width: 800, max_height: 600 },
  },
  {
    input_kind: 'IMAGE',
    output_kind: 'IMAGE',
    code: 'export',
    version: 1,
    parameters: { format: 'JPEG', quality: 85 },
  },
];
const width = 800;
const height = 600;

// Independent analytic RGB reference, with asymmetric coloured blocks and ramps.
// Each target pixel covers a 2x2 or 6x6 square in the input.
function pattern(split: Split | 'PILOT', volume: 'SMALL' | 'LARGE', scale: number): Buffer {
  const data = Buffer.alloc(width * height * scale * scale * 3);
  const seed = (split === 'PILOT' ? 181 : split === 'CALIBRATION' ? 23 : 113) + (volume === 'SMALL' ? 0 : 41);
  let offset = 0;
  for (let y = 0; y < height * scale; y++) {
    const row = Math.floor(y / scale);
    for (let x = 0; x < width * scale; x++) {
      const col = Math.floor(x / scale);
      // A sharp coloured edge and subpixel contrast make shifts and nearest-neighbour visible.
      if (row >= 64 && row < 128 && col >= 64 && col < 128) {
        const edge = col < 96 ? 72 : 184;
        const texture = scale > 1 ? (x % scale < scale / 2 ? -32 : 32) : 0;
        data[offset++] = edge + texture;
        data[offset++] = 255 - edge;
        data[offset++] = 96;
        continue;
      }
      data[offset++] = (col + seed) % 256;
      data[offset++] = (row + seed * 2) % 256;
      data[offset++] = (Math.floor(col / 80) * 37 + Math.floor(row / 60) * 63 + seed) % 256;
    }
  }
  return data;
}

export async function buildImageFixture(
  split: Split,
  volume: 'SMALL' | 'LARGE',
): Promise<{ input: Buffer; expected: Buffer; definition: ImageDefinition }> {
  const scale = volume === 'SMALL' ? 2 : 6;
  const raw = { width: width * scale, height: height * scale, channels: 3 } satisfies sharp.Raw;
  const input = await sharp(pattern(split, volume, scale), { raw })
    .png()
    .toBuffer();
  if (input.length > 10485760) throw new Error('Image fixture exceeds 10 MiB');
  const expected = pattern(split, volume, 1);
  const controlJpeg = await sharp(expected, { raw: { width, height, channels: 3 } })
    .jpeg({ quality: 85, chromaSubsampling: '4:4:4' })
    .toBuffer();
  return {
    input,
    expected,
    definition: {
      id: split + '-' + volume,
      split,
      volume,
      inputSha256: sha256(input),
      expectedSha256: sha256(expected),
      image: {
        width: raw.width,
        height: raw.height,
        image_format: 'PNG',
        targetWidth: width,
        targetHeight: height,
        maxPngMae: 0.6,
        maxPngTileMae: 7,
        maxJpegMae: 1.6,
        maxJpegTileMae: 10,
        jpegTables: jpegQuantization(controlJpeg),
        sharpVersion: sharp.versions.sharp,
        vipsVersion: sharp.versions.vips,
      },
      inputBytes: [input.length],
    },
  };
}

export type ImageDefinition = Omit<Extract<Fixture, { image: unknown }>, 'uploadId'>;

// This seed is disjoint from both production study splits.
export async function buildPilotImage(volume: 'SMALL' | 'LARGE') {
  const scale = volume === 'SMALL' ? 2 : 6;
  const input = await sharp(pattern('PILOT', volume, scale), {
    raw: { width: width * scale, height: height * scale, channels: 3 },
  })
    .png()
    .toBuffer();
  return { input, expected: pattern('PILOT', volume, 1) };
}

export async function verifyImages(
  fixture: ImageDefinition,
  intermediate: Artifact,
  output: Artifact,
): Promise<z.infer<typeof imageVerification>> {
  const expected = pattern(fixture.split, fixture.volume, 1);
  if (sha256(expected) !== fixture.expectedSha256) throw new Error('Image reference differs from frozen plan');
  const {
    targetWidth: width,
    targetHeight: height,
    jpegTables,
    maxPngMae,
    maxPngTileMae,
    maxJpegMae,
    maxJpegTileMae,
  } = fixture.image;
  const base = { width, height, expected, jpegTables };
  return {
    resize: await inspectArtifact(intermediate, 'PNG', { ...base, maxMae: maxPngMae, maxTileMae: maxPngTileMae }),
    export: await inspectArtifact(output, 'JPEG', { ...base, maxMae: maxJpegMae, maxTileMae: maxJpegTileMae }),
  };
}

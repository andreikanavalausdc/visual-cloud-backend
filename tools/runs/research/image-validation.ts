import sharp from 'sharp';
import { z } from 'zod';

import { inspectPng } from '../../../apps/uploads/src/domain/upload/helpers/inspect-png.helper';
import { jpegQuantization } from './jpeg-profile';
import { sha256 } from './study-protocol';

const imageCheck = z.object({
  sha256: z.string().nullable(),
  sizeBytes: z.int().nonnegative().nullable(),
  expectedFormat: z.enum(['PNG', 'JPEG']),
  actualFormat: z.string().nullable(),
  width: z.int().nullable(),
  height: z.int().nullable(),
  alpha: z.boolean().nullable(),
  mae: z.number().nullable(),
  maxTileMae: z.number().nullable(),
  markerAligned: z.boolean().nullable(),
  jpegProfileMatches: z.boolean().nullable(),
  error: z.string().nullable(),
  passed: z.boolean(),
});
export const imageVerification = z.object({ resize: imageCheck, export: imageCheck });
export type Artifact = { bytes: Buffer } | { error: string };

interface Reference {
  width: number;
  height: number;
  expected: Buffer;
  jpegTables: string[];
  maxMae: number;
  maxTileMae: number;
}

function deviations(actual: Buffer, { expected, width, height }: Reference) {
  const tileSize = 16;
  let sum = 0;
  let maxTileMae = 0;
  for (let top = 0; top < height; top += tileSize) {
    for (let left = 0; left < width; left += tileSize) {
      let tile = 0;
      const bottom = Math.min(top + tileSize, height);
      const right = Math.min(left + tileSize, width);
      for (let y = top; y < bottom; y++) {
        for (let i = (y * width + left) * 3; i < (y * width + right) * 3; i++) {
          tile += Math.abs((actual[i] ?? 0) - (expected[i] ?? 0));
        }
      }
      sum += tile;
      maxTileMae = Math.max(maxTileMae, tile / ((bottom - top) * (right - left) * 3));
    }
  }
  return { mae: sum / actual.length, maxTileMae };
}

export async function inspectArtifact(artifact: Artifact, expectedFormat: 'PNG' | 'JPEG', reference: Reference) {
  const result: z.infer<typeof imageCheck> = {
    sha256: null,
    sizeBytes: null,
    expectedFormat,
    actualFormat: null,
    width: null,
    height: null,
    alpha: null,
    mae: null,
    maxTileMae: null,
    markerAligned: null,
    jpegProfileMatches: null,
    error: null,
    passed: false,
  };
  if ('error' in artifact) return { ...result, error: artifact.error };
  const { bytes } = artifact;
  result.sha256 = sha256(bytes);
  result.sizeBytes = bytes.length;
  try {
    const image = sharp(bytes, { limitInputPixels: 20_000_000, failOn: 'warning' });
    const meta = await image.metadata();
    result.actualFormat = meta.format?.toUpperCase() ?? null;
    result.width = meta.width;
    result.height = meta.height;
    result.alpha = meta.hasAlpha;
    if (expectedFormat === 'JPEG') {
      const tables = jpegQuantization(bytes);
      result.jpegProfileMatches =
        tables.length > 0 && tables.join('/') === reference.jpegTables.join('/') && meta.chromaSubsampling === '4:4:4';
    }
    if (
      result.actualFormat !== expectedFormat ||
      meta.width !== reference.width ||
      meta.height !== reference.height ||
      meta.hasAlpha
    ) {
      return { ...result, error: 'Unexpected format, dimensions or alpha channel' };
    }
    if (expectedFormat === 'PNG' && inspectPng(bytes) !== 'STATIC')
      return { ...result, error: 'Invalid PNG structure' };
    const actual = await image.toColourspace('srgb').raw().toBuffer();
    if (actual.length !== reference.expected.length) return { ...result, error: 'Unexpected RGB length' };
    // The asymmetric marker crosses the fixed x=96 sample boundary.
    const red = (x: number) => {
      let sum = 0;
      for (let y = 80; y < 112; y++) sum += actual[(y * reference.width + x) * 3] ?? 0;
      return sum / 32;
    };
    result.markerAligned = red(95) < 128 && red(96) > 128;
    const metrics = deviations(actual, reference);
    return {
      ...result,
      ...metrics,
      passed:
        result.markerAligned &&
        metrics.mae <= reference.maxMae &&
        metrics.maxTileMae <= reference.maxTileMae &&
        result.jpegProfileMatches !== false,
    };
  } catch (error) {
    return { ...result, error: error instanceof Error ? error.message : 'Image decoding failed' };
  }
}

import { crc32 } from 'node:zlib';

const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

// A decoder can produce every pixel before it encounters a damaged or missing IEND.
export function inspectPng(bytes: Buffer): 'NOT_PNG' | 'INVALID' | 'ANIMATED' | 'STATIC' {
  if (!bytes.subarray(0, signature.length).equals(signature)) return 'NOT_PNG';

  let hasData = false;
  let dataEnded = false;
  for (let offset = signature.length; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    const checksumOffset = offset + 8 + length;
    if (checksumOffset + 4 > bytes.length) return 'INVALID';
    const type = bytes.toString('latin1', offset + 4, offset + 8);
    if (type === 'acTL') return 'ANIMATED';
    if (crc32(bytes.subarray(offset + 4, checksumOffset)) !== bytes.readUInt32BE(checksumOffset)) return 'INVALID';

    if (offset === signature.length) {
      if (type !== 'IHDR' || length !== 13) return 'INVALID';
    } else if (type === 'IHDR') return 'INVALID';

    if (type === 'IDAT') {
      if (dataEnded) return 'INVALID';
      hasData = true;
    } else if (hasData) dataEnded = true;

    offset = checksumOffset + 4;
    if (type === 'IEND') return hasData && length === 0 && offset === bytes.length ? 'STATIC' : 'INVALID';
  }
  return 'INVALID';
}

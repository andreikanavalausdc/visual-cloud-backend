import { crc32, deflateSync } from 'node:zlib';

function chunk(name: string, data: Buffer): Buffer {
  const part = Buffer.alloc(12 + data.length);
  part.writeUInt32BE(data.length);
  part.write(name, 4);
  data.copy(part, 8);
  part.writeUInt32BE(crc32(part.subarray(4, -4)), part.length - 4);
  return part;
}

const header = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489', 'hex');
const pixels = deflateSync(Buffer.from([0, 255, 0, 0, 255]));
const data = chunk('IDAT', pixels);
const end = chunk('IEND', Buffer.alloc(0));
export const splitPng = Buffer.concat([
  header,
  chunk('IDAT', pixels.subarray(0, 4)),
  chunk('IDAT', pixels.subarray(4)),
  end,
]);

// Two complete 1x1 RGBA frames, red then blue.
function frame(sequence: number): Buffer {
  const payload = Buffer.alloc(26);
  payload.writeUInt32BE(sequence);
  payload.writeUInt32BE(1, 4);
  payload.writeUInt32BE(1, 8);
  payload.writeUInt16BE(1, 20);
  payload.writeUInt16BE(10, 22);
  return chunk('fcTL', payload);
}
export const animatedPng = Buffer.concat([
  header,
  chunk('acTL', Buffer.from([0, 0, 0, 2, 0, 0, 0, 0])),
  frame(0),
  data,
  frame(1),
  chunk('fdAT', Buffer.concat([Buffer.from([0, 0, 0, 2]), deflateSync(Buffer.from([0, 0, 0, 255, 255]))])),
  end,
]);

function corruptCrc(part: Buffer): Buffer {
  const copy = Buffer.from(part);
  copy.writeUInt32BE(0, copy.length - 4);
  return copy;
}

export const invalidPngs = [
  splitPng.subarray(0, -12),
  splitPng.subarray(0, -1),
  Buffer.concat([header, data, corruptCrc(end)]),
  Buffer.concat([header, corruptCrc(data), end]),
  Buffer.concat([header, data, corruptCrc(chunk('tEXt', Buffer.from('Title\0test'))), end]),
  Buffer.concat([header, data.subarray(0, -6), end]),
  Buffer.concat([header, Buffer.from('ffffffff49444154', 'hex'), end]),
  Buffer.concat([header, end]),
  Buffer.concat([header, data, chunk('IEND', Buffer.from([0]))]),
  Buffer.concat([splitPng, Buffer.from([0])]),
  Buffer.concat([splitPng, end]),
];

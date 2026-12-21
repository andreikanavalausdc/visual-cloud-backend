// DQT segments before the first scan describe the JPEG quantization profile.
export function jpegQuantization(bytes: Buffer): string[] {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return [];
  const tables: string[] = [];
  for (let offset = 2; offset + 4 <= bytes.length;) {
    if (bytes[offset++] !== 0xff) return [];
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === 0xda) return tables.sort();
    if (marker === undefined || offset + 2 > bytes.length) return [];
    const size = bytes.readUInt16BE(offset);
    const end = offset + size;
    if (size < 2 || end > bytes.length) return [];
    if (marker === 0xdb) {
      let table = offset + 2;
      while (table < end) {
        const precision = (bytes[table] ?? 255) >> 4;
        if (precision > 1) return [];
        const next = table + 1 + 64 * (precision + 1);
        if (next > end) return [];
        tables.push(bytes.toString('hex', table, next));
        table = next;
      }
    }
    offset = end;
  }
  return [];
}

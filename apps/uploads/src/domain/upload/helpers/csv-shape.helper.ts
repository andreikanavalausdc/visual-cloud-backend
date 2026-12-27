import { parse } from 'csv-parse/sync';

// The input has already passed upload validation. Scan logical records without
// materializing the file. Doubled quotes toggle twice, including in multiline cells.
export function csvShape(bytes: Buffer) {
  let quoted = false,
    hasData = false,
    count = 0,
    columns = 1;
  let end = 0;
  const start = bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191 ? 3 : 0;
  for (let i = start; i < bytes.length; i++) {
    const c = bytes[i];
    if (c === 34) quoted = !quoted;
    if (!quoted && c === 10) {
      if (hasData && ++count <= 129) end = i + 1;
      hasData = false;
      continue;
    }
    if (!quoted && c === 44 && !count) columns++;
    if (c !== 13) hasData = true;
  }
  if (hasData && ++count <= 129) end = bytes.length;
  let numeric = 0,
    total = 0;
  if (end > 0 && end - start <= 131072 && columns <= 256) {
    try {
      const records: string[][] = parse(bytes.subarray(start, end), {
        record_delimiter: ['\r\n', '\n'],
        skip_empty_lines: true,
      });
      for (const row of records.slice(1))
        for (const value of row) {
          total++;
          if (value.trim() !== '' && Number.isFinite(Number(value))) numeric++;
        }
    } catch {
      /* Optional feature, never reject a previously validated CSV. */
    }
  }
  return { rows: Math.max(0, count - 1), columns, numericShare: total ? Number((numeric / total).toFixed(3)) : 0 };
}

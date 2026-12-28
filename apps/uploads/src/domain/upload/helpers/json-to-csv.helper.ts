import { maxUploadBytes } from '../constants/upload.constants';
import { UploadError } from '../exceptions/upload.error';

function invalid(): never {
  throw new UploadError('INVALID_JSON');
}

function decode(content: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(content);
  } catch {
    return invalid();
  }
}

// JSON strings already pay for both enclosing quotes and an escape per literal quote.
// CSV can therefore fit in the original byte budget, even for one large quoted field.
function csvWriter(capacity: number) {
  const csv = Buffer.alloc(capacity);
  let length = 0;

  function byte(value: number) {
    if (length >= capacity) throw new UploadError('UPLOAD_TOO_LARGE');
    csv[length++] = value;
  }

  function field(value: string) {
    // Quote empty cells so a single empty value is not skipped as a blank line.
    // A literal U+FEFF in the first header must not become the CSV byte-order mark.
    if (!value || /[",\r\n]|^\uFEFF/.test(value)) {
      byte(34);
      for (const b of Buffer.from(value)) {
        if (b === 34) byte(34);
        byte(b);
      }
      byte(34);
    } else {
      const size = Buffer.byteLength(value);
      if (length + size > capacity) throw new UploadError('UPLOAD_TOO_LARGE');
      length += csv.write(value, length);
    }
  }

  function row(values: Iterable<string | undefined>) {
    let first = true;
    for (const value of values) {
      if (value === undefined) invalid();
      if (!first) byte(44);
      field(value);
      first = false;
    }
    byte(10);
  }

  return { row, finish: () => csv.subarray(0, length) };
}

export function jsonToCsv(content: Buffer): Buffer {
  if (content.length > maxUploadBytes) throw new UploadError('UPLOAD_TOO_LARGE');
  const text = decode(content);
  const csv = csvWriter(content.length);
  const columns = new Map<string, number>();
  const scalar = /true|false|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
  let pos = 0;

  function skipWhitespace() {
    while (text[pos] === ' ' || text[pos] === '\n' || text[pos] === '\r' || text[pos] === '\t') pos++;
  }

  function take(token: string): boolean {
    skipWhitespace();
    if (text[pos] !== token) return false;
    pos++;
    return true;
  }

  function string(): string {
    if (!take('"')) invalid();
    const start = pos - 1;
    while (pos < text.length && text[pos] !== '"') {
      if (text[pos] === '\\') pos++;
      pos++;
    }
    if (pos >= text.length) invalid();
    let value: unknown;
    try {
      value = JSON.parse(text.slice(start, ++pos));
    } catch {
      return invalid();
    }
    // Reject NUL (not accepted by CSV) and unpaired surrogates (lossy UTF-8 conversion).
    if (typeof value !== 'string' || value.includes('\0') || /[\uD800-\uDFFF]/u.test(value)) invalid();
    return value;
  }

  function cell(): string {
    if (!take(':')) invalid();
    skipWhitespace();
    if (text[pos] === '"') return string();
    scalar.lastIndex = pos;
    const token = scalar.exec(text)?.[0];
    if (!token || (token !== 'true' && token !== 'false' && !Number.isFinite(Number(token)))) invalid();
    pos = scalar.lastIndex;
    return token; // Preserve exact integer and decimal spellings instead of reserializing IEEE-754 values.
  }

  // Parse one flat object at a time. Parsing the array as JS objects would silently
  // collapse duplicate names, reorder integer-like names and retain every row.
  if (!take('[')) invalid();
  do {
    if (!take('{')) invalid();
    const first = columns.size === 0;
    const values: string[] = [];
    do {
      const name = string();
      if (!name) invalid();
      if (first && !columns.has(name)) columns.set(name, columns.size);
      const index = columns.get(name);
      if (index === undefined || values[index] !== undefined) invalid();
      values[index] = cell();
    } while (take(','));
    if (!take('}') || values.length !== columns.size) invalid();
    if (first) csv.row(columns.keys());
    csv.row(values);
  } while (take(','));
  if (!take(']')) invalid();
  skipWhitespace();
  if (pos !== text.length) invalid();
  return csv.finish();
}

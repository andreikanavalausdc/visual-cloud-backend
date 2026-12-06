import { CsvError, parse } from 'csv-parse/sync';

import { UploadError } from '../exceptions/upload.error';

export function validateCsv(content: Buffer, delimiter: ',' | ';' = ','): void {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(content);
  } catch (error) {
    throw new UploadError('INPUT_INVALID', { cause: error });
  }
  if (text.includes('\0')) {
    throw new UploadError('INPUT_INVALID');
  }

  let hasHeader = false;
  try {
    // Match the executor's dialect and validate without retaining every record.
    parse(text, {
      delimiter,
      record_delimiter: ['\r\n', '\n'],
      skip_empty_lines: true,
      on_record: (record: unknown) => {
        if (!hasHeader) {
          if (
            !Array.isArray(record) ||
            record.length === 0 ||
            record.some((field: unknown) => typeof field !== 'string' || field.length === 0) ||
            new Set<unknown>(record).size !== record.length
          ) {
            throw new UploadError('INPUT_INVALID');
          }
          hasHeader = true;
        }
        return null;
      },
    });
  } catch (error) {
    if (error instanceof CsvError) {
      throw new UploadError('INPUT_INVALID', { cause: error });
    }
    throw error;
  }

  if (!hasHeader) {
    throw new UploadError('INPUT_INVALID');
  }
}

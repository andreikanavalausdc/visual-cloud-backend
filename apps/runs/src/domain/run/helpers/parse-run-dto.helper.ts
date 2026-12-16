import type { z } from 'zod';

import { RequestError } from '../../../../../../libs/bootstrap/src/http';

export function parseRunDTO<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new RequestError('INVALID_REQUEST', {
      fieldErrors: parsed.error.issues.map((issue) => ({
        path: issue.path.map(String).join('.'),
        code: 'INVALID_FIELD',
        message: issue.message,
      })),
    });
  }
  return parsed.data;
}

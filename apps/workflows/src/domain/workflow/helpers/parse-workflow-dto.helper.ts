import type { z } from 'zod';

import { RequestError } from '../../../../../../libs/bootstrap/src/http';

export function parseWorkflowDTO<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new RequestError('INVALID_REQUEST', {
      fieldErrors: parsed.error.issues.map((issue) => ({
        path: issue.path.reduce<string>(
          (path, segment) =>
            typeof segment === 'number'
              ? path + '[' + segment + ']'
              : [path, String(segment)].filter(Boolean).join('.'),
          '',
        ),
        code: 'INVALID_FIELD',
        message: issue.message,
      })),
    });
  }
  return parsed.data;
}

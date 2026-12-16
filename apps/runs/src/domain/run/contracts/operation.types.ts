import { z } from 'zod';

export const csvDelimiter = z.enum([',', ';']);
export type CsvDelimiter = z.infer<typeof csvDelimiter>;

export const jsonObject = z.record(z.string(), z.json());
export const operation = z.object({
  code: z.enum(['validate', 'filter', 'transform', 'export']),
  version: z.literal(1),
  parameters: jsonObject,
});

export type Operation = z.infer<typeof operation>;

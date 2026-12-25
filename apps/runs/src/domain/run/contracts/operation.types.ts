import { z } from 'zod';

import { exportParameters, resizeParameters } from '../../../../../../libs/shared/src/contracts/image.contract';

export const csvDelimiter = z.enum([',', ';']);
export type CsvDelimiter = z.infer<typeof csvDelimiter>;
export const jsonObject = z.record(z.string(), z.json());
export const csvCode = z.enum(['validate', 'filter', 'transform', 'export']);
export const operationReference = z.object({
  input_kind: z.enum(['CSV', 'IMAGE']).optional(),
  code: z.enum([...csvCode.options, 'resize']),
  version: z.literal(1),
});
const image = { input_kind: z.literal('IMAGE'), output_kind: z.literal('IMAGE'), version: z.literal(1) };
// Older CSV snapshots and BE-11 plans omitted the two kinds.
export const operation = z.union([
  z.object({
    input_kind: z.literal('CSV').optional(),
    output_kind: z.literal('CSV').optional(),
    code: csvCode,
    version: z.literal(1),
    parameters: jsonObject,
  }),
  z.object({ ...image, code: z.literal('resize'), parameters: resizeParameters }),
  z.object({ ...image, code: z.literal('export'), parameters: exportParameters }),
]);
export type Operation = z.infer<typeof operation>;

import { z } from 'zod';

// Internal to Uploads and Runs. Do not copy these fields into public upload snapshots.
export const csvShapeSchema = z.object({
  rows: z.int().nonnegative(),
  columns: z.int().positive(),
  numericShare: z.number().min(0).max(1),
});
export type CsvShape = z.infer<typeof csvShapeSchema>;

export const csvForecastMetadata = z.object({
  matching_input_ids: z.array(z.uuid()).max(1000).optional(),
  csv_shape: csvShapeSchema.optional(),
});
export type CsvForecastMetadata = z.infer<typeof csvForecastMetadata>;

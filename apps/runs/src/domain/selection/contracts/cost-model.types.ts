import { z } from 'zod';

export const costModelVersion = z.object({
  id: z.uuid(),
  version: z.int().positive(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  rateDate: z.iso.date(),
  accountingScope: z.string().min(1),
});

export const predictedCostPattern = /^\d+\.\d{9}$/;

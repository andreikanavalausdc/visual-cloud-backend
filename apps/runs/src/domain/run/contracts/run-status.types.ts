import { z } from 'zod';

export const runPriority = z.enum(['BALANCED', 'FASTEST', 'CHEAPEST']);
export type RunPriority = z.infer<typeof runPriority>;

export const runStatus = z.enum(['ACCEPTED', 'RUNNING', 'SUCCEEDED', 'FAILED']);
export const nodeStatus = z.enum(['PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED', 'SKIPPED']);

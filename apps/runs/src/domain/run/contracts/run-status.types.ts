import { z } from 'zod';

export const runPriority = z.enum(['BALANCED', 'FASTEST', 'CHEAPEST']);
export type RunPriority = z.infer<typeof runPriority>;

export const activeRunStatuses = z.enum(['ACCEPTED', 'RUNNING']).options;
export const runStatus = z.enum([...activeRunStatuses, 'SUCCEEDED', 'FAILED', 'CANCELLED']);
export const nodeStatus = z.enum(['PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED', 'SKIPPED', 'CANCELLED']);

export function isActiveRunStatus(status: z.infer<typeof runStatus>): status is (typeof activeRunStatuses)[number] {
  return activeRunStatuses.some((active) => active === status);
}

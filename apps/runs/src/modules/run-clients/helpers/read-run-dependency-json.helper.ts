import type { z } from 'zod';

import { RunDependencyUnavailableError } from '../../../domain/run/exceptions/run.error';

export async function readJson<T>(url: string, schema: z.ZodType<T>, options: RequestInit): Promise<T | null> {
  try {
    const response = await fetch(url, { ...options, redirect: 'error' });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 404 || response.status === 410) {
        return null;
      }
      throw new Error('Unexpected upstream status ' + response.status);
    }
    const payload: unknown = await response.json();
    return schema.parse(payload);
  } catch (error) {
    throw new RunDependencyUnavailableError('A Run dependency returned an invalid response', { cause: error });
  }
}

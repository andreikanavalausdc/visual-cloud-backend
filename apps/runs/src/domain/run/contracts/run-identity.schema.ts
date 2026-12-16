import { z } from 'zod';

export const resourceId = z.uuid().transform((id) => id.toLowerCase());

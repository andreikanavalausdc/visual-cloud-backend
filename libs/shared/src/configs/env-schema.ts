import { z } from 'zod';

export const serviceToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const port = z.coerce.number().int().min(1).max(65535);
const localHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
export const httpOrigin = z.url({ protocol: /^https?$/ }).refine((value) => {
  const url = new URL(value);
  return value === url.origin && (url.protocol === 'https:' || localHosts.has(url.hostname));
}, 'Use an HTTPS origin or an HTTP loopback origin');

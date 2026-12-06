import { z } from 'zod';

import { port } from './env-schema';

export const databaseEnvironment = z.object({
  DB_HOST: z.string().trim().min(1).default('127.0.0.1'),
  DB_PORT: port.default(5432),
  DB_USERNAME: z.string().trim().min(1),
  DB_PASSWORD: z.string().min(1),
  DB_DATABASE: z.string().trim().min(1),
});

export type DatabaseEnvironment = z.infer<typeof databaseEnvironment>;

export function databaseOptions(settings: DatabaseEnvironment) {
  return {
    host: settings.DB_HOST,
    port: settings.DB_PORT,
    username: settings.DB_USERNAME,
    password: settings.DB_PASSWORD,
    database: settings.DB_DATABASE,
  };
}

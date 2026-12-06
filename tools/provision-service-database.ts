import 'reflect-metadata';

import { DataSource } from 'typeorm';
import { z } from 'zod';

import { databaseEnvironment, databaseOptions } from '../libs/shared/src/configs/database.config';

const identifier = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/);
const serviceDatabase = z.object({ name: identifier, role: identifier, password: z.string().min(1) });
const statement = z.tuple([z.object({ sql: z.string() })]);

export async function provisionServiceDatabase(service: 'WORKFLOWS' | 'UPLOADS' | 'RUNS'): Promise<void> {
  const config = databaseEnvironment.parse(process.env);
  const { name, role, password } = serviceDatabase.parse({
    name: process.env[service + '_DB_DATABASE'],
    role: process.env[service + '_DB_USERNAME'],
    password: process.env[service + '_DB_PASSWORD'],
  });
  const source = await new DataSource({
    type: 'postgres',
    ...databaseOptions(config),
    synchronize: false,
    installExtensions: false,
    connectTimeoutMS: 3000,
  }).initialize();
  const runner = source.createQueryRunner();
  try {
    await runner.query('SELECT PG_ADVISORY_LOCK(HASHTEXT($1)::bigint)', ['visual-cloud-provision-' + name]);
    const roles: unknown = await runner.query('SELECT rolname FROM pg_roles WHERE rolname = $1', [role]);
    if (z.object({ rolname: z.string() }).array().parse(roles).length === 0) {
      const sql: unknown = await runner.query(
        "SELECT FORMAT('CREATE ROLE %I LOGIN PASSWORD %L', $1::text, $2::text) AS sql",
        [role, password],
      );
      await runner.query(statement.parse(sql)[0].sql);
    }

    const databases: unknown = await runner.query(
      'SELECT PG_GET_USERBYID(datdba) AS owner FROM pg_database WHERE datname = $1',
      [name],
    );
    const [existing] = z.object({ owner: z.string() }).array().parse(databases);
    if (!existing) {
      const sql: unknown = await runner.query(
        "SELECT FORMAT('CREATE DATABASE %I OWNER %I', $1::text, $2::text) AS sql",
        [name, role],
      );
      await runner.query(statement.parse(sql)[0].sql);
    } else if (existing.owner !== role) {
      throw new Error('Configured database belongs to another role');
    }

    const sql: unknown = await runner.query(
      "SELECT FORMAT('REVOKE CONNECT ON DATABASE %I FROM PUBLIC', $1::text) AS sql",
      [name],
    );
    await runner.query(statement.parse(sql)[0].sql);
    console.log(service + ' database is ready');
  } finally {
    try {
      await runner.release();
    } finally {
      await source.destroy();
    }
  }
}

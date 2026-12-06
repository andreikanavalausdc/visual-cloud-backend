import 'reflect-metadata';

import { DataSource } from 'typeorm';
import { z } from 'zod';

import { reportStartupFailure } from '../../libs/bootstrap/src/http';
import { databaseEnvironment, databaseOptions } from '../../libs/shared/src/configs/database.config';

const identifier = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/);
const settings = databaseEnvironment.extend({
  WORKFLOWS_DB_DATABASE: identifier,
  WORKFLOWS_DB_USERNAME: identifier,
  WORKFLOWS_DB_PASSWORD: z.string().min(1),
});
const statement = z.tuple([z.object({ sql: z.string() })]);

async function provisionDatabase(): Promise<void> {
  const config = settings.parse(process.env);
  const name = config.WORKFLOWS_DB_DATABASE;
  const role = config.WORKFLOWS_DB_USERNAME;
  const source = await new DataSource({
    type: 'postgres',
    ...databaseOptions(config),
    synchronize: false,
    installExtensions: false,
    connectTimeoutMS: 3000,
  }).initialize();
  const runner = source.createQueryRunner();
  try {
    await runner.query("SELECT PG_ADVISORY_LOCK(HASHTEXT('visual-cloud-workflows-provision')::bigint)");
    const roles: unknown = await runner.query('SELECT rolname FROM pg_roles WHERE rolname = $1', [role]);
    if (z.object({ rolname: z.string() }).array().parse(roles).length === 0) {
      const sql: unknown = await runner.query(
        "SELECT FORMAT('CREATE ROLE %I LOGIN PASSWORD %L', $1::text, $2::text) AS sql",
        [role, config.WORKFLOWS_DB_PASSWORD],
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
      throw new Error('Configured Workflows database belongs to another role');
    }

    const sql: unknown = await runner.query(
      "SELECT FORMAT('REVOKE CONNECT ON DATABASE %I FROM PUBLIC', $1::text) AS sql",
      [name],
    );
    await runner.query(statement.parse(sql)[0].sql);
    console.log('Workflows database is ready');
  } finally {
    try {
      await runner.release();
    } finally {
      await source.destroy();
    }
  }
}

provisionDatabase().catch((error: unknown) => reportStartupFailure('Workflows database provisioning', error));

import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';

import { DataSource } from 'typeorm';

import uploadsDatabase from '../apps/uploads/src/configs/uploads-data-source.js';

export async function verifyUploadRetentionMigration(
  admin: DataSource,
  settings: Parameters<typeof uploadsDatabase.uploadsDataSource>[0],
) {
  const name = 'retention_' + randomBytes(6).toString('hex');
  const template = uploadsDatabase.uploadsDataSource({ ...settings, DB_DATABASE: name });
  // Cross a DST transition in a zone where 30 calendar days can differ from 720 hours.
  const options = { ...template.options, extra: { options: '-c timezone=Europe/Warsaw' } };
  const legacy = new DataSource({ ...options, migrations: Object.values(options.migrations ?? {}).slice(0, 3) });
  const current = new DataSource(options);
  const owner = randomUUID();
  const insert = (db: DataSource, filename: string, created: string, expires: string | null) =>
    db.query<unknown>(
      `INSERT INTO uploads (id, owner_id, storage_key, original_name, media_kind, size_bytes, sha256, state,
                            created_at, expires_at, upload_request_key)
       VALUES ($1,$2,$3,$4,'CSV',4,repeat('0',64),'COMPLETE',$5,$6,$7)`,
      [randomUUID(), owner, randomUUID(), filename, created, expires, randomUUID()],
    );
  await admin.query('CREATE DATABASE ' + name);
  try {
    await legacy.initialize();
    assert.equal((await legacy.runMigrations()).length, 3);
    await insert(legacy, 'old.csv', '2020-03-15T12:00:00Z', null);
    await insert(legacy, 'explicit.csv', '2020-03-15T12:00:00Z', '2020-03-18T12:00:00Z');
    await legacy.destroy();

    await current.initialize();
    assert.equal((await current.runMigrations()).length, 1);
    // Older writers may explicitly insert NULL even after the column becomes mandatory.
    await insert(current, 'compat.csv', '2020-10-15T12:00:00Z', null);
    assert.equal((await current.runMigrations()).length, 0);
    assert.deepEqual(
      await current.query<unknown>(
        `SELECT original_name, expires_at, state, expires_at <= CURRENT_TIMESTAMP AS expired
         FROM uploads WHERE owner_id = $1 ORDER BY original_name`,
        [owner],
      ),
      [
        { original_name: 'compat.csv', expires_at: new Date('2020-11-14T12:00:00Z'), state: 'COMPLETE', expired: true },
        {
          original_name: 'explicit.csv',
          expires_at: new Date('2020-03-18T12:00:00Z'),
          state: 'COMPLETE',
          expired: true,
        },
        { original_name: 'old.csv', expires_at: new Date('2020-04-14T12:00:00Z'), state: 'COMPLETE', expired: true },
      ],
    );
    await assert.rejects(current.query('UPDATE uploads SET expires_at = NULL WHERE owner_id = $1', [owner]), {
      code: '23502',
    });
  } finally {
    if (legacy.isInitialized) await legacy.destroy();
    if (current.isInitialized) await current.destroy();
    await admin.query('DROP DATABASE ' + name);
  }
}

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';

import type { DataSource } from 'typeorm';

export async function verifyWorkflowPinMigration(t: TestContext, database: DataSource) {
  await t.test('BE-14.3 migrates existing active and archived workflows and rolls back only pin metadata', async () => {
    await database.undoLastMigration();
    const owner = randomUUID();
    const active = randomUUID();
    const archived = randomUUID();
    await database.query(
      `INSERT INTO app.workflows(id,owner_id,name,created_at,archived_at) VALUES
         ($1,$3,'Active','2026-01-01',NULL), ($2,$3,'Archived','2026-01-01','2026-01-02')`,
      [active, archived, owner],
    );
    const originalRows = () =>
      database.query<unknown>(
        "SELECT to_jsonb(w) - 'is_pinned' AS workflow FROM app.workflows w WHERE owner_id = $1 ORDER BY id",
        [owner],
      );
    const readPins = () =>
      database.query<unknown>('SELECT is_pinned FROM app.workflows WHERE owner_id = $1 ORDER BY name', [owner]);
    const before = await originalRows();
    assert.equal((await database.runMigrations()).length, 1);
    const defaults = [{ is_pinned: false }, { is_pinned: false }];
    assert.deepEqual(await readPins(), defaults);
    await database.query('UPDATE app.workflows SET is_pinned=true WHERE id=$1', [active]);
    assert.deepEqual(await readPins(), [{ is_pinned: true }, { is_pinned: false }]);
    await assert.rejects(database.query('UPDATE app.workflows SET is_pinned=true WHERE id=$1', [archived]), {
      code: '23514',
    });
    await database.undoLastMigration();
    assert.deepEqual(await originalRows(), before);
    await assert.rejects(readPins(), { code: '42703' });
    assert.deepEqual(
      await database.query<unknown>(`SELECT to_regclass('app.workflows_pinned_owner_created_idx') AS idx,
        to_regprocedure('app.clear_archived_workflow_pin()') AS trigger_fn`),
      [{ idx: null, trigger_fn: null }],
    );
    assert.equal((await database.runMigrations()).length, 1);
    assert.deepEqual(await readPins(), defaults);
    assert.deepEqual(await originalRows(), before);
    await database.query('DELETE FROM app.workflows WHERE owner_id=$1', [owner]);
  });
}

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';

import type { DataSource, Logger } from 'typeorm';
import { z } from 'zod';

type Read = (path: string, session?: string) => Promise<Response>;
type Query = Record<string, string>;

const legacyItem = z.object({
  id: z.uuid(),
  name: z.string(),
  created_at: z.iso.datetime(),
  archived_at: z.iso.datetime().nullable(),
  latest_version: z.object({ id: z.uuid(), version: z.int().positive(), created_at: z.iso.datetime() }).nullable(),
});
const page = z.object({
  items: z
    .strictObject({
      ...legacyItem.shape,
      is_pinned: z.boolean(),
      input_kind: z.enum(['CSV', 'IMAGE']).nullable(),
      node_count: z.int().min(0).max(30),
      operation_codes: z.string().array(),
    })
    .array(),
  next_cursor: z.string().min(1).nullable(),
});

function path(query: Query) {
  return Object.keys(query).length ? 'workflows?' + new URLSearchParams(query).toString() : 'workflows';
}

export async function readWorkflowPage(read: Read, query: Query = {}, session?: string) {
  const response = await read(path(query), session);
  const payload: unknown = await response.json();
  assert.equal(response.status, 200, JSON.stringify(payload));
  return page.parse(payload);
}

async function seedBatch(database: DataSource, ownedId: string) {
  // The target sorts past the first page. Each decoy matches if one LIKE metacharacter is mishandled.
  const probes = ['Target 50%_\\Needle', 'Other 50X_\\Needle', 'False 50%X\\Needle', 'Slash 50%_Needle', 'Отчёт'];
  const batch = Array.from({ length: 58 }, (_, index) => ({
    id: randomUUID(),
    name: probes[index] ? 'Batch ' + probes[index] : index % 2 ? 'Batch Alpha' : 'batch alpha',
    created_at:
      index === 0
        ? '2000-01-01T00:00:00.000Z'
        : index < 4
          ? '2001-01-01T00:00:00.000123Z'
          : '2001-01-01T00:00:00.000789Z',
    node_count: 1,
  }));
  await database.query(
    `INSERT INTO app.workflows (id, owner_id, name, created_at)
     SELECT b.id, w.owner_id, b.name, b.created_at FROM app.workflows w
     CROSS JOIN jsonb_to_recordset($1::jsonb) b(id uuid, name text, created_at timestamptz)
     WHERE w.id = $2`,
    [JSON.stringify(batch), ownedId],
  );
  const ids = batch.map((item) => item.id);
  await database.query(
    'INSERT INTO app.workflow_versions (id, workflow_id, version) SELECT gen_random_uuid(), unnest($1::uuid[]), 1',
    [ids],
  );
  await database.query(
    `INSERT INTO app.workflow_nodes
       (id, workflow_version_id, ordinal, title, operation_version_id, parameters, position_x, position_y)
     SELECT gen_random_uuid(), v.id, 0, 'Export', o.id, '{"delimiter":","}', 0, 0
     FROM app.workflow_versions v CROSS JOIN app.operation_versions o
     WHERE v.workflow_id = ANY($1) AND o.input_kind = 'CSV' AND o.code = 'export' AND o.version = 1`,
    [ids],
  );
  await database.query(
    'UPDATE app.workflow_versions SET published_at = CLOCK_TIMESTAMP() WHERE workflow_id = ANY($1)',
    [ids],
  );
  return batch;
}

export async function verifyWorkflowPagination(
  t: TestContext,
  database: DataSource,
  logger: Logger,
  read: Read,
  otherCookie: string,
  ownedId: string,
  save: (path: string, body: object) => Promise<Response>,
) {
  const existing = await readWorkflowPage(read);
  assert.equal((await read('workflows?sort=bad', '')).status, 401);
  const batch = await seedBatch(database, ownedId);
  const all = [...existing.items, ...batch];
  const target = batch[0];
  assert.ok(target);
  const queries = t.mock.method(logger, 'logQuery');
  const match = await readWorkflowPage(read, { q: '  50%_\\nEeDle  ' });
  assert.deepEqual(
    match.items.map((row) => row.id),
    [target.id],
  );
  assert.equal(match.next_cursor, null);
  const singleCount = queries.mock.callCount();
  assert.ok(singleCount > 0 && singleCount <= 2, 'single item SQL count: ' + singleCount);
  queries.mock.resetCalls();
  const legacy = await readWorkflowPage(read);
  const fullCount = queries.mock.callCount();
  assert.ok(fullCount > 0 && fullCount <= 2, 'full page SQL count: ' + fullCount);
  queries.mock.restore();
  t.diagnostic(`Workflows SQL queries for 1 item = ${singleCount}, for 50 items = ${fullCount}`);
  assert.equal(legacy.items.length, 50);
  const cursor = z.uuid().parse(legacy.next_cursor);
  assert.equal(cursor, legacy.items.at(-1)?.id);
  assert.deepEqual(await readWorkflowPage(read, { cursor }, otherCookie), { items: [], next_cursor: null });
  assert.deepEqual(
    (await readWorkflowPage(read, { q: 'ОТЧЁТ' })).items.map((item) => item.name),
    ['Batch Отчёт'],
  );
  assert.ok(!legacy.items.some((row) => row.id === target.id));
  const last = await readWorkflowPage(read, { cursor });
  assert.equal(last.next_cursor, null);
  assert.equal(last.items.at(-1)?.id, target.id);
  assert.deepEqual(
    legacyItem
      .array()
      .parse([...legacy.items, ...last.items])
      .map((row) => row.id),
    ordered('created_desc'),
  );
  assert.deepEqual((await readWorkflowPage(read, { q: '   ' })).items, legacy.items);
  assert.deepEqual(await readWorkflowPage(read, { q: 'Batch' }, otherCookie), { items: [], next_cursor: null });

  function ordered(sort: string) {
    const direction = sort.endsWith('_asc') ? 1 : -1;
    return [...all]
      .sort((a, b) => {
        const key = (item: typeof a) =>
          sort.startsWith('steps')
            ? item.node_count
            : sort.startsWith('name')
              ? item.name.toLowerCase()
              : item.created_at;
        const x = key(a);
        const y = key(b);
        const result = x < y ? -1 : x > y ? 1 : a.id.localeCompare(b.id);
        return direction * result;
      })
      .map((row) => row.id);
  }
  const sorts = ['created_asc', 'created_desc', 'name_asc', 'name_desc', 'steps_asc', 'steps_desc'];
  for (const sort of sorts) {
    const first = await readWorkflowPage(read, { sort });
    assert.equal(first.items.length, 50);
    assert.ok(first.next_cursor);
    const second = await readWorkflowPage(read, { sort, cursor: first.next_cursor });
    assert.equal(second.next_cursor, null);
    assert.deepEqual(
      [...first.items, ...second.items].map((row) => row.id),
      ordered(sort),
      sort,
    );
  }

  const filter = { q: 'Batch', sort: 'name_asc' };
  const searched = await readWorkflowPage(read, { q: '  Batch ' });
  assert.ok(searched.next_cursor);
  const more = await readWorkflowPage(read, { q: 'Batch', cursor: searched.next_cursor });
  assert.equal(more.items.length, 8);
  assert.equal(more.items.at(-1)?.id, target.id);
  assert.equal(more.next_cursor, null);
  const filtered = await readWorkflowPage(read, filter);
  assert.equal(filtered.items.length, 50);
  assert.ok(filtered.next_cursor);
  const next = { ...filter, cursor: filtered.next_cursor };
  const remainder = await readWorkflowPage(read, next);
  assert.equal(remainder.next_cursor, null);
  const batchIds = new Set<string>(batch.map((row) => row.id));
  assert.deepEqual(
    [...filtered.items, ...remainder.items].map((row) => row.id),
    ordered(filter.sort).filter((id) => batchIds.has(id)),
  );

  async function invalid(query: Query, session?: string) {
    const response = await read(path(query), session);
    assert.equal(response.status, 400, path(query));
    z.object({ error: z.object({ code: z.literal('INVALID_REQUEST') }) }).parse(await response.json());
  }
  await invalid({ sort: 'name' });
  for (const repeat of ['q=a&q=b', 'sort=name_asc&sort=name_desc', 'cursor=' + cursor + '&cursor=' + cursor]) {
    assert.equal((await read('workflows?' + repeat)).status, 400);
  }
  await invalid({ q: '\0' });
  await invalid({ q: 'x'.repeat(121) });
  await invalid({ cursor: 'not-a-uuid' });
  await invalid({ ...next, cursor: 'malformed' });
  await invalid({ ...next, cursor: next.cursor + '=' });
  await invalid({ ...next, q: 'Photos' });
  await invalid({ ...next, sort: 'name_desc' });
  await invalid({ ...next, cursor });
  await invalid({ cursor: next.cursor });
  await invalid(next, otherCookie);

  await t.test('BE-14.3 pins beyond page one have independent pagination, filters and cursors', async (context) => {
    const pinned = { pinned_only: 'true' };
    assert.deepEqual(await readWorkflowPage(read, { pinned_only: 'false' }), legacy);
    const pin = await save('workflows/' + target.id + '/pin', { is_pinned: true });
    assert.equal(pin.status, 200);
    assert.deepEqual(await pin.json(), { id: target.id, is_pinned: true });
    const expected = { ...last.items.at(-1), is_pinned: true };
    assert.deepEqual(await readWorkflowPage(read, pinned), { items: [expected], next_cursor: null });
    assert.deepEqual((await readWorkflowPage(read, { cursor })).items.at(-1), expected);
    assert.deepEqual(await readWorkflowPage(read), legacy);

    // Populate one more page without issuing fifty extra HTTP requests.
    const extra = batch.slice(1, 51).map((w) => w.id);
    await database.query('UPDATE app.workflows SET is_pinned = true WHERE id = ANY($1::uuid[])', [extra]);
    const pinnedIds = new Set<string>([target.id, ...extra]);
    const trace = context.mock.method(logger, 'logQuery');
    const pageOne = await readWorkflowPage(read, pinned);
    const count = trace.mock.callCount();
    trace.mock.restore();
    assert.ok(count > 0 && count <= 2, 'pinned page SQL count: ' + count);
    assert.equal(pageOne.items.length, 50);
    assert.ok(pageOne.next_cursor);
    assert.deepEqual(await readWorkflowPage(read, { ...pinned, cursor: pageOne.next_cursor }), {
      items: [expected],
      next_cursor: null,
    });
    await invalid({ ...pinned, cursor });
    await invalid({ ...next, ...pinned });
    await invalid({ sort: 'created_desc', cursor: pageOne.next_cursor });
    await invalid({ ...pinned, cursor: pageOne.next_cursor }, otherCookie);
    await invalid({ ...pinned, cursor: pageOne.next_cursor, q: 'Batch' });
    await invalid({ pinned_only: '1' });
    assert.equal((await read('workflows?pinned_only=true&pinned_only=false')).status, 400);
    assert.deepEqual(await readWorkflowPage(read, { ...pinned, q: 'target' }), {
      items: [expected],
      next_cursor: null,
    });
    for (const sort of sorts) {
      const query = { ...pinned, sort, q: 'Batch' };
      const first = await readWorkflowPage(read, query);
      assert.ok(first.next_cursor);
      const second = await readWorkflowPage(read, { ...query, cursor: first.next_cursor });
      assert.equal(second.next_cursor, null);
      const rows = [...first.items, ...second.items];
      assert.ok(rows.every((item) => item.is_pinned));
      assert.deepEqual(
        rows.map((item) => item.id),
        ordered(sort).filter((id) => pinnedIds.has(id)),
        sort,
      );
    }
  });

  await t.test('BE-14.4 archive and library cursors are not interchangeable', async () => {
    const archive = { archived_only: 'true' };
    await invalid({ archived_only: 'yes' });
    await invalid({ ...archive, pinned_only: 'true' });
    await invalid({ ...archive, cursor });
    await invalid({ ...next, ...archive });
    assert.equal((await read('workflows?archived_only=true&archived_only=false')).status, 400);
    await database.query('UPDATE app.workflows SET archived_at = clock_timestamp() WHERE id = ANY($1::uuid[])', [
      [...batchIds],
    ]);
    assert.equal((await readWorkflowPage(read, { q: 'Batch', archived_only: 'false' })).items.length, 0);
    assert.equal((await readWorkflowPage(read, { pinned_only: 'true' })).items.length, 0);
    for (const sort of sorts) {
      const query = { ...archive, q: 'Batch', sort };
      const first = await readWorkflowPage(read, query);
      assert.ok(first.next_cursor);
      const second = await readWorkflowPage(read, { ...query, cursor: first.next_cursor });
      assert.equal(second.next_cursor, null);
      const rows = [...first.items, ...second.items];
      assert.ok(rows.every((item) => item.archived_at && !item.is_pinned));
      assert.deepEqual(
        rows.map((row) => row.id),
        ordered(sort).filter((id) => batchIds.has(id)),
        sort,
      );
      await invalid({ sort, q: query.q, cursor: first.next_cursor });
      await invalid({ ...query, cursor: first.next_cursor }, otherCookie);
    }
  });
}

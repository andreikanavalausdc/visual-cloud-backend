import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import type { DataSource } from 'typeorm';
import { z } from 'zod';

interface HistoryCase {
  read: (path: string, session?: string) => Promise<Response>;
  database: DataSource;
  ownerId: string;
  otherCookie: string;
  workflowId: string;
  versionId: string;
  inputId: string;
}

export const historyPage = z.strictObject({
  items: z
    .strictObject({
      run_id: z.uuid(),
      workflow_version_id: z.uuid(),
      workflow_version: z.int().positive(),
      priority: z.string(),
      status: z.string(),
      accepted_at: z.iso.datetime(),
      started_at: z.iso.datetime().nullable(),
      finished_at: z.iso.datetime().nullable(),
      steps: z
        .strictObject({
          node_id: z.uuid(),
          operation: z.string(),
          status: z.string(),
          selected_environment: z.enum(['WORKER', 'LAMBDA', 'FARGATE']).nullable(),
        })
        .array(),
      failure: z
        .strictObject({
          node_id: z.uuid().nullable(),
          operation: z.string().nullable(),
          category: z.string(),
          code: z.string(),
          safe_message: z.string().min(1),
        })
        .nullable(),
    })
    .array()
    .max(50),
  next_cursor: z.uuid().nullable(),
});

export async function verifyRunHistory({
  read,
  database,
  ownerId,
  otherCookie,
  workflowId,
  versionId,
  inputId,
}: HistoryCase) {
  const path = 'runs?workflow_id=' + workflowId;
  const sentinel = 'PRIVATE_HISTORY_FIXTURE';
  async function load(cursor?: string) {
    const response = await read(cursor ? path + '&cursor=' + cursor : path);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const body = await response.text();
    assert.ok(!body.includes(sentinel));
    assert.doesNotMatch(body, /"(owner_id|input_upload_id|request_key|workflow_snapshot|input_snapshot|parameters)"/);
    return historyPage.parse(JSON.parse(body));
  }

  async function denied(url: string, status: number, code: string, session?: string) {
    const result = await read(url, session);
    assert.equal(result.status, status);
    const body = await result.text();
    assert.ok(!body.includes(sentinel));
    assert.equal(z.object({ error: z.object({ code: z.string() }) }).parse(JSON.parse(body)).error.code, code);
  }

  const original: unknown = await database.query(
    `SELECT id FROM app.runs WHERE owner_id = $1 AND workflow_snapshot->>'id' = $2
     ORDER BY accepted_at DESC, id DESC`,
    [ownerId, workflowId],
  );
  const previous = z.object({ id: z.uuid() }).array().parse(original);
  const inserted: string[] = [];

  async function seed(ids: string[], instant: string, owner = ownerId, workflow = workflowId) {
    // Include a legacy failure without a node and deliberately untrusted diagnostic text.
    await database.query(
      `INSERT INTO app.runs
         (id, owner_id, workflow_version_id, input_upload_id, request_key, priority, workflow_snapshot,
          input_snapshot, status, accepted_at, finished_at, error_code, safe_error_message)
       SELECT id, $2, $3, $4, gen_random_uuid(), 'BALANCED', $5::jsonb, $6::jsonb, 'FAILED', $7, $7, $8, $9
       FROM unnest($1::uuid[]) AS batch(id)`,
      [
        ids,
        owner,
        versionId,
        inputId,
        { id: workflow, name: sentinel, version: { id: versionId, version: 1 } },
        { payload: sentinel },
        instant,
        'INTERNAL_' + sentinel,
        'Trace: ' + sentinel,
      ],
    );
    inserted.push(...ids);
  }

  // Two runs straddle the page boundary with equal times. All 52 share a millisecond.
  const ids = Array.from({ length: 52 }, () => randomUUID()).sort();
  const newer = ids.slice(0, 49);
  const tied = ids.slice(49, 51);
  const older = ids.slice(51);
  const foreign = randomUUID();
  const unrelated = randomUUID();
  const concurrent = randomUUID();
  try {
    await seed(newer, '2099-01-01T00:00:00.000789Z');
    await seed(tied, '2099-01-01T00:00:00.000456Z');
    await seed(older, '2099-01-01T00:00:00.000123Z');
    await seed([foreign], '2099-01-02T00:00:00Z', randomUUID());
    await seed([unrelated], '2099-01-02T00:00:00Z', ownerId, randomUUID());
    await denied(path, 401, 'AUTH_REQUIRED', '');
    await denied(path, 404, 'RESOURCE_UNAVAILABLE', otherCookie);
    await denied('runs?workflow_id=' + randomUUID(), 404, 'RESOURCE_UNAVAILABLE');
    for (const url of [
      'runs',
      'runs?workflow_id=invalid',
      path + '&workflow_id=' + workflowId,
      path + '&owner_id=' + ownerId,
      path + '&cursor=invalid',
      path + '&cursor=' + randomUUID(),
      path + '&cursor=' + foreign,
      path + '&cursor=' + unrelated,
    ]) {
      await denied(url, 400, 'INVALID_REQUEST');
    }

    const first = await load();
    assert.equal(first.items.length, 50);
    assert.equal(first.next_cursor, first.items.at(-1)?.run_id);
    assert.ok(first.next_cursor);
    for (const row of first.items) {
      assert.equal(row.status, 'FAILED');
      z.strictObject({
        node_id: z.null(),
        operation: z.null(),
        category: z.literal('UNKNOWN'),
        code: z.literal('RUN_FAILED'),
        safe_message: z.string().min(1),
      }).parse(row.failure);
    }

    const expected = [...newer.reverse(), ...tied.reverse(), ...older, ...previous.map((row) => row.id)];
    await seed([concurrent], '2099-01-03T00:00:00Z');
    assert.equal((await load()).items[0]?.run_id, concurrent);
    const seen = first.items.map((row) => row.run_id);
    let cursor: string | null = first.next_cursor;
    while (cursor) {
      const next = await load(cursor);
      assert.ok(next.items.length > 0);
      seen.push(...next.items.map((row) => row.run_id));
      assert.ok(seen.length <= expected.length);
      if (next.next_cursor) assert.equal(next.next_cursor, seen.at(-1));
      cursor = next.next_cursor;
    }
    assert.deepEqual(seen, expected);
  } finally {
    await database.query('DELETE FROM app.runs WHERE id = ANY($1::uuid[])', [inserted]);
  }
}

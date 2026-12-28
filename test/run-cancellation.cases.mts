import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { Server } from 'node:net';
import { resolve } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';

import type { DataSource } from 'typeorm';
import { z } from 'zod';

import runsApp from '../apps/runs/src/app.module.js';
import type { RunsEnvironment } from '../apps/runs/src/configs/schema.config.js';
import delivery from '../apps/runs/src/domain/run/services/run-delivery.service.js';
import uploads from '../apps/runs/src/modules/run-clients/services/uploads.client.js';
import { assertResponse, readOpenApi, responseSchema } from './openapi-response.mjs';

const snapshot = z.object({
  revision: z.int(),
  run: z.object({
    id: z.uuid(),
    status: z.string(),
    accepted_at: z.iso.datetime(),
    started_at: z.iso.datetime().nullable(),
    cancel_requested_at: z.iso.datetime().nullable(),
    finished_at: z.iso.datetime().nullable(),
  }),
  workflow: z.object({ id: z.uuid(), version: z.object({ version: z.int() }) }),
  nodes: z.array(z.object({ node_id: z.uuid(), status: z.string() })),
  capabilities: z.object({ can_cancel: z.boolean() }),
  intermediate_files: z.array(z.object({ upload: z.object({ id: z.uuid() }) })),
  results: z.array(z.unknown()),
  measurements: z.object({ end_to_end_ms: z.number() }).nullable(),
});
const requested = z.strictObject({
  run_id: z.uuid(),
  status: z.enum(['ACCEPTED', 'RUNNING']),
  cancel_requested_at: z.iso.datetime(),
});

interface Inputs {
  settings: RunsEnvironment;
  source: DataSource;
  cookie: string;
  otherCookie: string;
  versionId: string;
  inputId: string;
  invalidId: string;
}
async function listen(server: Server) {
  await new Promise<void>((ready, reject) => server.once('error', reject).listen(0, '127.0.0.1', ready));
  return 'http://127.0.0.1:' + z.object({ port: z.number() }).parse(server.address()).port;
}

export async function verifyRunCancellation(
  t: TestContext,
  { settings, source, cookie, otherCookie, versionId, inputId, invalidId }: Inputs,
) {
  let executorOrigin = '';
  let origin = '';
  let dispatches = 0;
  let probes = 0;
  let pausedAt: 'probe' | 'result' | 'lost' | undefined;
  let pausedStep = 0;
  let held = checkpoint();
  let release = checkpoint();
  let lastAttempt = '';
  // Relay real executor traffic and pause a specific checkpoint or already-committed result.
  const bridge = createServer((req, res) => {
    async function forward() {
      const path = req.url ?? '';
      const probe = path.endsWith('/cancellation');
      let body = '';
      req.setEncoding('utf8');
      for await (const chunk of req) body += String(chunk);
      if (!probe) {
        dispatches++;
        probes = 0;
        lastAttempt = z
          .object({ cancellation: z.literal(true), job: z.object({ attempt_id: z.uuid() }) })
          .parse(JSON.parse(body)).job.attempt_id;
      }
      if (probe && ++probes === 2 && pausedAt === 'probe' && dispatches === pausedStep) {
        held.resolve();
        await release.promise;
      }
      const upstream = await fetch((probe ? origin : executorOrigin) + path, {
        method: 'POST',
        headers: { Authorization: req.headers.authorization ?? '', 'Content-Type': 'application/json' },
        body,
      });
      const payload = await upstream.text();
      if (!probe && (pausedAt === 'result' || pausedAt === 'lost') && dispatches === pausedStep) {
        held.resolve();
        await release.promise;
        if (pausedAt === 'lost') {
          res.writeHead(503).end();
          return;
        }
      }
      res.writeHead(upstream.status, { 'Content-Type': 'application/json' }).end(payload);
    }
    forward().catch(() => res.writeHead(503).end());
  });
  const local = await listen(bridge);
  const adapter: unknown = createRequire(import.meta.url)(
    resolve(process.env.BE06_EXECUTOR_DIST ?? '../visual-cloud-executors/dist', 'local-adapter.js'),
  );
  assert.ok(
    adapter &&
      typeof adapter === 'object' &&
      'createLocalAdapter' in adapter &&
      typeof adapter.createLocalAdapter === 'function',
  );
  const executor: unknown = Reflect.apply(adapter.createLocalAdapter, undefined, [
    { ...settings, RUNS_ORIGIN: local, LOCAL_EXECUTOR_PORT: 3005 },
  ]);
  assert.ok(executor instanceof Server);
  executorOrigin = await listen(executor);
  const awsToken = randomBytes(32).toString('base64url');
  async function start(enabled: boolean) {
    const app = await runsApp.createRunsApp({
      ...settings,
      LOCAL_EXECUTOR_ORIGIN: local,
      AWS_EXECUTOR_TOKEN: awsToken,
      RUNS_CANCELLATION: enabled ? 'true' : 'false',
    });
    await app.listen(0, '127.0.0.1');
    origin = await app.getUrl();
    return app;
  }
  let app = await start(true);
  t.after(async () => {
    release.resolve();
    await app.close();
    await Promise.all([bridge, executor].map((server) => new Promise<void>((done) => server.close(() => done()))));
  });
  const headers = { Cookie: cookie, Origin: settings.APP_ORIGIN, 'Content-Type': 'application/json' };
  const route = (id: string) => origin + '/api/v1/runs/' + id;
  const read = async (id: string) => snapshot.parse(await (await fetch(route(id), { headers })).json());
  async function checkHistory({ run, workflow, nodes }: z.infer<typeof snapshot>, attemptedSteps: number) {
    const response = await fetch(origin + '/api/v1/runs?workflow_id=' + workflow.id, { headers });
    assert.equal(response.status, 200);
    const { items } = z.object({ items: z.looseObject({ run_id: z.uuid() }).array() }).parse(await response.json());
    // Selection happens before dispatch, including for a run cancelled while queued.
    const rows: unknown = await source.query(
      `SELECT n.node_id, a.runtime_environment FROM app.task_attempts a
       JOIN app.node_executions n ON n.id = a.execution_id WHERE n.run_id = $1`,
      [run.id],
    );
    const attempts = z
      .object({ node_id: z.uuid(), runtime_environment: z.enum(['WORKER', 'LAMBDA', 'FARGATE']) })
      .array()
      .length(attemptedSteps)
      .parse(rows);
    const environments = new Map(attempts.map((a) => [a.node_id, a.runtime_environment]));
    assert.deepEqual(
      items.find((item) => item.run_id === run.id),
      {
        run_id: run.id,
        workflow_version_id: versionId,
        workflow_version: workflow.version.version,
        priority: 'BALANCED',
        status: run.status,
        accepted_at: run.accepted_at,
        started_at: run.started_at,
        finished_at: run.finished_at,
        steps: nodes.map((node, index) => ({
          ...node,
          operation: ['validate', 'filter', 'transform', 'export'][index],
          selected_environment: environments.get(node.node_id) ?? null,
        })),
        failure: null,
      },
    );
  }
  const cancel = (id: string, overrides: Record<string, string> = {}, body?: object) =>
    fetch(route(id) + '/cancel', { method: 'POST', headers: { ...headers, ...overrides }, body: JSON.stringify(body) });
  async function launch(upload = inputId) {
    const key = randomUUID();
    const response = await fetch(origin + '/api/v1/runs', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        request_key: key,
        workflow_version_id: versionId,
        input_upload_id: upload,
        priority: 'BALANCED',
      }),
    });
    assert.equal(response.status, 201);
    return { id: z.object({ run_id: z.uuid() }).parse(await response.json()).run_id, key };
  }
  const paths = await readOpenApi(origin);
  const command = '/api/v1/runs/{id}/cancel';
  async function ask(id: string) {
    const response = await cancel(id);
    assert.equal(response.status, 202);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const body: unknown = await response.json();
    assertResponse(responseSchema(paths, command, 'post', 202), body);
    return requested.parse(body);
  }
  async function terminal(id: string) {
    const deadline = Date.now() + 7000;
    while (Date.now() < deadline) {
      const result = await read(id);
      if (result.run.finished_at) {
        assert.equal(result.capabilities.can_cancel, false);
        const repeat = await cancel(id, {}, {});
        assert.equal(repeat.status, 200);
        const body: unknown = await repeat.json();
        assertResponse(responseSchema(paths, command, 'post', 200), body);
        assert.deepEqual(snapshot.parse(body), result);
        return result;
      }
      await wait(35);
    }
    throw new Error('No terminal snapshot after cancellation');
  }
  await app.get(delivery.RunDeliveryService).onModuleDestroy();
  const queued = await launch();
  await t.test('BE-14.10 owner-only idempotent request survives a restart and prevents first dispatch', async () => {
    const before = await read(queued.id);
    assert.equal(before.capabilities.can_cancel, true);
    assert.equal(before.run.cancel_requested_at, null);
    assert.equal((await cancel(queued.id, { Cookie: '' })).status, 401);
    assert.equal((await cancel(queued.id, { Cookie: otherCookie })).status, 404);
    assert.equal((await cancel(randomUUID())).status, 404);
    assert.equal((await cancel(queued.id, { Origin: 'https://other.example.test' })).status, 403);
    assert.equal((await cancel(queued.id, {}, { owner_id: randomUUID() })).status, 400);
    const [first, again] = await Promise.all([ask(queued.id), ask(queued.id)]);
    assert.deepEqual(first, again);
    assert.equal(first.status, 'ACCEPTED');
    const during = await read(queued.id);
    assert.equal(during.revision, before.revision + 1);
    assert.equal(during.run.cancel_requested_at, first.cancel_requested_at);
    assert.equal(during.capabilities.can_cancel, false);
    await checkHistory(during, 1);
    await app.close();
    app = await start(true);
    const done = await terminal(queued.id);
    assert.equal(done.run.status, 'CANCELLED');
    assert.equal(done.revision, during.revision + 1);
    assert.ok(done.nodes.every((n) => n.status === 'SKIPPED'));
    assert.equal(dispatches, 0);
    await checkHistory(done, 1);
    const recovered = await fetch(
      origin + '/api/v1/workflow-versions/' + versionId + '/runs/by-request/' + queued.key,
      { headers },
    );
    assert.equal(z.object({ status: z.string() }).parse(await recovered.json()).status, 'CANCELLED');
    const replay = await fetch(route(queued.id) + '/events', {
      headers: { ...headers, 'Last-Event-ID': String(before.revision) },
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(replay.status, 200);
    const reader = replay.body?.pipeThrough(new TextDecoderStream()).getReader();
    assert.ok(reader);
    let frames = '';
    try {
      while (
        !frames.includes('id: ' + done.revision + '\n') ||
        frames.split('data: ').length < 3 ||
        !frames.endsWith('\n\n')
      ) {
        const part = await reader.read();
        assert.ok(!part.done);
        frames += part.value;
      }
      const events = frames
        .split('\n')
        .filter((line) => line.startsWith('data: '))
        .map((line) => snapshot.parse(JSON.parse(line.slice(6))));
      assert.deepEqual(events, [during, done]);
    } finally {
      await reader.cancel();
    }
  });

  async function race(phase: 'probe' | 'result' | 'lost', step: number, upload = inputId) {
    const previous = dispatches;
    pausedStep = previous + step;
    pausedAt = phase;
    held = checkpoint();
    release = checkpoint();
    const { id } = await launch(upload);
    try {
      await Promise.race([
        held.promise,
        wait(5000, undefined, { ref: false }).then(() => {
          throw new Error('Checkpoint not reached');
        }),
      ]);
      const before = await read(id);
      assert.equal(before.run.status, 'RUNNING');
      assert.ok(before.capabilities.can_cancel);
      const ack = await ask(id);
      assert.deepEqual(await ask(id), ack);
      const during = await read(id);
      assert.equal(during.run.status, 'RUNNING');
      assert.equal(during.revision, before.revision + 1);
      assert.equal(during.run.cancel_requested_at, ack.cancel_requested_at);
      assert.equal(during.capabilities.can_cancel, false);
      if (phase === 'probe' && step === 2) await checkHistory(during, step);
      const probe = await fetch(origin + '/internal/v1/attempts/' + lastAttempt + '/cancellation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ environment: 'LOCAL' }),
      });
      assert.equal(probe.status, 401);
    } finally {
      release.resolve();
    }
    const done = await terminal(id);
    assert.equal(dispatches - previous, step);
    assert.ok(done.measurements);
    return done;
  }
  await t.test(
    'BE-14.10 executor confirms an active cancellation, retaining committed intermediate files',
    async () => {
      const done = await race('probe', 2);
      assert.deepEqual(
        done.nodes.map((n) => n.status),
        ['SUCCEEDED', 'CANCELLED', 'SKIPPED', 'SKIPPED'],
      );
      assert.equal(done.run.status, 'CANCELLED');
      assert.equal(done.intermediate_files.length, 1);
      assert.equal(done.results.length, 0);
      await checkHistory(done, 2);
      const detail = await fetch(route(done.run.id) + '/nodes/' + done.nodes[1]?.node_id, { headers });
      assert.equal(detail.status, 200);
      const attempt = z
        .object({ attempts: z.array(z.object({ status: z.literal('CANCELLED'), output: z.null() })).length(1) })
        .safeParse(await detail.json());
      assert.ok(attempt.success);
      assert.deepEqual(await source.query('SELECT 1 FROM app.run_outbox WHERE delivered_at IS NULL'), []);
    },
  );
  await t.test('BE-14.10 first delivery can confirm cancellation during an Uploads outage', async (caseTest) => {
    const lookup = caseTest.mock.method(app.get(uploads.UploadsClient), 'readAttemptOutput', () =>
      Promise.reject(new Error('Uploads unavailable')),
    );
    const done = await race('probe', 1);
    assert.equal(done.run.status, 'CANCELLED');
    assert.equal(lookup.mock.callCount(), 0);
  });
  await t.test('BE-14.10 lost response recovers the published file without starting the next node', async () => {
    const done = await race('lost', 1);
    assert.equal(done.run.status, 'CANCELLED');
    assert.equal(done.intermediate_files.length, 1);
    assert.deepEqual(
      done.nodes.map((n) => n.status),
      ['SUCCEEDED', 'SKIPPED', 'SKIPPED', 'SKIPPED'],
    );
  });
  await t.test('BE-14.10 underlying execution failure wins over a late request', async () => {
    const done = await race('result', 1, invalidId);
    assert.equal(done.run.status, 'FAILED');
    assert.equal(done.nodes[0]?.status, 'FAILED');
  });
  const winner = await race('result', 4);
  assert.equal(winner.run.status, 'SUCCEEDED');
  assert.equal(winner.results.length, 1);
  assert.equal(winner.intermediate_files.length, 3);
  await app.close();
  app = await start(false);
  assert.equal((await cancel(winner.run.id)).status, 200);
  await app.get(delivery.RunDeliveryService).onModuleDestroy();
  return { templateRunId: winner.run.id, origin, awsToken };
}

function checkpoint() {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((ready) => {
    resolve = ready;
  });
  return { promise, resolve };
}

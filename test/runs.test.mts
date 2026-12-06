import 'reflect-metadata';

import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, Server } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';

import { DataSource } from 'typeorm';
import { z } from 'zod';

import runsApp from '../apps/runs/src/app.module.js';
import runsDatabase from '../apps/runs/src/configs/runs-data-source.js';
import runTypes from '../apps/runs/src/domain/run/contracts/run.types.js';
import runsRepository from '../apps/runs/src/domain/run/repositories/runs.repository.js';
import uploadsApp from '../apps/uploads/src/app.module.js';
import uploadsDatabase from '../apps/uploads/src/configs/uploads-data-source.js';
import workflowsApp from '../apps/workflows/src/app.module.js';
import workflowsDatabase from '../apps/workflows/src/configs/workflows-data-source.js';
import databaseConfig from '../libs/shared/src/configs/database.config.js';

const { uploadSnapshot } = runTypes;
const acceptedRun = z.object({ run_id: z.uuid(), workflow_version_id: z.uuid() });
const fileReference = z.object({ upload: z.object({ id: z.uuid() }), source_attempt_id: z.uuid() });
const snapshot = z.object({
  revision: z.int(),
  run: z.object({
    status: z.string(),
    error_code: z.string().nullable(),
    safe_error_message: z.string().nullable(),
    started_at: z.iso.datetime().nullable(),
    finished_at: z.iso.datetime().nullable(),
  }),
  workflow: runTypes.workflowSnapshot,
  nodes: z.array(
    z.object({
      status: z.string(),
      current_attempt: z.int().nullable(),
      retry: z.object({ scheduled: z.literal(true), next_at: z.iso.datetime() }).nullable(),
    }),
  ),
  results: fileReference.array(),
  intermediate_files: fileReference.array(),
});

async function json<T>(response: Response, status: number, schema: z.ZodType<T>): Promise<T> {
  const payload: unknown = await response.json();
  assert.equal(response.status, status, JSON.stringify(payload));
  return schema.parse(payload);
}

type LoopbackServer = Pick<Server, 'address' | 'close' | 'listen' | 'once'>;

async function listen(server: LoopbackServer): Promise<string> {
  await new Promise<void>((ready, reject) => {
    server.once('error', reject).listen(0, '127.0.0.1', ready);
  });
  const { port } = z.object({ port: z.number() }).parse(server.address());
  return 'http://127.0.0.1:' + port;
}

await test(
  'BE-06 local Runs over HTTP, PostgreSQL, Uploads and the shared executor',
  { timeout: 60_000 },
  async (t) => {
    const base = databaseConfig.databaseEnvironment.parse(process.env);
    const admin = await new DataSource({ type: 'postgres', ...databaseConfig.databaseOptions(base) }).initialize();
    const databases: string[] = [];
    const sources: DataSource[] = [];
    const apps = new Set<{ close(): Promise<void> }>();
    const servers: LoopbackServer[] = [];
    const storageDir = await mkdtemp(join(tmpdir(), 'be06-runs-'));
    t.after(async () => {
      await Promise.all([...apps].map((app) => app.close()));
      await Promise.all(servers.map((server) => new Promise<void>((done) => server.close(() => done()))));
      await Promise.all(sources.map((source) => source.destroy()));
      for (const database of databases) {
        await admin.query('DROP DATABASE ' + database);
      }
      await Promise.all([admin.destroy(), rm(storageDir, { recursive: true, force: true })]);
    });

    async function provision(factory: (config: typeof base) => DataSource) {
      const name = 'be06_' + randomBytes(6).toString('hex');
      await admin.query('CREATE DATABASE ' + name);
      databases.push(name);
      const config = { ...base, DB_DATABASE: name };
      const source = await factory(config).initialize();
      sources.push(source);
      assert.equal((await source.runMigrations()).length, 1);
      assert.equal((await source.runMigrations()).length, 0);
      return { source, config };
    }

    const ownerId = randomUUID();
    const otherOwnerId = randomUUID();
    const cookie = 'vcp_session=' + randomBytes(32).toString('base64url');
    const otherCookie = 'vcp_session=' + randomBytes(32).toString('base64url');
    const authServer = createServer((request, response) => {
      const owners = new Map([
        [cookie, ownerId],
        [otherCookie, otherOwnerId],
      ]);
      const id = owners.get(request.headers.cookie ?? '');
      if (request.url === '/api/v1/auth/session' && id) {
        response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ user: { id } }));
      } else {
        response.writeHead(401).end();
      }
    });
    servers.push(authServer);
    const AUTH_ORIGIN = await listen(authServer);
    const APP_ORIGIN = 'http://127.0.0.1:3800';
    const UPLOADS_INTERNAL_TOKEN = randomBytes(32).toString('base64url');
    const LOCAL_EXECUTOR_TOKEN = randomBytes(32).toString('base64url');

    const workflows = await provision(workflowsDatabase.workflowsDataSource);
    const workflowsHttp = await workflowsApp.createWorkflowsApp({
      ...workflows.config,
      AUTH_ORIGIN,
      APP_ORIGIN,
      APP_PORT: 3002,
    });
    apps.add(workflowsHttp);
    await workflowsHttp.listen(0, '127.0.0.1');
    const WORKFLOWS_ORIGIN = await workflowsHttp.getUrl();

    const uploads = await provision(uploadsDatabase.uploadsDataSource);
    const uploadsHttp = await uploadsApp.createUploadsApp({
      ...uploads.config,
      AUTH_ORIGIN,
      APP_ORIGIN,
      APP_PORT: 3003,
      UPLOADS_INTERNAL_TOKEN,
      UPLOADS_STORAGE_DIR: storageDir,
    });
    apps.add(uploadsHttp);
    await uploadsHttp.listen(0, '127.0.0.1');
    const UPLOADS_ORIGIN = await uploadsHttp.getUrl();

    const load = createRequire(import.meta.url);
    const exports: unknown = load(
      resolve(process.env.BE06_EXECUTOR_DIST ?? '../visual-cloud-executors/dist', 'local-adapter.js'),
    );
    assert.ok(exports && typeof exports === 'object' && 'createLocalAdapter' in exports);
    assert.ok(typeof exports.createLocalAdapter === 'function');
    const executor: unknown = Reflect.apply(exports.createLocalAdapter, undefined, [
      { UPLOADS_ORIGIN, UPLOADS_INTERNAL_TOKEN, LOCAL_EXECUTOR_TOKEN, LOCAL_EXECUTOR_PORT: 3005 },
    ]);
    assert.ok(executor instanceof Server);
    servers.push(executor);
    const executorOrigin = await listen(executor);

    const dispatched: string[] = [];
    let rejectDispatchWith: number | undefined;
    let resolveLostResponse: ((id: string) => void) | undefined;
    let rejectLostResponse: ((error: unknown) => void) | undefined;
    const lostResponse = new Promise<string>((resolve, reject) => {
      resolveLostResponse = resolve;
      rejectLostResponse = reject;
    });
    lostResponse.catch(() => undefined);
    const forward = createServer((request, response) => {
      async function relay(): Promise<void> {
        request.setEncoding('utf8');
        let body = '';
        for await (const chunk of request) {
          if (typeof chunk !== 'string') {
            throw new Error('Invalid request stream');
          }
          body += chunk;
        }
        dispatched.push(z.object({ job: z.object({ attempt_id: z.uuid() }) }).parse(JSON.parse(body)).job.attempt_id);
        if (rejectDispatchWith !== undefined) {
          response.writeHead(rejectDispatchWith).end('Internal adapter details');
          return;
        }
        const result = await fetch(executorOrigin + '/internal/v1/attempts', {
          method: 'POST',
          headers: { Authorization: request.headers.authorization ?? '', 'Content-Type': 'application/json' },
          body,
        });
        const payload = await result.text();
        if (dispatched.length === 1) {
          const { attempt_id: attemptId } = z
            .object({ attempt_id: z.uuid(), outcome: z.literal('SUCCEEDED') })
            .parse(JSON.parse(payload));
          resolveLostResponse?.(attemptId);
          response.writeHead(503).end();
        } else {
          response.writeHead(result.status, { 'Content-Type': 'application/json' }).end(payload);
        }
      }
      relay().catch((error: unknown) => {
        rejectLostResponse?.(error);
        response.writeHead(500).end();
      });
    });
    servers.push(forward);
    const LOCAL_EXECUTOR_ORIGIN = await listen(forward);

    const runs = await provision(runsDatabase.runsDataSource);
    const settings = {
      ...runs.config,
      AUTH_ORIGIN,
      APP_ORIGIN,
      WORKFLOWS_ORIGIN,
      UPLOADS_ORIGIN,
      UPLOADS_INTERNAL_TOKEN,
      LOCAL_EXECUTOR_ORIGIN,
      LOCAL_EXECUTOR_TOKEN,
      APP_PORT: 3004,
    };
    async function startRuns() {
      const app = await runsApp.createRunsApp(settings);
      apps.add(app);
      await app.listen(0, '127.0.0.1');
      return { app, origin: await app.getUrl() };
    }
    let http = await startRuns();
    const headers = { Cookie: cookie, Origin: APP_ORIGIN, 'Content-Type': 'application/json' };
    const submit = (body: object, origin = APP_ORIGIN) =>
      fetch(http.origin + '/api/v1/runs', {
        method: 'POST',
        headers: { ...headers, Origin: origin },
        body: JSON.stringify(body),
      });
    const read = (path: string, session = cookie) =>
      fetch(http.origin + '/api/v1/' + path, { headers: { Cookie: session } });

    const catalog = await json(
      await fetch(WORKFLOWS_ORIGIN + '/api/v1/operations', { headers }),
      200,
      z.object({
        items: z.array(z.object({ code: z.string(), id: z.uuid() })),
      }),
    );
    function node(code: string, parameters: object) {
      const operation = catalog.items.find((item) => item.code === code);
      assert.ok(operation);
      return {
        client_id: code,
        operation_version_id: operation.id,
        title: code,
        parameters,
        position_x: 0,
        position_y: 0,
      };
    }
    const graph = {
      nodes: [
        node('export', { delimiter: ',' }),
        node('filter', { column: 'price', operator: 'GT', value: 10 }),
        node('validate', { required_columns: ['price'] }),
        node('transform', { source: 'price', target: 'amount' }),
      ],
      edges: [
        ['validate', 'filter'],
        ['filter', 'transform'],
        ['transform', 'export'],
      ].map(([source, target]) => ({
        source_client_id: source,
        target_client_id: target,
      })),
    };
    const published = z.object({
      workflow: z.object({ id: z.uuid() }),
      version: z.object({ id: z.uuid(), version: z.int().positive() }),
      graph: runTypes.workflowGraph,
    });
    const version = await json(
      await fetch(WORKFLOWS_ORIGIN + '/api/v1/workflows', {
        method: 'POST',
        headers,
        body: JSON.stringify({ request_key: randomUUID(), name: 'Prices', graph }),
      }),
      201,
      published,
    );
    async function upload(content: string): Promise<string> {
      const form = new FormData();
      form.set('upload_request_key', randomUUID());
      form.set('file', new Blob([content], { type: 'text/csv' }), 'prices.csv');
      const response = await fetch(UPLOADS_ORIGIN + '/api/v1/uploads', {
        method: 'POST',
        headers: { Cookie: cookie, Origin: APP_ORIGIN },
        body: form,
      });
      return (await json(response, 201, z.object({ id: z.uuid() }))).id;
    }
    const original = {
      request_key: randomUUID(),
      workflow_version_id: version.version.id,
      input_upload_id: await upload('item,price\nA,5\nB,15\nC,25\n'),
      priority: 'BALANCED',
    };
    const responses = (await Promise.all([submit(original), submit(original)])).sort((a, b) => b.status - a.status);
    const [created, replay] = responses;
    assert.ok(created && replay);
    const first = await json(created, 201, acceptedRun);
    assert.equal((await json(replay, 200, acceptedRun)).run_id, first.run_id);

    const lostAttemptId = await Promise.race([
      lostResponse,
      wait(5000, undefined, { ref: false }).then(() =>
        Promise.reject(new Error('Executor did not register the first output')),
      ),
    ]);
    const restartStart = performance.now();
    await http.app.close();
    apps.delete(http.app);
    const rows: unknown = await runs.source.query('SELECT attempt_id, delivered_at FROM app.run_outbox');
    assert.deepEqual(rows, [{ attempt_id: lostAttemptId, delivered_at: null }]);
    http = await startRuns();
    const restartSnapshot = await json(await read('runs/' + first.run_id), 200, snapshot);
    const readinessMs = Math.round(performance.now() - restartStart);
    assert.ok(readinessMs < 60_000);
    t.diagnostic('Runs API responded ' + readinessMs + ' ms after restart began');
    assert.equal(restartSnapshot.run.status, 'RUNNING');
    assert.equal(restartSnapshot.nodes[0]?.retry?.scheduled, true);
    assert.equal((await json(await submit(original), 200, acceptedRun)).run_id, first.run_id);
    assert.equal(
      (
        await json(
          await read('workflow-versions/' + version.version.id + '/runs/by-request/' + original.request_key),
          200,
          acceptedRun,
        )
      ).run_id,
      first.run_id,
    );

    const safeError = z.object({ error: z.object({ code: z.string() }) });
    await t.test('Runs Swagger documents and enforces the Origin policy', async () => {
      const swagger = await json(
        await fetch(http.origin + '/swagger/json'),
        200,
        z.object({
          paths: z.object({
            '/api/v1/runs': z.object({ post: z.object({ responses: z.record(z.string(), z.unknown()) }) }),
          }),
        }),
      );
      assert.deepEqual(Object.keys(swagger.paths['/api/v1/runs'].post.responses).sort(), [
        '200',
        '201',
        '400',
        '401',
        '403',
        '404',
        '409',
        '413',
        '500',
        '503',
      ]);
      assert.equal((await json(await submit(original, http.origin), 200, acceptedRun)).run_id, first.run_id);
      assert.equal(
        (await json(await submit(original, 'http://127.0.0.1:3801'), 403, safeError)).error.code,
        'ORIGIN_FORBIDDEN',
      );
      const previous = process.env.NODE_ENV;
      process.env.NODE_ENV = 'production';
      try {
        assert.equal((await json(await submit(original, http.origin), 403, safeError)).error.code, 'ORIGIN_FORBIDDEN');
        assert.equal((await json(await submit(original), 200, acceptedRun)).run_id, first.run_id);
      } finally {
        if (previous === undefined) {
          delete process.env.NODE_ENV;
        } else {
          process.env.NODE_ENV = previous;
        }
      }
    });
    assert.equal(
      (await json(await submit({ ...original, priority: 'FASTEST' }), 409, safeError)).error.code,
      'REQUEST_KEY_CONFLICT',
    );
    assert.equal(
      (await json(await read('runs/' + first.run_id, otherCookie), 404, safeError)).error.code,
      'RESOURCE_UNAVAILABLE',
    );
    const newer = await json(
      await fetch(WORKFLOWS_ORIGIN + '/api/v1/workflows/' + version.workflow.id + '/versions', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          request_key: randomUUID(),
          base_version_id: version.version.id,
          graph: { nodes: [node('export', { delimiter: ';' })], edges: [] },
        }),
      }),
      201,
      published,
    );
    assert.notEqual(newer.version.id, version.version.id);

    async function completed(runId: string): Promise<z.infer<typeof snapshot>> {
      for (let poll = 0; poll < 80; poll++) {
        const state = await json(await read('runs/' + runId), 200, snapshot);
        if (state.run.finished_at) {
          return state;
        }
        await wait(100);
      }
      assert.fail('Run did not reach a terminal state');
    }
    async function outputBytes(state: z.infer<typeof snapshot>): Promise<string> {
      const [file] = state.results;
      assert.ok(file);
      const result = await fetch(UPLOADS_ORIGIN + '/internal/v1/uploads/' + file.upload.id + '?owner_id=' + ownerId, {
        headers: { Authorization: 'Bearer ' + UPLOADS_INTERNAL_TOKEN },
      });
      assert.equal(result.status, 200);
      return result.text();
    }
    const success = await completed(first.run_id);
    assert.equal(success.run.status, 'SUCCEEDED');
    assert.ok(success.run.started_at);
    assert.ok(success.revision > restartSnapshot.revision);
    assert.deepEqual(
      success.nodes.map((item) => item.status),
      ['SUCCEEDED', 'SUCCEEDED', 'SUCCEEDED', 'SUCCEEDED'],
    );
    assert.deepEqual(
      success.nodes.map((item) => item.current_attempt),
      [1, 1, 1, 1],
    );
    assert.equal(success.workflow.version.id, version.version.id);
    assert.deepEqual(success.workflow.graph, version.graph);
    assert.equal(success.intermediate_files[0]?.source_attempt_id, lostAttemptId);
    assert.equal(dispatched.length, 4);
    assert.equal(new Set(dispatched).size, 4);
    assert.equal(await outputBytes(success), 'item,amount\nB,15\nC,25\n');

    const empty = await json(
      await submit({ ...original, request_key: randomUUID(), input_upload_id: await upload('item,price\nA,5\n') }),
      201,
      acceptedRun,
    );
    assert.equal(await outputBytes(await completed(empty.run_id)), 'item,amount\n');

    const badInput = await json(
      await submit({ ...original, request_key: randomUUID(), input_upload_id: await upload('item,total\nA,5\n') }),
      201,
      acceptedRun,
    );
    const failure = await completed(badInput.run_id);
    assert.equal(failure.run.status, 'FAILED');
    assert.equal(failure.run.error_code, 'INPUT_COLUMN_MISSING');
    assert.deepEqual(
      failure.nodes.map((item) => item.status),
      ['FAILED', 'SKIPPED', 'SKIPPED', 'SKIPPED'],
    );
    assert.deepEqual(failure.results, []);

    await t.test('a published graph at the Workflows size limit executes through the local adapter', async () => {
      const requestKey = randomUUID();
      const publishBody = (column: string) =>
        JSON.stringify({
          request_key: requestKey,
          name: 'Large Validate',
          graph: { nodes: [node('validate', { required_columns: [column] })], edges: [] },
        });
      const column = 'x'.repeat(256 * 1024 - Buffer.byteLength(publishBody('')));
      const body = publishBody(column);
      assert.equal(Buffer.byteLength(body), 256 * 1024);
      const large = await json(
        await fetch(WORKFLOWS_ORIGIN + '/api/v1/workflows', { method: 'POST', headers, body }),
        201,
        published,
      );
      const csv = column + '\nvalue\n';
      const run = await json(
        await submit({
          ...original,
          request_key: randomUUID(),
          workflow_version_id: large.version.id,
          input_upload_id: await upload(csv),
        }),
        201,
        acceptedRun,
      );
      const result = await completed(run.run_id);
      assert.equal(result.run.status, 'SUCCEEDED');
      assert.equal(await outputBytes(result), csv);
    });

    await t.test('permanent executor responses settle the attempt and skip subsequent blocks', async () => {
      for (const [status, code, message] of [
        [400, 'EXECUTOR_JOB_REJECTED', 'Local executor rejected the job'],
        [413, 'EXECUTOR_JOB_TOO_LARGE', 'Job exceeds the local executor size limit'],
        [401, 'EXECUTOR_CONFIGURATION_ERROR', 'Local executor endpoint or credentials are invalid'],
      ] satisfies [number, string, string][]) {
        rejectDispatchWith = status;
        try {
          const before = dispatched.length;
          const run = await json(await submit({ ...original, request_key: randomUUID() }), 201, acceptedRun);
          const result = await completed(run.run_id);
          assert.equal(result.run.status, 'FAILED');
          assert.equal(result.run.error_code, code);
          assert.equal(result.run.safe_error_message, message);
          assert.deepEqual(
            result.nodes.map((item) => item.status),
            ['FAILED', 'SKIPPED', 'SKIPPED', 'SKIPPED'],
          );
          assert.ok(result.nodes.every((item) => item.retry === null));
          assert.equal(dispatched.length, before + 1);
        } finally {
          rejectDispatchWith = undefined;
        }
      }
    });

    await http.app.close();
    apps.delete(http.app);
    const repository = new runsRepository.RunsRepository(runs.source);
    const [exportNode] = newer.graph.nodes;
    assert.ok(exportNode);
    const saved = await repository.create(
      {
        ownerId,
        workflowVersionId: newer.version.id,
        requestKey: randomUUID(),
        inputUploadId: original.input_upload_id,
        priority: 'BALANCED',
      },
      {
        workflow: {
          id: newer.workflow.id,
          name: 'Prices',
          version: newer.version,
          graph: newer.graph,
        },
        input: await json(
          await fetch(UPLOADS_ORIGIN + '/api/v1/uploads/' + original.input_upload_id, { headers }),
          200,
          uploadSnapshot,
        ),
        steps: [
          {
            nodeId: exportNode.id,
            operation: { code: 'export', version: 1, parameters: { delimiter: ';' } },
          },
        ],
      },
    );
    const claims = (await Promise.all([repository.claimAttempt(), repository.claimAttempt()])).filter(
      (attempt) => attempt !== null,
    );
    const [claim] = claims;
    assert.equal(claims.length, 1);
    assert.ok(claim);
    assert.equal(claim.runId, saved.run.id);
    await runs.source.query('UPDATE app.run_outbox SET available_at = NOW() WHERE attempt_id = $1', [claim.id]);
    const renewed = await repository.claimAttempt();
    assert.ok(renewed);
    assert.equal(renewed.id, claim.id);
    assert.notEqual(renewed.leaseToken, claim.leaseToken);
    await repository.completeAttempt(
      claim,
      { outcome: 'FAILED', code: 'INPUT_CSV_INVALID', message: 'Stale result' },
      ';',
    );
    assert.equal((await repository.getSnapshot({ ownerId, id: saved.run.id }))?.run.status, 'RUNNING');
    await repository.retryAttempt(renewed);
    http = await startRuns();
    assert.equal(await outputBytes(await completed(saved.run.id)), 'item;price\nA;5\nB;15\nC;25\n');
  },
);

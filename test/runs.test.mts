import 'reflect-metadata';

import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, Server } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';

import { DataSource } from 'typeorm';
import { z } from 'zod';

import authApp from '../apps/auth/src/app.module.js';
import authDatabase from '../apps/auth/src/configs/auth-data-source.js';
import runsApp from '../apps/runs/src/app.module.js';
import runsDatabase from '../apps/runs/src/configs/runs-data-source.js';
import originalRunsMigration from '../apps/runs/src/database/migrations/1796515200003-create-runs.js';
import originalSelectionMigration from '../apps/runs/src/database/migrations/1796515200004-add-runtime-selection.js';
import measurementRepair from '../apps/runs/src/database/migrations/1796515200009-publish-backfilled-run-measurements.js';
import operationTypes from '../apps/runs/src/domain/run/contracts/operation.types.js';
import runSnapshots from '../apps/runs/src/domain/run/contracts/run-snapshot.schema.js';
import runStatus from '../apps/runs/src/domain/run/contracts/run-status.types.js';
import sourceSnapshots from '../apps/runs/src/domain/run/contracts/source-snapshots.js';
import uploadView from '../apps/runs/src/domain/run/helpers/map-upload-snapshot-to-upload-rto.helper.js';
import runMeasurementsRepository from '../apps/runs/src/domain/run/repositories/run-measurements.repository.js';
import runsRepository from '../apps/runs/src/domain/run/repositories/runs.repository.js';
import runExecution from '../apps/runs/src/domain/run/services/run-execution.service.js';
import selectionRepository from '../apps/runs/src/domain/selection/repositories/selection.repository.js';
import runtimePredictor from '../apps/runs/src/domain/selection/services/runtime-predictor.js';
import selectionService from '../apps/runs/src/domain/selection/services/selection.service.js';
import uploadsApp from '../apps/uploads/src/app.module.js';
import uploadsDatabase from '../apps/uploads/src/configs/uploads-data-source.js';
import usersApp from '../apps/users/src/app.module.js';
import usersDatabase from '../apps/users/src/configs/users-data-source.js';
import userEntity from '../apps/users/src/domain/user/entities/user.schema.js';
import passwordHashing from '../apps/users/src/modules/password-hashing/password.js';
import workflowsApp from '../apps/workflows/src/app.module.js';
import workflowsDatabase from '../apps/workflows/src/configs/workflows-data-source.js';
import databaseConfig from '../libs/shared/src/configs/database.config.js';
import imageContract from '../libs/shared/src/contracts/image.contract.js';
import research from '../tools/runs/csv-research.js';
import researchClient from '../tools/runs/research/research-client.js';
import researchReport from '../tools/runs/research/research-report.js';
import researchStore from '../tools/runs/research/research-store.js';
import researchProtocol from '../tools/runs/research/study-protocol.js';
import { verifyAwsCancellation } from './cancel-aws.cases.mjs';
import { verifyImageStudy } from './image-research.cases.mjs';
import { verifyImageRun } from './image-run.cases.mjs';
import { assertResponse, readOpenApi, responseSchema } from './openapi-response.mjs';
import { resizeCases } from './resize-cases.mjs';
import { verifyRunCancellation } from './run-cancellation.cases.mjs';
import { historyPage, verifyRunHistory } from './run-history.cases.mjs';
import { stepFunctionsStub } from './step-functions-stub.mjs';

const { uploadSnapshot } = sourceSnapshots;
const acceptedRun = z.object({ run_id: z.uuid(), workflow_version_id: z.uuid() });
const runUpload = uploadSnapshot.options[0].omit({ availability: true, state: true }).and(
  z.discriminatedUnion('state', [
    z.object({
      state: z.literal('COMPLETE'),
      availability: z.object({ can_download: z.literal(true), reason: z.null() }),
    }),
    z.object({
      state: z.literal('EXPIRED'),
      availability: z.object({ can_download: z.literal(false), reason: z.literal('UPLOAD_EXPIRED') }),
    }),
  ]),
);
const fileReference = z.object({ upload: runUpload, source_attempt_id: z.uuid() });
const forecastFields = z.object({
  id: z.uuid(),
  policy_version_id: z.uuid(),
  cost_model_id: z.uuid(),
  recommended_priority: runStatus.runPriority.nullable(),
  recommendation_reason: z.string().trim().min(1).nullable(),
  alternatives: z
    .object({
      priority: runStatus.runPriority,
      predicted_ms: z.int().positive().nullable(),
      predicted_cost: z
        .string()
        .regex(/^\d+\.\d{9}$/)
        .nullable(),
      evidence_level: z.string(),
      uncertainty_note: z.string().nullable(),
      launch_allowed: z.boolean(),
      blocking_reason: z.string().nullable(),
    })
    .array(),
});
const forecastSet = forecastFields.refine(({ recommended_priority, recommendation_reason, alternatives }) =>
  recommended_priority === null
    ? recommendation_reason === null
    : recommendation_reason !== null &&
      alternatives.some((item) => item.priority === recommended_priority && item.launch_allowed),
);
const nodeDetail = z.object({
  execution_id: z.uuid(),
  status: z.string(),
  status_reason: z.string().nullable(),
  decisions: z
    .object({
      id: z.uuid(),
      input_upload_id: z.uuid(),
      policy_version: z.object({ id: z.uuid(), version: z.int() }),
      selected_candidate_id: z.uuid().nullable(),
      is_fallback: z.boolean(),
      candidates: z
        .object({
          id: z.uuid(),
          runtime_configuration: z.object({ environment: z.string() }),
          cost_model: z.object({ id: z.uuid(), version: z.int() }),
          eligible: z.boolean(),
          exclusion_reason: z.string().nullable(),
          predicted_cost: z.string().nullable(),
          worker_capacity: z
            .object({
              window_ms: z.int().positive(),
              provisioned_worker_ms: z.int().positive(),
              load: z.object({ source_id: z.string(), busy_worker_ms: z.int().nonnegative() }).nullable(),
              utilization: z.number().nullable(),
              idle_fraction: z.number().nullable(),
              processing_ms: z.int().positive(),
              allocated_worker_ms: z.string(),
              idle_cost: z.string(),
            })
            .optional(),
        })
        .array(),
    })
    .array(),
  attempts: z
    .object({
      id: z.uuid(),
      selection_decision_id: z.uuid().nullable(),
      input: runUpload,
      output: runUpload.nullable(),
      measurements: z
        .object({
          processing_ms: z.int().nonnegative().nullable(),
          actual_cpu_seconds: z.number().nonnegative().nullable(),
          peak_memory_bytes: z.int().nonnegative().nullable(),
          billed_ms: z.int().nonnegative().nullable(),
          modeled_cost: z.string().nullable(),
          recorded_at: z.iso.datetime(),
        })
        .nullable(),
    })
    .array(),
});
const snapshot = z.object({
  revision: z.int(),
  observed_at: z.iso.datetime(),
  run: z.object({
    status: z.string(),
    policy_version_id: z.uuid().nullable(),
    error_code: z.string().nullable(),
    safe_error_message: z.string().nullable(),
    started_at: z.iso.datetime().nullable(),
    finished_at: z.iso.datetime().nullable(),
  }),
  workflow: sourceSnapshots.workflowSnapshot,
  input: runUpload,
  nodes: z.array(
    z.object({
      node_id: z.uuid(),
      status: z.string(),
      current_attempt: z.int().nullable(),
      retry: z.object({ scheduled: z.literal(true), next_at: z.iso.datetime() }).nullable(),
    }),
  ),
  results: fileReference.array(),
  intermediate_files: fileReference.array(),
  measurements: z
    .object({
      end_to_end_ms: z.int().nonnegative().nullable(),
      modeled_cost: z.string().nullable(),
      allocated_idle_cost: z.string().nullable(),
      unavailable_reason: z.string().nullable(),
      cost_model: z.object({ id: z.uuid(), version: z.int() }).nullable(),
    })
    .nullable(),
});

async function* readRunEvents(
  response: Response,
): AsyncGenerator<{ name: string; snapshot: z.infer<typeof snapshot>; receivedAt: number }> {
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /^text\/event-stream/);
  assert.ok(response.body);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) {
        return;
      }
      pending += value;
      const frames = pending.split('\n\n');
      pending = frames.pop() ?? '';
      for (const frame of frames) {
        const lines = frame.split('\n');
        const name = lines.find((line) => line.startsWith('event: '))?.slice(7);
        if (!name) {
          continue;
        }
        const data = lines.find((line) => line.startsWith('data: '))?.slice(6);
        assert.ok(data);
        const state = snapshot.parse(JSON.parse(data));
        assert.ok(lines.includes('id: ' + state.revision));
        yield { name, snapshot: state, receivedAt: Date.now() };
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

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
  'Local Runs and Selection over HTTP, PostgreSQL, Uploads and the shared executor',
  { timeout: 210_000 },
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

    async function provision(factory: (config: typeof base) => DataSource, migrationCount = 1) {
      const name = 'be06_' + randomBytes(6).toString('hex');
      await admin.query('CREATE DATABASE ' + name);
      databases.push(name);
      const config = { ...base, DB_DATABASE: name };
      const source = await factory(config).initialize();
      sources.push(source);
      assert.equal((await source.runMigrations()).length, migrationCount);
      assert.equal((await source.runMigrations()).length, 0);
      return { source, config };
    }

    const APP_ORIGIN = 'http://127.0.0.1:3800';
    const UPLOADS_INTERNAL_TOKEN = randomBytes(32).toString('base64url');
    const LOCAL_EXECUTOR_TOKEN = randomBytes(32).toString('base64url');
    const USERS_INTERNAL_TOKEN = randomBytes(32).toString('base64url');
    const users = await provision(usersDatabase.usersDataSource, 0);
    await users.source.query(await readFile('docker/postgres/users.sql', 'utf8'));
    await users.source.query(await readFile('docker/postgres/users-email-verification.sql', 'utf8'));
    await users.source.query(await readFile('docker/postgres/users-password-reset.sql', 'utf8'));
    await users.source.query(await readFile('docker/postgres/users-profile.sql', 'utf8'));
    const usersHttp = await usersApp.createUsersApp({ ...users.config, USERS_INTERNAL_TOKEN, APP_PORT: 3001 });
    apps.add(usersHttp);
    await usersHttp.listen(0, '127.0.0.1');

    const auth = await provision(authDatabase.authDataSource, 3);
    const authHttp = await authApp.createAuthApp(
      {
        ...auth.config,
        APP_ORIGIN,
        USERS_ORIGIN: await usersHttp.getUrl(),
        USERS_INTERNAL_TOKEN,
        AUTH_SES_REGION: 'us-east-1',
        AUTH_SES_FROM: 'no-reply@example.test',
        APP_PORT: 3000,
      },
      {
        send: () => Promise.reject(new Error('Unexpected delivery')),
      },
    );
    apps.add(authHttp);
    await authHttp.listen(0, '127.0.0.1');
    const AUTH_ORIGIN = await authHttp.getUrl();
    const password = randomBytes(24).toString('base64url');
    const passwordHash = await passwordHashing.hashPassword(password);

    async function signIn(email: string): Promise<string> {
      const response = await fetch(AUTH_ORIGIN + '/api/v1/auth/login', {
        method: 'POST',
        headers: { Origin: APP_ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      assert.equal(response.status, 200);
      const cookie = response.headers.get('set-cookie')?.split(';')[0];
      assert.match(cookie ?? '', /^vcp_session=[A-Za-z0-9_-]{43}$/);
      assert.ok(cookie);
      await response.json();
      return cookie;
    }

    async function createAccount(username: string): Promise<{ id: string; email: string; cookie: string }> {
      const id = randomUUID();
      const email = username + '@example.test';
      await users.source
        .getRepository(userEntity.userSchema)
        .insert({ id, email, username, passwordHash, isActive: true, emailVerifiedAt: new Date() });
      return { id, email, cookie: await signIn(email) };
    }

    const owner = await createAccount('owner');
    const { id: ownerId, cookie } = owner;
    const { cookie: otherCookie } = await createAccount('other-owner');

    const workflows = await provision(workflowsDatabase.workflowsDataSource, 3);
    const workflowsHttp = await workflowsApp.createWorkflowsApp({
      ...workflows.config,
      AUTH_ORIGIN,
      APP_ORIGIN,
      APP_PORT: 3002,
    });
    apps.add(workflowsHttp);
    await workflowsHttp.listen(0, '127.0.0.1');
    const WORKFLOWS_ORIGIN = await workflowsHttp.getUrl();

    const uploads = await provision(uploadsDatabase.uploadsDataSource, 4);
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

    const runs = await provision(runsDatabase.runsDataSource, 10);
    await t.test('US18 history index can be reverted and reapplied', async () => {
      await runs.source.undoLastMigration();
      assert.deepEqual(await runs.source.query("SELECT to_regclass('app.runs_owner_workflow_history_idx') AS idx"), [
        { idx: null },
      ]);
      assert.deepEqual(
        (await runs.source.runMigrations()).map((migration) => migration.name),
        ['IndexWorkflowRunHistory1796515200019'],
      );
    });
    const decisions = new selectionRepository.SelectionRepository();
    const initialProfile = await runs.source.transaction((manager) => decisions.findActiveProfile(manager));
    assert.ok(initialProfile);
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
    async function startRuns(
      overrides: {
        RUNS_ADAPTIVE_CSV?: 'true' | 'false';
        AWS_STATE_MACHINE_ARN?: string;
        AWS_EXECUTOR_TOKEN?: string;
        UPLOADS_ORIGIN?: string;
        WORKFLOWS_ORIGIN?: string;
      } = {},
    ) {
      const app = await runsApp.createRunsApp({ ...settings, ...overrides });
      apps.add(app);
      await app.listen(0, '127.0.0.1');
      return { app, origin: await app.getUrl() };
    }
    let http = await startRuns();
    const headers = { Cookie: cookie, Origin: APP_ORIGIN, 'Content-Type': 'application/json' };
    const submit = (body: object, origin = APP_ORIGIN, session = cookie) =>
      fetch(http.origin + '/api/v1/runs', {
        method: 'POST',
        headers: { ...headers, Origin: origin, Cookie: session },
        body: JSON.stringify(body),
      });
    const read = (path: string, session = cookie) =>
      fetch(http.origin + '/api/v1/' + path, { headers: { Cookie: session } });
    const eventsPath = (runId: string) => http.origin + '/api/v1/runs/' + runId + '/events';
    const connect = (url: string, session = cookie, lastEventId?: number) =>
      fetch(url, {
        headers: {
          Cookie: session,
          Origin: APP_ORIGIN,
          ...(lastEventId === undefined ? {} : { 'Last-Event-ID': String(lastEventId) }),
        },
        signal: AbortSignal.timeout(15_000),
      });
    const preview = (versionId: string, uploadId: string, session = cookie) =>
      fetch(http.origin + '/api/v1/workflow-versions/' + versionId + '/forecasts', {
        method: 'POST',
        headers: { ...headers, Cookie: session },
        body: JSON.stringify({ input_upload_id: uploadId }),
      });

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
      graph: sourceSnapshots.workflowGraph,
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
    async function upload(content: string, session = cookie): Promise<string> {
      const form = new FormData();
      form.set('upload_request_key', randomUUID());
      form.set('file', new Blob([content], { type: 'text/csv' }), 'prices.csv');
      const response = await fetch(UPLOADS_ORIGIN + '/api/v1/uploads', {
        method: 'POST',
        headers: { Cookie: session, Origin: APP_ORIGIN },
        body: form,
      });
      return (await json(response, 201, z.object({ id: z.uuid() }))).id;
    }
    const inputId = await upload('item,price\nA,5\nB,15\nC,25\n');
    await t.test('BE-14.10 cancel delivery and recover run snapshots', async (cancelTests) => {
      const instance = await provision(runsDatabase.runsDataSource, 10);
      const local = await verifyRunCancellation(cancelTests, {
        settings: { ...settings, ...instance.config },
        source: instance.source,
        cookie,
        otherCookie,
        versionId: version.version.id,
        inputId,
        invalidId: await upload('wrong\nA\n'),
      });
      await verifyAwsCancellation(cancelTests, { source: instance.source, ownerId, ...local });
    });
    const safeError = z.object({ error: z.object({ code: z.string() }) });
    assert.equal(
      (await json(await preview(version.version.id, inputId, otherCookie), 404, safeError)).error.code,
      'RESOURCE_UNAVAILABLE',
    );
    const forecast = await json(await preview(version.version.id, inputId), 201, forecastSet);
    assert.deepEqual(
      forecast.alternatives.map((item) => item.priority),
      ['BALANCED', 'FASTEST', 'CHEAPEST'],
    );
    for (const alternative of forecast.alternatives) {
      assert.equal(alternative.launch_allowed, true);
      assert.equal(alternative.evidence_level, 'LIMITED');
      assert.ok(alternative.predicted_ms && alternative.predicted_cost);
      assert.match(alternative.uncertainty_note ?? '', /Insufficient comparable observations/);
    }
    assert.equal(forecast.recommended_priority, null);
    assert.equal(forecast.recommendation_reason, null);
    const original = {
      request_key: randomUUID(),
      workflow_version_id: version.version.id,
      input_upload_id: inputId,
      priority: 'BALANCED',
      forecast_id: forecast.id,
    };
    const responses = (await Promise.all([submit(original), submit(original)])).sort((a, b) => b.status - a.status);
    const [created, replay] = responses;
    assert.ok(created && replay);
    const first = await json(created, 201, acceptedRun);
    const disabled = await read('runs/' + first.run_id);
    assert.equal(
      z.object({ capabilities: z.object({ can_cancel: z.boolean() }) }).parse(await disabled.json()).capabilities
        .can_cancel,
      false,
    );
    assert.equal(
      (await fetch(http.origin + '/api/v1/runs/' + first.run_id + '/cancel', { method: 'POST', headers })).status,
      404,
    );
    assert.equal((await json(replay, 200, acceptedRun)).run_id, first.run_id);
    const initialEvents = readRunEvents(await connect(eventsPath(first.run_id)));
    const initialEvent = await initialEvents.next();
    assert.ok(!initialEvent.done);
    assert.equal(initialEvent.value.name, 'run_snapshot');
    const disconnectedAt = initialEvent.value.snapshot.revision;
    await initialEvents.return(undefined);
    await runs.source.query('UPDATE app.workflow_forecasts SET expires_at = NOW() WHERE id = $1', [forecast.id]);
    assert.equal(
      (await json(await submit({ ...original, request_key: randomUUID() }), 409, safeError)).error.code,
      'FORECAST_STALE',
    );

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
    // The response was lost, but the file already exists even after the delivery window.
    await runs.source.query("UPDATE app.task_attempts SET started_at = NOW() - INTERVAL '61 seconds' WHERE id = $1", [
      lostAttemptId,
    ]);
    http = await startRuns();
    const restartSnapshot = await json(await read('runs/' + first.run_id), 200, snapshot);
    const readinessMs = Math.round(performance.now() - restartStart);
    assert.ok(readinessMs < 60_000);
    t.diagnostic('Runs API responded ' + readinessMs + ' ms after restart began');
    assert.equal(restartSnapshot.run.status, 'RUNNING');
    assert.equal(restartSnapshot.run.policy_version_id, forecast.policy_version_id);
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

    await t.test('Runs Swagger documents Selection responses and enforces the Origin policy', async () => {
      const alternativeSchema = z.object({
        properties: z.object({
          priority: z.object({ enum: z.string().array() }),
          predicted_cost: z.object({ type: z.literal('string'), nullable: z.literal(true) }),
        }),
      });
      const forecastSchema = z.object({
        required: z.string().array(),
        oneOf: z.array(z.unknown()).length(2),
        properties: z.object({
          recommended_priority: z.object({
            type: z.literal('string'),
            nullable: z.literal(true),
            enum: z.array(z.string().nullable()),
          }),
          recommendation_reason: z.object({
            type: z.literal('string'),
            nullable: z.literal(true),
            minLength: z.literal(1),
          }),
          alternatives: z.object({
            type: z.literal('array'),
            minItems: z.literal(3),
            maxItems: z.literal(3),
            items: alternativeSchema,
          }),
        }),
      });
      const nodeSchema = z.object({
        required: z.string().array(),
        properties: z.object({
          decisions: z.object({
            items: z.object({ properties: z.object({ candidates: z.object({ type: z.literal('array') }) }) }),
          }),
          attempts: z.object({
            items: z.object({
              properties: z.object({
                output: z.object({ oneOf: z.array(z.object({ type: z.literal('object') })).length(3) }),
              }),
            }),
          }),
        }),
      });
      function jsonResponse<T>(schema: z.ZodType<T>) {
        return z.object({ content: z.object({ 'application/json': z.object({ schema }) }) });
      }
      const swagger = await json(
        await fetch(http.origin + '/swagger/json'),
        200,
        z.object({
          paths: z.object({
            '/api/v1/runs': z.object({ post: z.object({ responses: z.record(z.string(), z.unknown()) }) }),
            '/api/v1/workflow-versions/{id}/forecasts': z.object({
              post: z.object({ responses: z.object({ '201': jsonResponse(forecastSchema) }) }),
            }),
            '/api/v1/runs/{runId}/nodes/{nodeId}': z.object({
              get: z.object({ responses: z.object({ '200': jsonResponse(nodeSchema) }) }),
            }),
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
        '422',
        '500',
        '503',
      ]);
      const forecastResponse =
        swagger.paths['/api/v1/workflow-versions/{id}/forecasts'].post.responses['201'].content['application/json']
          .schema;
      assert.deepEqual(forecastResponse.properties.alternatives.items.properties.priority.enum, [
        'BALANCED',
        'FASTEST',
        'CHEAPEST',
      ]);
      assert.deepEqual(forecastResponse.properties.recommended_priority.enum, [
        ...forecastResponse.properties.alternatives.items.properties.priority.enum,
        null,
      ]);
      for (const field of ['alternatives', 'recommended_priority', 'recommendation_reason']) {
        assert.ok(forecastResponse.required.includes(field));
      }
      const nodeResponse =
        swagger.paths['/api/v1/runs/{runId}/nodes/{nodeId}'].get.responses['200'].content['application/json'].schema;
      assert.ok(nodeResponse.required.includes('decisions') && nodeResponse.required.includes('attempts'));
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

    async function completed(runId: string, polls = 80): Promise<z.infer<typeof snapshot>> {
      for (let poll = 0; poll < polls; poll++) {
        const state = await json(await read('runs/' + runId), 200, snapshot);
        if (state.run.finished_at) {
          return state;
        }
        await wait(100);
      }
      assert.fail('Run did not reach a terminal state');
    }
    const downloadPath = (fileId: string) => UPLOADS_ORIGIN + '/api/v1/uploads/' + fileId + '/download';
    async function outputBytes(state: z.infer<typeof snapshot>): Promise<string> {
      const [file] = state.results;
      assert.ok(file);
      assert.deepEqual(file.upload.availability, { can_download: true, reason: null });
      const result = await fetch(downloadPath(file.upload.id), { headers });
      assert.equal(result.status, 200);
      assert.equal(result.headers.get('content-type'), 'text/csv; charset=utf-8');
      assert.match(result.headers.get('content-disposition') ?? '', /^attachment; filename="[^"]+\.csv"$/);
      assert.equal(result.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(result.headers.get('cache-control'), 'no-store');
      return result.text();
    }
    const success = await completed(first.run_id);
    const historyContract = responseSchema(await readOpenApi(http.origin), '/api/v1/runs', 'get', 200);
    async function history(id = version.workflow.id) {
      const page = await json(await read('runs?workflow_id=' + id), 200, historyPage);
      assertResponse(historyContract, page);
      return page;
    }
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

    await t.test(
      'BE-14.4 copying an archived workflow preserves its history and blocks new runs on the source',
      async () => {
        const url = WORKFLOWS_ORIGIN + '/api/v1/workflows/' + version.workflow.id;
        async function change(action: string, body: object = {}) {
          const response = await fetch(url + '/' + action, { method: 'POST', headers, body: JSON.stringify(body) });
          await json(response, 200, z.object({}));
        }

        const currentForecast = await json(await preview(version.version.id, inputId), 201, forecastSet);
        const beforeArchive = await history();
        assert.ok(beforeArchive.items.some((item) => item.run_id === first.run_id));
        await change('rename', { name: 'Updated prices' });
        await change('archive');
        try {
          await json(
            await fetch(url, { headers }),
            200,
            z.object({ name: z.literal('Updated prices'), archived_at: z.iso.datetime() }),
          );
          const duplicate = await json(
            await fetch(WORKFLOWS_ORIGIN + '/api/v1/workflows', {
              method: 'POST',
              headers,
              body: JSON.stringify({ request_key: randomUUID(), source_version_id: version.version.id, name: 'Copy' }),
            }),
            201,
            published,
          );
          assert.notEqual(duplicate.workflow.id, version.workflow.id);
          assert.equal(duplicate.version.version, 1);
          assert.deepEqual(await history(), beforeArchive);
          assert.deepEqual(await history(duplicate.workflow.id), { items: [], next_cursor: null });
          assert.deepEqual(
            await runs.source.query('SELECT id FROM app.runs WHERE workflow_version_id = $1', [duplicate.version.id]),
            [],
          );
          const historical = await json(await read('runs/' + first.run_id), 200, snapshot);
          assert.equal(historical.workflow.name, 'Prices');
          assert.deepEqual(historical.workflow, success.workflow);
          assert.deepEqual(historical.results, success.results);
          assert.deepEqual(await json(await submit(original), 200, acceptedRun), first);
          assert.equal(
            (await json(await preview(newer.version.id, inputId), 404, safeError)).error.code,
            'RESOURCE_UNAVAILABLE',
          );
          const launch = { ...original, request_key: randomUUID(), forecast_id: currentForecast.id };
          assert.equal((await json(await submit(launch), 404, safeError)).error.code, 'RESOURCE_UNAVAILABLE');
        } finally {
          await change('restore');
          await change('rename', { name: success.workflow.name });
        }
        await json(await preview(version.version.id, inputId), 201, forecastSet);
      },
    );

    await t.test(
      'adaptive CSV uses verified repeat uploads and recommends a priority at the final Worker time',
      async () => {
        const adaptive = await startRuns({ RUNS_ADAPTIVE_CSV: 'true' });
        const estimate = async (versionId: string, uploadId: string) => {
          const response = await fetch(adaptive.origin + '/api/v1/workflow-versions/' + versionId + '/forecasts', {
            method: 'POST',
            headers,
            body: JSON.stringify({ input_upload_id: uploadId }),
          });
          assert.equal(response.status, 201);
          const body: unknown = await response.json();
          assert.doesNotMatch(JSON.stringify(body), /workerCalibration|matching_input_ids|csv_shape/);
          return forecastFields.extend({ accounting_scope: z.string() }).parse(body);
        };
        try {
          const repeated = await upload('item,price\nA,5\nB,15\nC,25\n');
          assert.notEqual(repeated, inputId);
          const exact = await estimate(version.version.id, repeated);
          assert.match(exact.accounting_scope, /Local Worker time/);
          assert.ok(success.measurements?.end_to_end_ms);
          for (const a of exact.alternatives) {
            assert.equal(a.predicted_ms, success.measurements.end_to_end_ms);
            assert.match(a.uncertainty_note ?? '', /One matching run/);
          }
          const changed = await estimate(newer.version.id, repeated);
          assert.match(changed.alternatives[0]?.uncertainty_note ?? '', /Adaptive estimate/);

          // A 2,000,000-byte input falls within the measured bounds of all four steps.
          const large = await upload('item,price\nA0000,15\n' + '1234567890123456,15\n'.repeat(99_999));
          const firstEstimate = await estimate(version.version.id, large);
          assert.deepEqual(
            firstEstimate.alternatives.map((a) => a.predicted_cost),
            ['0.000051204', '0.000083680', '0.000031613'],
          );
          assert.equal(new Set(firstEstimate.alternatives.map((a) => a.predicted_ms)).size, 1);
          assert.equal(firstEstimate.recommended_priority, 'CHEAPEST');
          assert.equal(firstEstimate.recommendation_reason, 'Lowest modeled cost at the same estimated time.');
          assert.equal(
            (await json(await preview(version.version.id, large), 201, forecastSet)).cost_model_id,
            forecast.cost_model_id,
          );
        } finally {
          await adaptive.app.close();
          apps.delete(adaptive.app);
        }
      },
    );

    await t.test('replays missed snapshots after restart and scopes events and downloads to the owner', async () => {
      for (const path of ['workflows/' + version.workflow.id, 'workflow-versions/' + version.version.id]) {
        const denied = await fetch(WORKFLOWS_ORIGIN + '/api/v1/' + path, { headers: { Cookie: otherCookie } });
        assert.equal((await json(denied, 404, safeError)).error.code, 'RESOURCE_UNAVAILABLE');
      }
      assert.equal(
        (await json(await connect(eventsPath(first.run_id), ''), 401, safeError)).error.code,
        'AUTH_REQUIRED',
      );
      for (const id of [first.run_id, randomUUID()]) {
        const denied = await connect(eventsPath(id), otherCookie);
        assert.equal((await json(denied, 404, safeError)).error.code, 'RESOURCE_UNAVAILABLE');
        assert.doesNotMatch(denied.headers.get('content-type') ?? '', /event-stream/);
      }
      const streamHead = await fetch(eventsPath(first.run_id), { method: 'HEAD', headers });
      assert.equal(streamHead.status, 200);
      assert.match(streamHead.headers.get('content-type') ?? '', /^text\/event-stream/);
      assert.equal(streamHead.headers.get('cache-control'), 'no-store, no-transform');
      assert.equal(await streamHead.text(), '');

      const [file] = success.results;
      assert.ok(file);
      const requestDownload = (id: string, session: string) =>
        fetch(downloadPath(id), { headers: { Cookie: session } });
      assert.equal((await json(await requestDownload(file.upload.id, ''), 401, safeError)).error.code, 'AUTH_REQUIRED');
      for (const id of [file.upload.id, inputId, randomUUID()]) {
        const denied = await requestDownload(id, otherCookie);
        assert.equal((await json(denied, 404, safeError)).error.code, 'RESOURCE_UNAVAILABLE');
        assert.equal(denied.headers.get('content-disposition'), null);
      }
      const readOrigin = await connect(eventsPath(first.run_id) + '?after_revision=2147483647', cookie, disconnectedAt);
      assert.equal(readOrigin.headers.get('access-control-allow-origin'), APP_ORIGIN);
      assert.equal(readOrigin.headers.get('access-control-allow-credentials'), 'true');
      const revisions: number[] = [];
      for await (const event of readRunEvents(readOrigin)) {
        assert.equal(event.name, 'run_snapshot');
        revisions.push(event.snapshot.revision);
        assert.deepEqual(event.snapshot.workflow.graph, version.graph);
        if (event.snapshot.run.finished_at) {
          assert.deepEqual(event.snapshot.results, success.results);
          break;
        }
      }
      assert.deepEqual(
        revisions,
        Array.from({ length: success.revision - disconnectedAt }, (_, index) => disconnectedAt + index + 1),
      );
      const invalid = await connect(eventsPath(first.run_id) + '?after_revision=-1');
      assert.equal((await json(invalid, 400, safeError)).error.code, 'INVALID_REQUEST');
      const resync = readRunEvents(await connect(eventsPath(first.run_id), cookie, success.revision + 1));
      const reset = await resync.next();
      assert.ok(!reset.done);
      assert.equal(reset.value.name, 'resync');
      assert.equal(reset.value.snapshot.revision, success.revision);
      await resync.return(undefined);
    });

    await t.test('legacy snapshots show the original 720-hour deadline without editing stored metadata', () => {
      const { mapUploadSnapshotToUploadRTO: view } = uploadView;
      const legacy = uploadSnapshot.parse({
        ...success.input,
        created_at: '2026-03-01T12:34:56.789Z',
        expires_at: null,
      });
      const deadline = '2026-03-31T12:34:56.789Z';
      const instant = Date.parse(deadline);
      assert.equal(view(legacy, instant - 1).expires_at, deadline);
      assert.equal(view(legacy, instant - 1).state, 'COMPLETE');
      assert.equal(view(legacy, instant).expires_at, deadline);
      assert.equal(view(legacy, instant).state, 'EXPIRED');
      assert.equal(view(legacy, instant + 1).availability.can_download, false);
      assert.equal(legacy.expires_at, null);
      const explicit = { ...legacy, expires_at: '2026-04-01T12:34:56.789Z' };
      assert.equal(view(explicit, instant).state, 'COMPLETE');
      assert.equal(view(explicit, instant).expires_at, explicit.expires_at);
    });

    await t.test('each file expires independently at its own deadline without changing the run', async (check) => {
      const beforeExpiry = await history();
      const outputs = [...success.intermediate_files, ...success.results].map((item) => item.upload);
      assert.equal(outputs.length, 4);
      const deadlines = [success.input, ...outputs].map((file) => {
        assert.ok(file.expires_at);
        const deadline = Date.parse(file.expires_at);
        assert.equal(deadline - Date.parse(file.created_at), 2_592_000_000);
        return deadline;
      });
      const inputDeadline = deadlines[0];
      assert.ok(inputDeadline !== undefined);
      assert.ok(deadlines.slice(1).every((time) => time > inputDeadline));
      let now = inputDeadline - 1;
      // Move only this test process' file clock. Keep all stored timestamps and the host clock intact.
      check.mock.method(Date, 'now', () => now);
      const before = await fetch(downloadPath(inputId), { headers });
      assert.equal(before.status, 200);
      assert.equal(before.headers.get('x-server-time-ms'), String(now));
      await before.arrayBuffer();
      now = inputDeadline;
      const readRun = async () => {
        const response = await read('runs/' + first.run_id);
        assert.equal(response.headers.get('x-server-time-ms'), String(now));
        assert.match(response.headers.get('access-control-expose-headers') ?? '', /\bx-server-time-ms\b/i);
        return json(response, 200, snapshot);
      };
      const partial = await readRun();
      assert.equal(partial.input.state, 'EXPIRED');
      assert.deepEqual(partial.results, success.results);
      assert.deepEqual(partial.intermediate_files, success.intermediate_files);
      assert.equal(
        (await json(await fetch(downloadPath(inputId), { headers }), 410, safeError)).error.code,
        'UPLOAD_EXPIRED',
      );
      assert.equal(
        (await json(await preview(version.version.id, inputId), 404, safeError)).error.code,
        'RESOURCE_UNAVAILABLE',
      );
      const rejected = await submit({ ...original, request_key: randomUUID() });
      assert.equal((await json(rejected, 404, safeError)).error.code, 'RESOURCE_UNAVAILABLE');
      assert.equal((await json(await submit(original), 200, acceptedRun)).run_id, first.run_id);
      now = Math.max(...deadlines);
      const after = await readRun();
      for (const { upload } of [...after.intermediate_files, ...after.results]) {
        assert.equal(upload.state, 'EXPIRED');
        assert.equal(upload.availability.can_download, false);
        assert.equal(
          (await json(await fetch(downloadPath(upload.id), { headers }), 410, safeError)).error.code,
          'UPLOAD_EXPIRED',
        );
      }
      assert.deepEqual(after.run, success.run);
      assert.deepEqual(after.workflow, success.workflow);
      assert.deepEqual(after.nodes, success.nodes);
      assert.deepEqual(after.measurements, success.measurements);
      assert.equal(after.revision, success.revision);
      assert.deepEqual(await history(), beforeExpiry);
    });

    await t.test('expired files are unavailable in snapshots, replayed events and attempt details', async () => {
      const [result] = success.results;
      assert.ok(result);
      const [event] = z
        .object({ snapshot: runSnapshots.runSnapshot })
        .array()
        .parse(
          await runs.source.query('SELECT snapshot FROM app.run_snapshot_events WHERE run_id = $1 AND revision = $2', [
            first.run_id,
            success.revision,
          ]),
        );
      assert.ok(event);
      const recorded = event.snapshot;
      const expiresAt = new Date().toISOString();
      assert.ok(Date.parse(recorded.observedAt) < Date.parse(expiresAt));
      const expiredInput = { ...recorded.run.input, expires_at: expiresAt };
      const historical = {
        observedAt: recorded.observedAt,
        run: { ...recorded.run, input: expiredInput },
        nodes: recorded.nodes.map((node) => ({
          ...node,
          output: node.output && { ...node.output, expires_at: expiresAt },
        })),
      };
      await runs.source.transaction(async (manager) => {
        await manager.query('UPDATE app.runs SET input_snapshot = $2 WHERE id = $1', [first.run_id, expiredInput]);
        await manager.query(
          `UPDATE app.task_attempts AS attempt SET output = JSONB_SET(attempt.output, '{expires_at}', TO_JSONB($2::text))
           FROM app.node_executions AS node WHERE attempt.execution_id = node.id AND node.run_id = $1`,
          [first.run_id, expiresAt],
        );
        await manager.query('UPDATE app.run_snapshot_events SET snapshot = $3 WHERE run_id = $1 AND revision = $2', [
          first.run_id,
          success.revision,
          historical,
        ]);
      });
      await uploads.source.query('UPDATE uploads SET expires_at = $2 WHERE id = $1', [result.upload.id, expiresAt]);

      const expired = { can_download: false, reason: 'UPLOAD_EXPIRED' };
      const current = await json(await read('runs/' + first.run_id), 200, snapshot);
      assert.equal(current.revision, success.revision);
      assert.equal(current.input.state, 'EXPIRED');
      assert.deepEqual(current.input.availability, expired);
      assert.deepEqual(
        [...current.results, ...current.intermediate_files].map((file) => file.upload.availability),
        [expired, expired, expired, expired],
      );
      const events = readRunEvents(await connect(eventsPath(first.run_id), cookie, success.revision - 1));
      try {
        const replay = await events.next();
        assert.ok(!replay.done);
        assert.equal(replay.value.name, 'run_snapshot');
        assert.equal(replay.value.snapshot.observed_at, recorded.observedAt);
        assert.deepEqual(replay.value.snapshot.input, current.input);
        assert.deepEqual(replay.value.snapshot.results, current.results);
        assert.deepEqual(replay.value.snapshot.intermediate_files, current.intermediate_files);
      } finally {
        await events.return(undefined);
      }

      const finalNode = recorded.nodes.at(-1);
      assert.ok(finalNode);
      const details = await json(await read('runs/' + first.run_id + '/nodes/' + finalNode.nodeId), 200, nodeDetail);
      assert.deepEqual(details.attempts[0]?.input.availability, expired);
      assert.deepEqual(details.attempts[0]?.output?.availability, expired);
      const download = await fetch(downloadPath(result.upload.id), { headers });
      assert.equal((await json(download, 410, safeError)).error.code, 'UPLOAD_EXPIRED');
    });

    const empty = await json(
      await submit({
        ...original,
        request_key: randomUUID(),
        forecast_id: undefined,
        input_upload_id: await upload('item,price\nA,5\n'),
      }),
      201,
      acceptedRun,
    );
    assert.equal(await outputBytes(await completed(empty.run_id)), 'item,amount\n');

    const badInput = await json(
      await submit({
        ...original,
        request_key: randomUUID(),
        forecast_id: undefined,
        input_upload_id: await upload('item,total\nA,5\n'),
      }),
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

    await t.test('streams failure statuses and closes an idle stream when its session is revoked', async () => {
      for await (const event of readRunEvents(await connect(eventsPath(badInput.run_id) + '?after_revision=0'))) {
        assert.equal(event.name, 'run_snapshot');
        if (event.snapshot.run.finished_at) {
          assert.equal(event.snapshot.run.error_code, 'INPUT_COLUMN_MISSING');
          assert.deepEqual(event.snapshot.nodes, failure.nodes);
          break;
        }
      }

      const session = await signIn(owner.email);
      const events = readRunEvents(await connect(eventsPath(first.run_id), session));
      try {
        assert.equal((await events.next()).done, false);
        const logout = await fetch(AUTH_ORIGIN + '/api/v1/auth/logout', {
          method: 'POST',
          headers: { Cookie: session, Origin: APP_ORIGIN },
        });
        assert.equal(logout.status, 204);
        assert.equal((await events.next()).done, true);
        assert.equal((await connect(eventsPath(first.run_id), session)).status, 401);
      } finally {
        await events.return(undefined);
      }
    });

    await t.test('delivers 100 changes over SSE and serves metadata for five concurrent sessions', async (loadTest) => {
      const nodes = Array.from({ length: 10 }, (_, index) => ({
        ...node('validate', { required_columns: ['price'] }),
        client_id: 'validate-' + index,
      }));
      const parallelGraph = {
        nodes,
        edges: nodes.slice(1).map((current, index) => ({
          source_client_id: 'validate-' + index,
          target_client_id: current.client_id,
        })),
      };
      const accounts = await Promise.all(Array.from({ length: 5 }, (_, index) => createAccount('observer-' + index)));
      const users = await Promise.all(
        accounts.map(async ({ cookie: session }) => {
          const userHeaders = { ...headers, Cookie: session };
          const [publishedVersion, userInputId] = await Promise.all([
            fetch(WORKFLOWS_ORIGIN + '/api/v1/workflows', {
              method: 'POST',
              headers: userHeaders,
              body: JSON.stringify({ request_key: randomUUID(), name: 'Validate values', graph: parallelGraph }),
            }).then((response) => json(response, 201, published)),
            upload('price\n15\n', session),
          ]);
          const workflowVersionId = publishedVersion.version.id;
          const estimate = await json(await preview(workflowVersionId, userInputId, session), 201, forecastSet);
          return { session, userHeaders, workflowVersionId, userInputId, estimate };
        }),
      );
      const activeRuns = await Promise.all(
        users.map(async (user) => {
          const accepted = await json(
            await submit(
              {
                request_key: randomUUID(),
                workflow_version_id: user.workflowVersionId,
                input_upload_id: user.userInputId,
                priority: 'BALANCED',
                forecast_id: user.estimate.id,
              },
              APP_ORIGIN,
              user.session,
            ),
            201,
            acceptedRun,
          );
          return { ...user, runId: accepted.run_id };
        }),
      );
      const streamTimings = activeRuns.map(async (user) => {
        const response = await connect(eventsPath(user.runId) + '?after_revision=0', user.session);
        const latencies: number[] = [];
        for await (const event of readRunEvents(response)) {
          assert.equal(event.name, 'run_snapshot');
          assert.equal(event.snapshot.revision, latencies.length + 1);
          latencies.push(event.receivedAt - Date.parse(event.snapshot.observed_at));
          if (event.snapshot.run.finished_at) {
            assert.equal(event.snapshot.run.status, 'SUCCEEDED');
            break;
          }
        }
        assert.equal(latencies.length, nodes.length * 2);
        return latencies;
      });
      const metadataTimings = activeRuns.map(async (user) => {
        const urls = [
          WORKFLOWS_ORIGIN + '/api/v1/operations',
          WORKFLOWS_ORIGIN + '/api/v1/workflow-versions/' + user.workflowVersionId,
          UPLOADS_ORIGIN + '/api/v1/uploads/' + user.userInputId,
          http.origin + '/api/v1/runs/' + user.runId,
        ];
        const latencies: number[] = [];
        for (const url of urls) {
          const startedAt = performance.now();
          const response = await fetch(url, { headers: user.userHeaders, signal: AbortSignal.timeout(3000) });
          assert.equal(response.status, 200);
          await response.json();
          latencies.push(performance.now() - startedAt);
        }
        return latencies;
      });
      const [deliveries, metadataResponses] = await Promise.all([
        Promise.all(streamTimings),
        Promise.all(metadataTimings),
      ]);
      const latencies = deliveries.flat();
      const timely = latencies.filter((latency) => latency <= 2000).length;
      assert.equal(latencies.length, 100);
      assert.ok(timely >= 95, timely + ' out of 100 status changes exceeded the delivery target');
      loadTest.diagnostic(`SSE: ${timely}/100 within 2000 ms; maximum ${Math.max(...latencies)} ms`);
      const responses = metadataResponses.flat();
      const slowest = Math.ceil(Math.max(...responses));
      assert.ok(slowest <= 1000, 'Metadata response exceeded 1000 ms: ' + slowest);
      loadTest.diagnostic(`Metadata: ${responses.length} responses for 5 sessions; maximum ${slowest} ms`);
    });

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
          forecast_id: undefined,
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

    await t.test('local delivery stops after its deadline but recovers from temporary 503', async () => {
      for (const expired of [true, false]) {
        const before = dispatched.length;
        rejectDispatchWith = 503;
        try {
          const run = await json(
            await submit({ ...original, request_key: randomUUID(), forecast_id: undefined }),
            201,
            acceptedRun,
          );
          for (let n = 0; n < 40; n++) {
            const state = await json(await read('runs/' + run.run_id), 200, snapshot);
            if (state.nodes[0]?.retry?.scheduled) break;
            await wait(50);
          }
          assert.equal(dispatched.length, before + 1);
          const id = dispatched[before];
          if (expired) {
            await runs.source.query(
              "UPDATE app.task_attempts SET started_at = NOW() - INTERVAL '61 seconds' WHERE id = $1",
              [id],
            );
          } else rejectDispatchWith = undefined;
          await runs.source.query(
            'UPDATE app.run_outbox SET available_at=NOW() WHERE attempt_id=$1 AND lease_token IS NULL',
            [id],
          );
          const result = await completed(run.run_id, 45);
          assert.equal(result.run.status, expired ? 'FAILED' : 'SUCCEEDED');
          assert.ok(result.nodes.every((item) => item.retry === null));
          if (expired) {
            assert.equal(result.run.error_code, 'EXECUTOR_ENVIRONMENT_FAILED');
            assert.equal(dispatched.length, before + 1);
            assert.deepEqual(
              await runs.source.query(
                'SELECT attempt_id FROM app.run_outbox WHERE attempt_id=$1 AND delivered_at IS NULL',
                [id],
              ),
              [],
            );
          } else assert.equal(dispatched[before + 1], id);
        } finally {
          rejectDispatchWith = undefined;
        }
      }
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
          const run = await json(
            await submit({ ...original, request_key: randomUUID(), forecast_id: undefined }),
            201,
            acceptedRun,
          );
          const result = await completed(run.run_id);
          assert.equal(result.run.status, 'FAILED');
          assert.equal(result.run.error_code, code);
          assert.equal(result.run.safe_error_message, message);
          const entry = (await history()).items.find((item) => item.run_id === run.run_id);
          assert.equal(entry?.failure?.category, 'EXECUTOR');
          assert.equal(entry.failure.code, code);
          assert.notEqual(entry.failure.safe_message, message);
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
    const selection = new selectionService.SelectionService(runs.source, decisions);
    const repository = new runsRepository.RunsRepository(
      runs.source,
      new runMeasurementsRepository.RunMeasurementsRepository(),
    );
    const execution = new runExecution.RunExecutionService(repository, selection);
    const [exportNode] = newer.graph.nodes;
    assert.ok(exportNode);
    const saved = await execution.start(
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
    await execution.completeAttempt(
      claim,
      { outcome: 'FAILED', code: 'INPUT_CSV_INVALID', message: 'Stale result' },
      ';',
    );
    assert.equal((await repository.getSnapshot({ ownerId, id: saved.run.id }))?.run.status, 'RUNNING');
    await repository.retryAttempt(renewed);
    http = await startRuns();
    assert.equal(await outputBytes(await completed(saved.run.id)), 'item;price\nA;5\nB;15\nC;25\n');

    await t.test(
      'US18 history covers both versions, ordered steps, environments and safe failure details',
      async () => {
        const { items } = await history();
        const second = items.find((item) => item.run_id === saved.run.id);
        assert.equal(second?.workflow_version_id, newer.version.id);
        assert.equal(second.workflow_version, 2);
        const originalRun = items.find((item) => item.run_id === first.run_id);
        assert.equal(originalRun?.workflow_version_id, version.version.id);
        assert.equal(originalRun.workflow_version, 1);
        assert.equal(originalRun.status, 'SUCCEEDED');
        assert.equal(originalRun.priority, original.priority);
        assert.equal(originalRun.started_at, success.run.started_at);
        assert.equal(originalRun.finished_at, success.run.finished_at);
        assert.equal(originalRun.failure, null);
        assert.deepEqual(
          originalRun.steps.map((step) => step.node_id),
          success.nodes.map((node) => node.node_id),
        );
        assert.ok(originalRun.steps.every((step) => step.selected_environment === 'WORKER'));
        const failed = items.find((item) => item.run_id === badInput.run_id);
        assert.equal(failed?.status, 'FAILED');
        assert.deepEqual(failed.failure, {
          node_id: failure.nodes[0]?.node_id,
          operation: 'validate',
          category: 'INPUT',
          code: 'INPUT_COLUMN_MISSING',
          safe_message: 'Required column is missing',
        });
        assert.deepEqual(
          failed.steps.map((step) => step.selected_environment),
          ['WORKER', null, null, null],
        );
      },
    );
    await t.test('US18 history isolates owners and workflows and paginates through ties and concurrent inserts', () =>
      verifyRunHistory({
        read,
        database: runs.source,
        ownerId,
        otherCookie,
        workflowId: version.workflow.id,
        versionId: version.version.id,
        inputId,
      }),
    );

    await t.test('US18 history fails closed when Workflows cannot verify ownership', async () => {
      const outage = createServer((_, response) => response.writeHead(503).end('PRIVATE_UPSTREAM_DETAIL'));
      servers.push(outage);
      const isolated = await startRuns({ WORKFLOWS_ORIGIN: await listen(outage) });
      try {
        const response = await fetch(isolated.origin + '/api/v1/runs?workflow_id=' + version.workflow.id, { headers });
        assert.equal(response.status, 503);
        const body = await response.text();
        assert.doesNotMatch(body, /PRIVATE_UPSTREAM_DETAIL|run_id/);
        assert.equal(safeError.parse(JSON.parse(body)).error.code, 'SERVICE_UNAVAILABLE');
      } finally {
        await isolated.app.close();
        apps.delete(isolated.app);
      }
    });

    await t.test('block decisions retain exact input, versioned candidates and replay identity', async () => {
      const validate = version.graph.nodes.find((item) => item.title === 'validate');
      const filter = version.graph.nodes.find((item) => item.title === 'filter');
      assert.ok(validate && filter);
      const nodePath = (id: string) => 'runs/' + first.run_id + '/nodes/' + id;
      const validateResult = await json(await read(nodePath(validate.id)), 200, nodeDetail);
      const filterResult = await json(await read(nodePath(filter.id)), 200, nodeDetail);
      assert.equal((await read(nodePath(validate.id), otherCookie)).status, 404);
      const [decision] = validateResult.decisions;
      const [attempt] = validateResult.attempts;
      assert.ok(decision && attempt && attempt.output);
      assert.equal(attempt.selection_decision_id, decision.id);
      assert.equal(decision.input_upload_id, inputId);
      assert.equal(decision.policy_version.id, forecast.policy_version_id);
      assert.equal(decision.is_fallback, true);
      assert.equal(decision.candidates.length, 3);
      assert.equal(
        decision.candidates.find((item) => item.id === decision.selected_candidate_id)?.runtime_configuration
          .environment,
        'WORKER',
      );
      assert.ok(decision.candidates.every((item) => item.cost_model.id === forecast.cost_model_id));
      assert.equal(filterResult.decisions[0]?.input_upload_id, attempt.output.id);

      const profile = await runs.source.transaction((manager) => decisions.findActiveProfile(manager));
      const storedRun = await repository.getSnapshot({ ownerId, id: first.run_id });
      assert.ok(profile && storedRun);
      assert.equal(storedRun.run.priority, original.priority);
      const command = {
        executionId: validateResult.execution_id,
        attempt: 1,
        input: storedRun.run.input,
        operation: operationTypes.operation.parse({ code: 'validate', version: 1, parameters: validate.parameters }),
        priority: storedRun.run.priority,
        profileId: profile.id,
      };
      const results = await Promise.all([
        runs.source.transaction((manager) => selection.selectRuntime(manager, command)),
        runs.source.transaction((manager) => selection.selectRuntime(manager, command)),
      ]);
      assert.deepEqual(results[0], results[1]);
      assert.equal(results[0].id, decision.id);
      await assert.rejects(
        runs.source.query(
          "UPDATE app.selection_decisions SET decision = JSONB_SET(decision, '{explanation}', TO_JSONB($2::text)) WHERE id = $1",
          [decision.id, 'Changed after dispatch'],
        ),
        { code: '55000' },
      );
      await assert.rejects(
        runs.source.query(
          "UPDATE app.selection_decisions SET decision = JSONB_SET(decision, '{candidates}', '[]'::jsonb) WHERE id = $1",
          [decision.id],
        ),
        { code: '55000' },
      );
      const replayed = await runs.source.transaction((manager) => selection.selectRuntime(manager, command));
      assert.deepEqual(replayed, results[0]);
    });

    await t.test('checks JPEG limits before and after Resize, reuses the graph and rejects mismatched inputs', () =>
      verifyImageRun(
        { workflows: WORKFLOWS_ORIGIN + '/api/v1', uploads: UPLOADS_ORIGIN + '/api/v1', runs: http.origin + '/api/v1' },
        { Cookie: cookie, Origin: APP_ORIGIN },
        inputId,
        otherCookie,
      ),
    );
    await t.test('image forecasts flag unknown intermediate byte limits even when the source fits', async () => {
      const profileId = randomUUID();
      const definition = {
        ...initialProfile.definition,
        runtimes: initialProfile.definition.runtimes.map((runtime) => ({ ...runtime, maxInputBytes: 4096 })),
      };
      await runs.source.transaction(async (manager) => {
        await manager.query('UPDATE app.selection_profiles SET is_active=false WHERE id=$1', [initialProfile.id]);
        await manager.query('INSERT INTO app.selection_profiles(id,definition,is_active) VALUES($1,$2,true)', [
          profileId,
          definition,
        ]);
      });
      try {
        const service = new selectionService.SelectionService(runs.source, decisions);
        const estimate = await service.forecast({
          ownerId,
          workflowVersionId: randomUUID(),
          input: uploadSnapshot.parse({
            id: randomUUID(),
            original_name: 'flat.png',
            size_bytes: 128,
            media_kind: 'IMAGE',
            image_format: 'PNG',
            width: 16,
            height: 16,
            decoded_pixels: 256,
            state: 'COMPLETE',
            created_at: new Date().toISOString(),
            expires_at: null,
            availability: { can_download: true, reason: null },
            validation: { state: 'PASSED', safe_message: null },
          }),
          steps: [
            {
              nodeId: randomUUID(),
              operation: {
                code: 'resize',
                version: 1,
                input_kind: 'IMAGE',
                output_kind: 'IMAGE',
                parameters: { max_width: 8, max_height: 8 },
              },
            },
            {
              nodeId: randomUUID(),
              operation: {
                code: 'export',
                version: 1,
                input_kind: 'IMAGE',
                output_kind: 'IMAGE',
                parameters: { format: 'JPEG', quality: 85 },
              },
            },
          ],
        });
        for (const row of estimate.alternatives) {
          assert.equal(row.launchAllowed, true);
          assert.equal(row.evidenceLevel, 'LIMITED');
          assert.match(row.uncertaintyNote ?? '', /assumes an input size within runtime limits/);
        }
      } finally {
        await runs.source.transaction(async (manager) => {
          await manager.query('UPDATE app.selection_profiles SET is_active=false WHERE id=$1', [profileId]);
          await manager.query('UPDATE app.selection_profiles SET is_active=true WHERE id=$1', [initialProfile.id]);
        });
      }
    });

    await t.test('comparable observations rank priorities and runtime limits exclude configurations', async () => {
      const profile = await runs.source.transaction((manager) => decisions.findActiveProfile(manager));
      assert.ok(profile);
      const operation = operationTypes.operation.parse({ code: 'validate', version: 1, parameters: {} });
      const runtimes = profile.definition.runtimes.map((runtime) => ({
        ...runtime,
        cpuSecondNano: 0,
        memoryGibSecondNano: 0,
        requestNano: { WORKER: 25, LAMBDA: 100, FARGATE: 10 }[runtime.environment],
      }));
      const observations = runtimes.map((runtime) => ({
        id: randomUUID(),
        configurationId: runtime.id,
        operation,
        minBytes: 1,
        maxBytes: 100,
        sampleCount: profile.definition.policy.minimumSamples,
        medianProcessingMs: 20,
        medianEndToEndMs: { WORKER: 60, LAMBDA: 25, FARGATE: 200 }[runtime.environment],
      }));
      const definition = { ...profile.definition, runtimes, observations };
      for (const [priority, expected] of [
        ['FASTEST', 'LAMBDA'],
        ['CHEAPEST', 'FARGATE'],
        ['BALANCED', 'WORKER'],
      ]) {
        const result = runtimePredictor.predictRuntime({
          definition,
          operation,
          inputBytes: 50,
          priority: runStatus.runPriority.parse(priority),
        });
        assert.equal(result.isFallback, false);
        assert.equal(result.selected?.runtimeConfiguration.environment, expected);
        assert.equal(result.selected?.evidenceLevel, 'MEASURED');
        assert.ok(result.selected?.observationId);
      }

      const constrained = runtimePredictor.predictRuntime({
        definition: {
          ...definition,
          runtimes: runtimes.map((runtime) => ({
            ...runtime,
            maxInputBytes: runtime.environment === 'WORKER' ? 49 : runtime.maxInputBytes,
            timeoutMs: runtime.environment === 'LAMBDA' ? 19 : runtime.timeoutMs,
          })),
        },
        operation,
        inputBytes: 50,
        priority: 'FASTEST',
      });
      assert.equal(constrained.selected?.runtimeConfiguration.environment, 'FARGATE');
      assert.equal(
        constrained.estimates.find((item) => item.runtimeConfiguration.environment === 'WORKER')?.exclusionReason,
        'INPUT_TOO_LARGE',
      );
      assert.equal(
        constrained.estimates.find((item) => item.runtimeConfiguration.environment === 'LAMBDA')?.exclusionReason,
        'TIMEOUT_EXCEEDED',
      );
    });

    await t.test('paid Worker capacity changes forecasts and sealed dispatch decisions', async () => {
      const { definition: base } = initialProfile;
      const runtimes = base.runtimes.map((runtime) => ({
        ...runtime,
        id: randomUUID(),
        version: runtime.version + 1,
        cpuUnits: runtime.environment === 'WORKER' ? 1024 : runtime.cpuUnits,
        cpuSecondNano: runtime.environment === 'WORKER' ? 1_000_000 : 0,
        memoryGibSecondNano: 0,
        requestNano: { WORKER: 0, LAMBDA: 50_000, FARGATE: 90_000 }[runtime.environment],
      }));
      const observations = runtimes.flatMap((runtime) =>
        runtime.operations.map((operation) => ({
          id: randomUUID(),
          configurationId: runtime.id,
          operation,
          minBytes: 1,
          maxBytes: 100,
          sampleCount: base.policy.minimumSamples,
          medianProcessingMs: 20,
          medianEndToEndMs: { WORKER: 50, LAMBDA: 70, FARGATE: 200 }[runtime.environment],
        })),
      );
      const firstNode = version.graph.nodes.find(({ title }) => title === 'validate');
      assert.ok(firstNode);
      const cases = [
        { busyMs: 48_000, paidMs: '25', idleCost: '0.000005000', selection: 'WORKER' },
        { busyMs: 6_000, paidMs: '200', idleCost: '0.000180000', selection: 'LAMBDA' },
        { busyMs: undefined, paidMs: '60000', idleCost: '0.059980000', selection: 'LAMBDA' },
        { busyMs: 0, paidMs: '60000', idleCost: '0.059980000', selection: 'LAMBDA' },
      ];
      try {
        for (const { busyMs, paidMs, idleCost, selection: expected } of cases) {
          const policy = {
            ...base.policy,
            id: randomUUID(),
            version: base.policy.version + 1,
            workerCapacity: {
              windowMs: 60_000,
              provisionedWorkerMs: 60_000,
              load:
                busyMs === undefined
                  ? undefined
                  : { sourceId: 'local-capacity-fixture', provisionedWorkerMs: 60_000, busyWorkerMs: busyMs },
            },
          };
          const profile = { id: randomUUID(), definition: { ...base, runtimes, observations, policy } };
          await researchStore.activateProfile(runs.source.manager, profile);
          const firstPreview = await json(await preview(version.version.id, inputId), 201, forecastSet);
          const secondPreview = await json(await preview(version.version.id, inputId), 201, forecastSet);
          assert.deepEqual(firstPreview.alternatives, secondPreview.alternatives);
          assert.equal(firstPreview.recommended_priority, secondPreview.recommended_priority);
          assert.equal(firstPreview.recommendation_reason, secondPreview.recommendation_reason);
          const balanced = firstPreview.alternatives.find(({ priority }) => priority === 'BALANCED');
          const fastest = firstPreview.alternatives.find(({ priority }) => priority === 'FASTEST');
          const selectedCostNano = expected === 'WORKER' ? 25_000 : 50_000;
          assert.equal(
            balanced?.predicted_cost,
            ((base.costModel.runOverheadNano + 4 * selectedCostNano) / 1e9).toFixed(9),
          );
          assert.equal(balanced?.predicted_ms, base.policy.workflowOverheadMs + 4 * (expected === 'WORKER' ? 50 : 70));
          assert.equal(fastest?.predicted_ms, base.policy.workflowOverheadMs + 4 * 50);
          if (!busyMs) assert.match(balanced?.uncertainty_note ?? '', /Positive Worker load evidence is missing/);

          const launch = {
            workflow_version_id: version.version.id,
            input_upload_id: inputId,
            forecast_id: firstPreview.id,
            priority: 'BALANCED',
            request_key: randomUUID(),
          };
          const accepted = await json(
            await submit(launch),
            201,
            acceptedRun.extend({ priority: runStatus.runPriority }),
          );
          assert.equal(accepted.priority, launch.priority);
          assert.equal((await completed(accepted.run_id)).run.status, 'SUCCEEDED');
          const path: string = 'runs/' + accepted.run_id + '/nodes/' + firstNode.id;
          const details = await json(await read(path), 200, nodeDetail);
          const [decision] = details.decisions;
          assert.ok(decision);
          assert.equal(decision.policy_version.id, policy.id);
          assert.equal(decision.is_fallback, !busyMs);
          assert.equal(
            decision.candidates.find(({ id }) => id === decision.selected_candidate_id)?.runtime_configuration
              .environment,
            expected,
          );
          const worker = decision.candidates.find(
            ({ runtime_configuration }) => runtime_configuration.environment === 'WORKER',
          );
          assert.deepEqual(worker?.worker_capacity, {
            window_ms: 60_000,
            provisioned_worker_ms: 60_000,
            load: busyMs === undefined ? null : { source_id: 'local-capacity-fixture', busy_worker_ms: busyMs },
            utilization: busyMs === undefined ? null : busyMs / 60_000,
            idle_fraction: busyMs === undefined ? null : 1 - busyMs / 60_000,
            processing_ms: 20,
            allocated_worker_ms: paidMs,
            idle_cost: idleCost,
          });
          await researchStore.activateProfile(runs.source.manager, initialProfile);
          assert.equal((await json(await submit(launch), 200, acceptedRun)).run_id, accepted.run_id);
          assert.deepEqual((await json(await read(path), 200, nodeDetail)).decisions, details.decisions);
        }
      } finally {
        await researchStore.activateProfile(runs.source.manager, initialProfile);
      }
    });

    await t.test('blocked previews and ineligible blocks never create an attempt for that block', async () => {
      const baseline = await runs.source.transaction((manager) => decisions.findActiveProfile(manager));
      assert.ok(baseline);
      const beforeSwitch = await json(await preview(version.version.id, inputId), 201, forecastSet);
      const limitedProfile = randomUUID();
      const definition = {
        ...baseline.definition,
        policy: { ...baseline.definition.policy, id: randomUUID(), version: 2 },
        runtimes: baseline.definition.runtimes.map((runtime) => ({
          ...runtime,
          id: randomUUID(),
          version: 2,
          maxInputBytes: 16,
        })),
      };
      await runs.source.transaction(async (manager) => {
        await manager.query('UPDATE app.selection_profiles SET is_active = false WHERE id = $1', [baseline.id]);
        await manager.query('INSERT INTO app.selection_profiles VALUES ($1, $2, true)', [limitedProfile, definition]);
      });
      assert.equal(
        (
          await json(
            await submit({ ...original, request_key: randomUUID(), forecast_id: beforeSwitch.id }),
            409,
            safeError,
          )
        ).error.code,
        'FORECAST_STALE',
      );
      const blocked = await json(await preview(version.version.id, inputId), 201, forecastSet);
      assert.equal(blocked.recommended_priority, null);
      assert.equal(blocked.recommendation_reason, null);
      assert.ok(
        blocked.alternatives.every((item) => !item.launch_allowed && item.blocking_reason === 'NO_ELIGIBLE_RUNTIME'),
      );
      assert.equal(
        (await json(await submit({ ...original, request_key: randomUUID(), forecast_id: blocked.id }), 422, safeError))
          .error.code,
        'NO_ELIGIBLE_RUNTIME',
      );
      const growing = await json(
        await fetch(WORKFLOWS_ORIGIN + '/api/v1/workflows', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            request_key: randomUUID(),
            name: 'Expand header',
            graph: {
              nodes: [
                node('transform', { source: 'x', target: 'expanded_column_name' }),
                node('export', { delimiter: ',' }),
              ],
              edges: [{ source_client_id: 'transform', target_client_id: 'export' }],
            },
          }),
        }),
        201,
        published,
      );
      const smallInputId = await upload('x\n1\n');
      const initialEstimate = await json(await preview(growing.version.id, smallInputId), 201, forecastSet);
      assert.ok(initialEstimate.alternatives.every((item) => item.launch_allowed));
      const before = dispatched.length;
      const request = {
        workflow_version_id: growing.version.id,
        input_upload_id: smallInputId,
        forecast_id: initialEstimate.id,
        priority: original.priority,
        request_key: randomUUID(),
      };
      const run = await json(await submit(request), 201, acceptedRun);
      const final = await completed(run.run_id);
      assert.equal(final.run.status, 'FAILED');
      assert.equal(final.run.error_code, 'NO_ELIGIBLE_RUNTIME');
      assert.equal(dispatched.length, before + 1);
      const exportNode = growing.graph.nodes.find((item) => item.title === 'export');
      assert.ok(exportNode);
      const entry = (await history(growing.workflow.id)).items.find((item) => item.run_id === run.run_id);
      assert.equal(entry?.failure?.category, 'SELECTION');
      assert.equal(entry.failure.code, 'NO_ELIGIBLE_RUNTIME');
      assert.equal(entry.failure.node_id, exportNode.id);
      assert.equal(entry.failure.operation, 'export');
      assert.equal(entry.steps[1]?.selected_environment, null);
      const result = await json(await read('runs/' + run.run_id + '/nodes/' + exportNode.id), 200, nodeDetail);
      assert.equal(result.status, 'FAILED');
      assert.equal(result.status_reason, 'NO_ELIGIBLE_RUNTIME');
      assert.deepEqual(result.attempts, []);
      assert.equal(result.decisions.length, 1);
      assert.equal(result.decisions[0]?.input_upload_id, final.intermediate_files[0]?.upload.id);
      assert.equal(result.decisions[0]?.selected_candidate_id, null);
      assert.ok(
        result.decisions[0]?.candidates.every((item) => !item.eligible && item.exclusion_reason === 'INPUT_TOO_LARGE'),
      );
      await assert.rejects(
        runs.source.query('DELETE FROM app.selection_decisions WHERE execution_id = $1', [result.execution_id]),
        { code: '55000' },
      );
    });

    await t.test('a forecast can launch Filter → Export when only the filtered CSV fits Export', async () => {
      const active = await runs.source.transaction((manager) => decisions.findActiveProfile(manager));
      assert.ok(active);
      const definition = {
        ...active.definition,
        policy: { ...active.definition.policy, id: randomUUID(), version: 3 },
        runtimes: active.definition.runtimes.map((runtime) => ({
          ...runtime,
          id: randomUUID(),
          version: 3,
          maxInputBytes: runtime.environment === 'WORKER' ? 32 : 16,
          operations: runtime.operations.filter((item) =>
            runtime.environment === 'WORKER' ? item.code === 'filter' : item.code === 'export',
          ),
        })),
      };
      await runs.source.transaction(async (manager) => {
        await manager.query('UPDATE app.selection_profiles SET is_active = false WHERE id = $1', [active.id]);
        await manager.query('INSERT INTO app.selection_profiles VALUES ($1, $2, true)', [randomUUID(), definition]);
      });
      const shrinking = await json(
        await fetch(WORKFLOWS_ORIGIN + '/api/v1/workflows', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            request_key: randomUUID(),
            name: 'Filter before export',
            graph: {
              nodes: [
                node('filter', { column: 'price', operator: 'GT', value: 100 }),
                node('export', { delimiter: ',' }),
              ],
              edges: [{ source_client_id: 'filter', target_client_id: 'export' }],
            },
          }),
        }),
        201,
        published,
      );
      const csv = 'item,price\nAAAA,10\nBBBB,20\n';
      assert.equal(Buffer.byteLength(csv), 27);
      const uploadId = await upload(csv);
      const forecast = await json(await preview(shrinking.version.id, uploadId), 201, forecastSet);
      for (const alternative of forecast.alternatives) {
        assert.equal(alternative.launch_allowed, true);
        assert.equal(alternative.evidence_level, 'LIMITED');
        assert.ok(alternative.predicted_ms && alternative.predicted_cost);
        assert.match(alternative.uncertainty_note ?? '', /assumes an input size within runtime limits/);
      }
      const accepted = await json(
        await submit({
          workflow_version_id: shrinking.version.id,
          input_upload_id: uploadId,
          forecast_id: forecast.id,
          priority: 'BALANCED',
          request_key: randomUUID(),
        }),
        201,
        acceptedRun,
      );
      const final = await completed(accepted.run_id);
      assert.equal(final.run.status, 'SUCCEEDED');
      const output = await outputBytes(final);
      assert.equal(output, 'item,price\n');
      assert.equal(Buffer.byteLength(output), 11);
      const exportNode = shrinking.graph.nodes.find((item) => item.title === 'export');
      assert.ok(exportNode);
      const details = await json(await read('runs/' + accepted.run_id + '/nodes/' + exportNode.id), 200, nodeDetail);
      assert.equal(details.attempts[0]?.input.id, final.intermediate_files[0]?.upload.id);
      assert.equal(details.decisions[0]?.input_upload_id, details.attempts[0]?.input.id);
    });

    await t.test(
      'the AWS transport follows Selection and recovers a registered output after a lost callback',
      async (awsTest) => {
        const arn = 'arn:aws:states:eu-central-1:123456789012:stateMachine:visual-cloud-attempts';
        const token = randomBytes(32).toString('base64url');
        let mockOrigin = '';
        const adapter: unknown = load(
          resolve(process.env.BE06_EXECUTOR_DIST ?? '../visual-cloud-executors/dist', 'aws/aws-attempt.js'),
        );
        assert.ok(adapter && typeof adapter === 'object' && 'executeAwsAttempt' in adapter);
        assert.ok(typeof adapter.executeAwsAttempt === 'function');
        const execute = adapter.executeAwsAttempt;
        const stub = stepFunctionsStub({
          arn,
          uploadOrigin: UPLOADS_ORIGIN,
          async execute({ attempt_id, environment }) {
            await Reflect.apply(execute, undefined, [
              {
                RUNS_ORIGIN: http.origin,
                AWS_EXECUTOR_TOKEN: token,
                UPLOADS_ORIGIN: mockOrigin,
                UPLOADS_INTERNAL_TOKEN,
              },
              environment,
              { attempt_id, task_token: attempt_id },
            ]);
          },
        });
        servers.push(stub.server);
        mockOrigin = await listen(stub.server);
        const awsOverrides = {
          AWS_ENDPOINT_URL_SFN: mockOrigin,
          AWS_REGION: 'eu-central-1',
          AWS_ACCESS_KEY_ID: 'test',
          AWS_SECRET_ACCESS_KEY: 'test',
          AWS_MAX_ATTEMPTS: '1',
        };
        const previousEnvironment = Object.entries(awsOverrides).map(
          ([key]) => [key, process.env[key]] satisfies [string, string | undefined],
        );
        Object.assign(process.env, awsOverrides);
        try {
          await http.app.close();
          apps.delete(http.app);
          http = await startRuns({ AWS_STATE_MACHINE_ARN: arn, AWS_EXECUTOR_TOKEN: token });
          const localDispatches = dispatched.length;
          const unauthenticated = await fetch(http.origin + '/internal/v1/attempts/' + randomUUID() + '/claim', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ environment: 'LAMBDA' }),
          });
          await json(unauthenticated, 401, safeError);

          for (const environment of ['LAMBDA', 'WORKER', 'FARGATE']) {
            const profileId = randomUUID();
            const costModelId = randomUUID();
            await runs.source.transaction(async (manager) => {
              await manager.query('UPDATE app.selection_profiles SET is_active = false WHERE is_active');
              await manager.query('INSERT INTO app.selection_profiles VALUES ($1, $2, true)', [
                profileId,
                {
                  ...initialProfile.definition,
                  costModel: {
                    ...initialProfile.definition.costModel,
                    id: costModelId,
                    version: 2,
                    includesWorkerIdle: true,
                  },
                  runtimes: initialProfile.definition.runtimes
                    .filter((runtime) => runtime.environment === environment)
                    .map((runtime) => ({
                      ...runtime,
                      region: 'eu-central-1',
                      cpuUnits: runtime.environment === 'WORKER' ? 256 : runtime.cpuUnits,
                    })),
                },
              ]);
            });
            const request = { ...original, request_key: randomUUID(), forecast_id: undefined };
            const startIndex = stub.starts.length;
            const reads = stub.inputReads();
            const windowStart = new Date();
            if (environment === 'WORKER') {
              stub.loseCallback();
            }
            const run = await json(await submit(request), 201, acceptedRun);
            const final = await completed(run.run_id, 200);
            assert.equal(final.run.status, 'SUCCEEDED');
            assert.equal(await outputBytes(final), 'item,amount\nB,15\nC,25\n');
            assert.equal(stub.inputReads() - reads, 4);
            const dispatchedJobs = stub.starts.slice(startIndex);
            const entry = (await history()).items.find((item) => item.run_id === run.run_id);
            assert.deepEqual(
              entry?.steps.map((step) => step.selected_environment),
              dispatchedJobs.map((job) => job.environment),
            );
            assert.deepEqual(
              dispatchedJobs.map((job) => job.environment),
              Array(4).fill(environment),
            );
            assert.equal(new Set(dispatchedJobs.map((job) => job.attempt_id)).size, 4);
            assert.equal(final.measurements?.modeled_cost, null);
            assert.equal(final.measurements?.cost_model?.id, costModelId);
            for (const [index, job] of dispatchedJobs.entries()) {
              const execution = stub.executions.get(job.attempt_id);
              assert.ok(execution);
              assert.equal(execution.callbacks, 1);
              if (environment === 'WORKER' && index === 0) {
                assert.equal(execution.status, 'RUNNING');
                assert.equal(execution.attempts.length, 3);
                assert.equal(execution.attempts.filter((attempt) => attempt.status === 'rejected').length, 1);
              }
            }

            const firstNode = final.nodes[0];
            const firstJob = dispatchedJobs[0];
            assert.ok(firstNode && firstJob);
            const measureFirstAttempt = async () => {
              const details = await json(
                await read('runs/' + run.run_id + '/nodes/' + firstNode.node_id),
                200,
                nodeDetail,
              );
              return details.attempts[0]?.measurements;
            };
            const before = await measureFirstAttempt();
            assert.ok(before?.processing_ms !== null && before?.processing_ms !== undefined);
            assert.ok(before.actual_cpu_seconds !== null);
            assert.equal(before.peak_memory_bytes, null);
            assert.equal(before.billed_ms, null);
            const measurementUrl = http.origin + '/internal/v1/attempts/' + firstJob.attempt_id + '/measurements';
            const foreignEnvironment = environment === 'LAMBDA' ? 'FARGATE' : 'LAMBDA';
            await json(
              await fetch(measurementUrl, {
                method: 'POST',
                headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
                body: JSON.stringify({ contract_version: 1, environment: foreignEnvironment, processing_ms: 20 }),
              }),
              404,
              safeError,
            );

            if (environment === 'WORKER') {
              const second = await json(await submit({ ...request, request_key: randomUUID() }), 201, acceptedRun);
              const secondFinal = await completed(second.run_id, 200);
              assert.equal(secondFinal.measurements?.unavailable_reason, 'WORKER_OBSERVATION_WINDOW_UNAVAILABLE');
              const window = {
                stateMachineArn: arn,
                selectionProfileId: profileId,
                startsAt: windowStart,
                endsAt: new Date(),
                provisionedWorkerMs: 60_000,
              };
              const [closed, replay] = await Promise.all([
                repository.closeWorkerObservationWindow(window),
                repository.closeWorkerObservationWindow(window),
              ]);
              assert.deepEqual(replay, closed);
              assert.equal(closed.unallocatedIdleCost, '0.000000000');
              const nano = (cost: string) => BigInt(cost.replace('.', ''));
              let totalIdleNano = 0n;
              let totalRunNano = 0n;
              for (const runId of [run.run_id, second.run_id]) {
                const updated = await json(await read('runs/' + runId), 200, snapshot);
                const measurement = updated.measurements;
                assert.ok(measurement?.modeled_cost && measurement.allocated_idle_cost);
                const idleNano = nano(measurement.allocated_idle_cost);
                assert.ok(idleNano > 0n);
                totalIdleNano += idleNano;
                totalRunNano += nano(measurement.modeled_cost);
              }
              assert.equal(totalIdleNano, nano(closed.idleCost));
              assert.equal(totalRunNano, 2n * 100_000n + 30n * 60_000n);
              await assert.rejects(repository.closeWorkerObservationWindow({ ...window, provisionedWorkerMs: 1 }));
              const empty = await repository.closeWorkerObservationWindow({
                ...window,
                startsAt: new Date(windowStart.getTime() - 1500),
                endsAt: new Date(windowStart.getTime() - 500),
                provisionedWorkerMs: 1000,
              });
              assert.equal(empty.unallocatedIdleCost, empty.idleCost);
              assert.equal(empty.idleCost, '0.000030000');
            } else {
              const billedMs = environment === 'LAMBDA' ? 100 : 60_000;
              for (const job of dispatchedJobs.slice(1)) {
                assert.ok(await repository.recordAttemptObservation({ attemptId: job.attempt_id }, { billedMs }));
              }
              const pending = await json(await read('runs/' + run.run_id), 200, snapshot);
              assert.equal(pending.measurements?.modeled_cost, null);
              const events = readRunEvents(
                await connect(
                  http.origin + '/api/v1/runs/' + run.run_id + '/events?after_revision=' + pending.revision,
                ),
              );
              try {
                assert.ok(
                  await repository.recordAttemptObservation(
                    { attemptId: firstJob.attempt_id },
                    { billedMs, peakMemoryBytes: 0, processingMs: 123_456 },
                  ),
                );
                const observed = await events.next();
                assert.ok(!observed.done);
                const expected = environment === 'LAMBDA' ? '0.000104800' : '0.028900000';
                assert.equal(observed.value.snapshot.measurements?.modeled_cost, expected);
                assert.equal(observed.value.snapshot.measurements?.allocated_idle_cost, null);
                const after = await measureFirstAttempt();
                assert.equal(after?.processing_ms, before.processing_ms);
                assert.equal(after?.peak_memory_bytes, 0);
                assert.equal(after?.billed_ms, billedMs);
                assert.ok(
                  await repository.recordAttemptObservation(
                    { attemptId: firstJob.attempt_id },
                    { billedMs: billedMs * 2, peakMemoryBytes: 256 },
                  ),
                );
                assert.deepEqual(await measureFirstAttempt(), after);
                assert.equal(
                  (await json(await read('runs/' + run.run_id), 200, snapshot)).revision,
                  observed.value.snapshot.revision,
                );
              } finally {
                await events.return(undefined);
              }
            }

            stub.failEnvironment();
            const rejected = await json(await submit({ ...request, request_key: randomUUID() }), 201, acceptedRun);
            const failed = await completed(rejected.run_id);
            assert.equal(failed.run.error_code, 'EXECUTOR_ENVIRONMENT_FAILED');
            assert.deepEqual(
              failed.nodes.map((item) => item.status),
              ['FAILED', 'SKIPPED', 'SKIPPED', 'SKIPPED'],
            );
            assert.deepEqual(failed.results, []);
          }
          await awsTest.test('a stalled measurement request does not consume the callback deadline', async () => {
            const startIndex = stub.starts.length;
            const realFetch = globalThis.fetch;
            const observation: { signal?: AbortSignal } = {};
            const monitor = awsTest.mock.method(
              globalThis,
              'fetch',
              (input: Parameters<typeof realFetch>[0], init?: RequestInit): Promise<Response> => {
                const attemptId = stub.starts[startIndex]?.attempt_id;
                if (!attemptId || input !== http.origin + '/internal/v1/attempts/' + attemptId + '/measurements') {
                  return realFetch(input, init);
                }
                const signal = init?.signal;
                assert.ok(signal);
                observation.signal = signal;
                return new Promise<Response>((_, reject) => {
                  const abort = () => reject(new Error('Measurement request canceled'));
                  signal.addEventListener('abort', abort, { once: true });
                });
              },
            );
            try {
              const run = await json(
                await submit({ ...original, request_key: randomUUID(), forecast_id: undefined }),
                201,
                acceptedRun,
              );
              const startDeadline = AbortSignal.timeout(5000);
              while (!observation.signal) {
                await wait(10, undefined, { signal: startDeadline });
              }
              const measurement = observation.signal;
              const [firstJob] = stub.starts.slice(startIndex);
              assert.ok(firstJob);
              const deadline = AbortSignal.timeout(1000);
              while (stub.executions.get(firstJob.attempt_id)?.status !== 'SUCCEEDED' || !measurement.aborted) {
                await wait(10, undefined, { signal: deadline });
              }
              assert.equal(stub.executions.get(firstJob.attempt_id)?.callbacks, 1);
              assert.equal((await completed(run.run_id, 200)).run.status, 'SUCCEEDED');
            } finally {
              monitor.mock.restore();
            }
          });
          await awsTest.test(
            'CSV research preserves group outcomes and calibrates using only verified calibration runs',
            async (researchTest) => {
              const directory = join(storageDir, 'research');
              const deployment = join(storageDir, 'deployment.json');
              await writeFile(
                deployment,
                JSON.stringify({
                  dataOrigin: 'SYNTHETIC',
                  backendRevision: '0'.repeat(40),
                  executorsRevision: '1'.repeat(40),
                  deploymentRevision: 'step-functions-stub',
                }),
              );
              const manager = runs.source.manager;
              const baseline = {
                id: randomUUID(),
                definition: {
                  ...initialProfile.definition,
                  costModel: {
                    ...initialProfile.definition.costModel,
                    id: randomUUID(),
                    version: 2,
                    includesWorkerIdle: true,
                  },
                  runtimes: initialProfile.definition.runtimes.map((runtime) => ({
                    ...runtime,
                    region: 'eu-central-1',
                  })),
                },
              };
              await researchStore.activateProfile(manager, baseline);
              const client = await researchClient.ResearchClient.connect({
                APP_ORIGIN,
                AUTH_ORIGIN,
                WORKFLOWS_ORIGIN,
                UPLOADS_ORIGIN,
                RESEARCH_RUNS_ORIGIN: http.origin,
                AWS_STATE_MACHINE_ARN: arn,
                RESEARCH_EMAIL: owner.email,
                RESEARCH_PASSWORD: password,
              });
              stub.loseCallback();
              await researchTest.test('image plan, calibrated routes and a held-out large image', () =>
                verifyImageStudy(
                  storageDir,
                  manager,
                  client,
                  { stateMachineArn: arn, databaseName: runs.config.DB_DATABASE },
                  deployment,
                ),
              );
              await research.prepare(
                directory,
                manager,
                client,
                { stateMachineArn: arn, databaseName: runs.config.DB_DATABASE },
                deployment,
              );
              const completePlan = await researchStore.readDocument(
                directory,
                'plan.json',
                researchProtocol.planDocument,
              );
              const evaluation = completePlan.conditions.filter(({ split }) => split === 'EVALUATION');
              assert.equal(evaluation.length, 24);
              assert.equal(evaluation.filter(({ exclusion }) => exclusion !== null).length, 0);
              const phaseCount = (dataset: string) =>
                completePlan.schedule
                  .filter(({ conditionId }) => conditionId.startsWith(dataset))
                  .reduce((count, { requestKeys }) => count + requestKeys.length, 0);
              assert.equal(phaseCount('CALIBRATION'), 30);
              assert.equal(phaseCount('EVALUATION'), 240);
              assert.equal(new Set(completePlan.fixtures.map(({ inputSha256 }) => inputSha256)).size, 4);
              const calibration = completePlan.schedule.find(
                ({ conditionId }) => conditionId === 'CALIBRATION-SMALL-ISOLATED-WORKER_ONLY',
              );
              const grouped = completePlan.schedule.find(
                ({ conditionId }) => conditionId === 'EVALUATION-SMALL-GROUPED-AUTO_BALANCED',
              );
              const next = completePlan.schedule.find(
                ({ conditionId }) => conditionId === 'EVALUATION-SMALL-ISOLATED-AUTO_CHEAPEST',
              );
              const interruptedKey = grouped?.requestKeys[2];
              const nextKey = next?.requestKeys[0];
              assert.ok(calibration && grouped && next && interruptedKey && nextKey);
              const plan = { ...completePlan, schedule: [calibration, grouped, next] };
              const params = { directory, plan, manager, client, automatic: null };
              const windowStart = new Date();
              await assert.rejects(research.runSplit(params, 'EVALUATION'), /Freeze the calibration/);
              await research.runSplit(params, 'CALIBRATION');
              assert.equal((await researchStore.activeProfile(manager))?.id, baseline.id);
              const calibrated = researchReport.calibrate(plan, await researchStore.readTrials(directory, plan));
              assert.equal(calibrated.profile.definition.observations.length, 4);
              assert.ok(
                Object.values(calibrated.sources)
                  .flat()
                  .every(({ requestKey }) => calibration.requestKeys.includes(requestKey)),
              );
              const evaluationParams = { ...params, automatic: calibrated.profile };
              const submitTrial = client.submit.bind(client);
              const submitted: string[] = [];
              const launch = researchTest.mock.method(
                client,
                'submit',
                async (request: Parameters<typeof submitTrial>[0]) => {
                  submitted.push(request.requestKey);
                  if (request.requestKey === interruptedKey) {
                    throw new Error('runs: HTTP request failed or timed out');
                  }
                  if (request.requestKey === nextKey && submitted.filter((key) => key === nextKey).length === 1) {
                    throw new researchClient.ResearchHttpError(408, 'HTTP_ERROR', 'runs');
                  }
                  return submitTrial(request);
                },
              );
              stub.failEnvironment();
              await assert.rejects(research.runSplit(evaluationParams, 'EVALUATION'), /uncertain or incompatible run/);
              assert.deepEqual(submitted, grouped.requestKeys);
              const beforeResume = await researchStore.readTrials(directory, plan);
              assert.equal(beforeResume.size, 4);
              const phaseBeforeResume: unknown = JSON.parse(
                await readFile(join(directory, 'evaluation-phase.json'), 'utf8'),
              );
              const originalPhase = z
                .object({ startedAt: z.string(), finishedAt: z.string(), error: z.string() })
                .parse(phaseBeforeResume);
              // Reproduce a phase file written by the original, non-resumable CLI.
              await researchStore.writeDocument(directory, 'evaluation-phase.json', {
                ...originalPhase,
                completed: false,
              });
              await research.refreshTrials(evaluationParams);
              await assert.rejects(research.runSplit(evaluationParams, 'EVALUATION'), /uncertain or incompatible run/);
              await research.runSplit(evaluationParams, 'EVALUATION');
              await research.runSplit(evaluationParams, 'EVALUATION');
              assert.deepEqual(submitted, [...grouped.requestKeys, nextKey, nextKey]);
              launch.mock.restore();
              const resumedPhase: unknown = JSON.parse(
                await readFile(join(directory, 'evaluation-phase.json'), 'utf8'),
              );
              assert.deepEqual(
                z.object({ startedAt: z.string(), completed: z.boolean(), nextCohort: z.int() }).parse(resumedPhase),
                {
                  startedAt: originalPhase.startedAt,
                  completed: true,
                  nextCohort: 2,
                },
              );
              const windowEnd = new Date();
              await repository.closeWorkerObservationWindow({
                stateMachineArn: arn,
                selectionProfileId: plan.fixedProfiles.WORKER_ONLY.id,
                startsAt: windowStart,
                endsAt: windowEnd,
                provisionedWorkerMs: windowEnd.getTime() - windowStart.getTime(),
              });
              await research.refreshTrials(evaluationParams);
              const trials = await researchStore.readTrials(directory, plan);
              assert.equal(trials.size, 5);
              for (const key of grouped.requestKeys) {
                assert.equal(trials.get(key)?.acceptedRunId, beforeResume.get(key)?.acceptedRunId);
              }
              assert.equal(trials.get(interruptedKey)?.stoppedSubmission, 'INTERRUPTED_GROUP');
              const report = researchReport.buildReport(plan, trials, calibrated.profile);
              const row = report.evaluation.find(({ id }) => id === grouped.conditionId);
              assert.ok(row);
              assert.equal(row.trialsTotal, 3);
              assert.equal(row.failed, 1);
              assert.equal(row.verifiedCorrect, 1);
              assert.equal(row.interruptedGroupSubmissions, 1);
              assert.equal(row.timeSampleCount, 0);
              assert.equal(row.costSampleCount, 0);
              assert.equal(row.medianEndToEndMs, null);
              assert.equal(row.meanModeledCost, null);
              assert.equal(row.fallbackRuns, 1);
              assert.equal(row.incompleteGroups.length, 1);
              const [incomplete] = row.incompleteGroups;
              assert.ok(incomplete);
              assert.equal(incomplete.acceptedRuns, 2);
              assert.deepEqual(incomplete.requestKeys, grouped.requestKeys);
              assert.equal(incomplete.missingSubmissions[0]?.requestKey, interruptedKey);
              assert.equal(incomplete.missingSubmissions[0]?.reason, 'INTERRUPTED_GROUP');
              assert.ok(
                incomplete.missingSubmissions[0]?.errors.includes(
                  'Submission omitted because the grouped arrival was interrupted',
                ),
              );
              assert.match(researchReport.renderReport(report), /Runs accepted 2 of 3.*interrupted group/);
              const correct = grouped.requestKeys.find(
                (key) => trials.get(key)?.observations.at(-1)?.verification === 'PASSED',
              );
              assert.ok(correct);
              const measurements = trials.get(correct)?.observations.at(-1)?.snapshot?.measurements;
              assert.ok(measurements && measurements.end_to_end_ms !== null && measurements.modeled_cost !== null);
              assert.equal(
                row.trials.find(({ requestKey }) => requestKey === correct)?.evidence,
                `trials/${correct}.json`,
              );

              // Add a complete group to the same report row to verify the exclusion is limited to one group.
              const mixedTrials = new Map(trials);
              const completeGroupKeys = [...grouped.requestKeys.filter((key) => key !== interruptedKey), nextKey].map(
                (key) => {
                  const trial = trials.get(key);
                  const observation = trial?.observations.at(-1);
                  assert.ok(trial && observation?.snapshot);
                  const requestKey = randomUUID();
                  const runId = randomUUID();
                  mixedTrials.set(requestKey, {
                    ...trial,
                    conditionId: grouped.conditionId,
                    requestKey,
                    acceptedRunId: observation.snapshot.run.status === 'FAILED' ? null : runId,
                    observations: [
                      {
                        ...observation,
                        runId,
                        snapshot: { ...observation.snapshot, run: { ...observation.snapshot.run, id: runId } },
                      },
                    ],
                  });
                  return requestKey;
                },
              );
              const mixedPlan = {
                ...plan,
                schedule: [...plan.schedule, { conditionId: grouped.conditionId, requestKeys: completeGroupKeys }],
              };
              const mixed = researchReport
                .buildReport(mixedPlan, mixedTrials, calibrated.profile)
                .evaluation.find(({ id }) => id === grouped.conditionId);
              assert.equal(mixed?.trialsTotal, 6);
              assert.equal(mixed?.timeSampleCount, 2);
              assert.equal(mixed?.costSampleCount, 2);
              assert.deepEqual(mixed?.incompleteGroups, row.incompleteGroups);

              const isolatedRow = report.evaluation.find(({ id }) => id === next.conditionId);
              assert.ok(isolatedRow);
              assert.equal(isolatedRow.timeSampleCount, 1);
              assert.equal(isolatedRow.costSampleCount, 1);
              const snapshot = researchTest.mock.method(client, 'snapshot', () =>
                Promise.reject(new Error('Runs snapshot request timed out')),
              );
              await research.refreshTrials(evaluationParams);
              snapshot.mock.restore();
              const afterTimeout = await researchStore.readTrials(directory, plan);
              const after = researchReport.buildReport(plan, afterTimeout, calibrated.profile);
              assert.deepEqual(
                after.evaluation.find(({ id }) => id === grouped.conditionId),
                row,
              );
              assert.deepEqual(
                after.evaluation.find(({ id }) => id === next.conditionId),
                isolatedRow,
              );
              assert.deepEqual(afterTimeout.get(correct)?.observations.at(-1)?.errors, [
                'Runs snapshot request timed out',
              ]);
              assert.deepEqual(
                researchReport
                  .calibrate(plan, trials)
                  .profile.definition.observations.map(({ sampleCount }) => sampleCount),
                [1, 1, 1, 1],
              );
            },
          );
          await awsTest.test('Uploads 503 allows AWS polling and settles the attempt at its deadline', async () => {
            await http.app.close();
            apps.delete(http.app);
            http = await startRuns({
              AWS_STATE_MACHINE_ARN: arn,
              AWS_EXECUTOR_TOKEN: token,
              UPLOADS_ORIGIN: mockOrigin,
            });
            stub.failOutputReads();
            stub.failEnvironment();
            const startIndex = stub.starts.length;
            const run = await json(
              await submit({ ...original, request_key: randomUUID(), forecast_id: undefined }),
              201,
              acceptedRun,
            );
            const followUpPoll = () => {
              const started = stub.starts[startIndex];
              return started && stub.descriptions.filter((id) => id === started.attempt_id).length >= 2
                ? started
                : null;
            };
            for (let poll = 0; poll < 80 && !followUpPoll(); poll++) {
              await wait(100);
            }
            const started = followUpPoll();
            assert.ok(started, 'Runs must query Step Functions even when the registered output cannot be read');
            await runs.source.query(
              "UPDATE app.task_attempts SET started_at = NOW() - INTERVAL '11 minutes' WHERE id = $1",
              [started.attempt_id],
            );
            const failed = await completed(run.run_id);
            assert.equal(failed.run.status, 'FAILED');
            assert.equal(failed.run.error_code, 'EXECUTOR_ENVIRONMENT_FAILED');
            assert.deepEqual(
              failed.nodes.map((item) => item.status),
              ['FAILED', 'SKIPPED', 'SKIPPED', 'SKIPPED'],
            );
            assert.deepEqual(failed.results, []);
            assert.equal(stub.starts.length, startIndex + 1);
          });
          assert.equal(dispatched.length, localDispatches);
        } finally {
          for (const [key, value] of previousEnvironment) {
            if (value === undefined) {
              delete process.env[key];
            } else {
              process.env[key] = value;
            }
          }
        }
      },
    );

    await t.test('legacy runs survive migrations and their SSE cursors resync', async () => {
      const { source: legacy, config } = await provision((settings) =>
        runsDatabase
          .runsDataSource(settings)
          .setOptions({ migrations: [originalRunsMigration.CreateRuns1796515200003] }),
      );
      const runId = randomUUID();
      const noHistoryRunId = randomUUID();
      const executionId = randomUUID();
      const attemptId = randomUUID();
      const old = await repository.getSnapshot({ ownerId, id: saved.run.id });
      assert.ok(old);
      await legacy.query(
        `INSERT INTO app.runs
         (id, owner_id, workflow_version_id, input_upload_id, request_key, priority, workflow_snapshot, input_snapshot,
          revision)
         VALUES ($1, $2, $3, $4, $5, 'BALANCED', $6, $7, 3)`,
        [
          runId,
          ownerId,
          old.run.workflowVersionId,
          old.run.inputUploadId,
          randomUUID(),
          old.run.workflow,
          { ...old.run.input, availability: { can_download: false, reason: 'DOWNLOAD_NOT_AVAILABLE' } },
        ],
      );
      await legacy.query(
        'INSERT INTO app.node_executions (id, run_id, node_id, position, operation) VALUES ($1, $2, $3, 0, $4)',
        [executionId, runId, exportNode.id, { code: 'export', version: 1, parameters: { delimiter: ';' } }],
      );
      await legacy.query(
        "INSERT INTO app.task_attempts (id, execution_id, input_upload_id, input_delimiter) VALUES ($1, $2, $3, ',')",
        [attemptId, executionId, old.run.inputUploadId],
      );
      const previous = await runsDatabase
        .runsDataSource(config)
        .setOptions({
          migrations: [
            originalRunsMigration.CreateRuns1796515200003,
            originalSelectionMigration.AddRuntimeSelection1796515200004,
          ],
        })
        .initialize();
      sources.push(previous);
      assert.equal((await previous.runMigrations()).length, 1);
      const profile = await previous.transaction((manager) => decisions.findActiveProfile(manager));
      assert.ok(profile);
      const previousSelection = new selectionService.SelectionService(previous, decisions);
      const stored = await previous.transaction((manager) =>
        previousSelection.selectRuntime(manager, {
          executionId,
          attempt: 1,
          input: old.run.input,
          operation: operationTypes.operation.parse({ code: 'export', version: 1, parameters: { delimiter: ';' } }),
          priority: 'BALANCED',
          profileId: profile.id,
        }),
      );
      await previous.query('UPDATE app.task_attempts SET selection_decision_id = $2 WHERE id = $1', [
        attemptId,
        stored.id,
      ]);
      const previousBlocked = await previousSelection.forecast({
        ownerId,
        workflowVersionId: old.run.workflowVersionId,
        input: { ...old.run.input, size_bytes: 10 * 1024 * 1024 + 1 },
        steps: [
          {
            nodeId: exportNode.id,
            operation: operationTypes.operation.parse({ code: 'export', version: 1, parameters: {} }),
          },
        ],
      });
      assert.ok(previousBlocked.alternatives.every((alternative) => !alternative.launchAllowed));
      await previous.query(
        "UPDATE app.runs SET status = 'FAILED', finished_at = accepted_at + INTERVAL '1 second' WHERE id = $1",
        [runId],
      );
      await previous.query(
        `INSERT INTO app.runs
           (id, owner_id, workflow_version_id, input_upload_id, request_key, priority, workflow_snapshot,
            input_snapshot, revision, status, accepted_at, finished_at)
         SELECT $2, owner_id, workflow_version_id, input_upload_id, $3, priority, workflow_snapshot,
                input_snapshot, revision, status, accepted_at, finished_at
         FROM app.runs WHERE id = $1`,
        [runId, noHistoryRunId, randomUUID()],
      );
      const beforeRepair = runsDatabase.runsDataSource(config);
      const migrations = beforeRepair.options.migrations;
      assert.ok(Array.isArray(migrations));
      beforeRepair.setOptions({
        migrations: migrations.filter(
          (migration) => migration !== measurementRepair.PublishBackfilledRunMeasurements1796515200009,
        ),
      });
      await beforeRepair.initialize();
      sources.push(beforeRepair);
      assert.equal((await beforeRepair.runMigrations()).length, 7);
      const beforeRepairRepository = new runsRepository.RunsRepository(
        beforeRepair,
        new runMeasurementsRepository.RunMeasurementsRepository(),
      );
      const backfilled = await beforeRepairRepository.getSnapshot({ ownerId, id: runId });
      assert.equal(backfilled?.run.revision, 3);
      assert.equal(backfilled?.measurements?.endToEndMs, 1000);
      await beforeRepair.query('INSERT INTO app.run_snapshot_events (run_id, revision, snapshot) VALUES ($1, $2, $3)', [
        runId,
        backfilled.run.revision,
        {
          observedAt: backfilled.observedAt,
          run: { ...backfilled.run, cancellationEnabled: undefined, cancelRequestedAt: undefined },
          nodes: backfilled.nodes,
        },
      ]);
      const upgraded = await runsDatabase.runsDataSource(config).initialize();
      sources.push(upgraded);
      assert.equal((await upgraded.runMigrations()).length, 1);
      assert.equal((await upgraded.runMigrations()).length, 0);
      const upgradedRepository = new runsRepository.RunsRepository(
        upgraded,
        new runMeasurementsRepository.RunMeasurementsRepository(),
      );
      assert.equal((await upgradedRepository.getSnapshot({ ownerId, id: runId }))?.run.policyVersionId, null);
      assert.equal((await upgradedRepository.getSnapshot({ ownerId, id: runId }))?.measurements?.endToEndMs, 1000);
      const legacyApp = await runsApp.createRunsApp({ ...settings, ...config });
      apps.add(legacyApp);
      try {
        await legacyApp.listen(0, '127.0.0.1');
        const origin = await legacyApp.getUrl();
        const legacyPage = await json(
          await fetch(origin + '/api/v1/runs?workflow_id=' + old.run.workflow.id, { headers }),
          200,
          historyPage,
        );
        assertResponse(historyContract, legacyPage);
        assert.equal(legacyPage.items.length, 2);
        const selected = stored.candidates.find((candidate) => candidate.id === stored.selectedCandidateId);
        assert.ok(selected);
        assert.equal(
          legacyPage.items.find((item) => item.run_id === runId)?.steps[0]?.selected_environment,
          selected.runtimeConfiguration.environment,
        );
        assert.deepEqual(legacyPage.items.find((item) => item.run_id === noHistoryRunId)?.steps, []);
        for (const [id, cursor, eventName] of [
          [runId, 3, 'run_snapshot'],
          [runId, 1, 'resync'],
          [noHistoryRunId, 3, 'resync'],
        ] satisfies [string, number, string][]) {
          const events = readRunEvents(await connect(origin + '/api/v1/runs/' + id + '/events', cookie, cursor));
          try {
            const firstEvent = await events.next();
            assert.ok(!firstEvent.done);
            assert.equal(firstEvent.value.name, eventName);
            assert.equal(firstEvent.value.snapshot.revision, 4);
            assert.equal(firstEvent.value.snapshot.measurements?.end_to_end_ms, 1000);
            assert.equal(firstEvent.value.snapshot.workflow.version.id, old.run.workflowVersionId);
            assert.deepEqual(firstEvent.value.snapshot.input.availability, { can_download: true, reason: null });
          } finally {
            await events.return(undefined);
          }
        }
      } finally {
        await legacyApp.close();
        apps.delete(legacyApp);
      }
      const node = await upgradedRepository.findNode({ ownerId, runId, nodeId: exportNode.id });
      assert.ok(node?.attempt);
      assert.equal(node.attempt.id, attemptId);
      assert.equal(node.attempt.selectionDecisionId, stored.id);
      assert.deepEqual(node.decisions, [stored]);
      const validity: unknown = await upgraded.query(
        'SELECT expires_at <= clock_timestamp() AS expired FROM app.workflow_forecasts WHERE id = $1',
        [previousBlocked.id],
      );
      assert.deepEqual(validity, [{ expired: true }]);
      await assert.rejects(
        upgraded.query('UPDATE app.selection_decisions SET attempt = 2 WHERE id = $1', [stored.id]),
        { code: '55000' },
      );
    });
  },
);

await test('resize dimensions round exact halves up and never enlarge', () => {
  for (const [width, height, max_width, max_height, w, h] of resizeCases) {
    assert.deepEqual(imageContract.resizedDimensions({ width, height }, { max_width, max_height }), {
      width: w,
      height: h,
    });
  }
});

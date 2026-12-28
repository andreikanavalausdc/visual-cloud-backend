import 'reflect-metadata';

import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import sharp from 'sharp';
import { DataSource } from 'typeorm';
import { z } from 'zod';

import uploadsApp from '../apps/uploads/src/app.module.js';
import uploadsDatabase from '../apps/uploads/src/configs/uploads-data-source.js';
import uploadTypes from '../apps/uploads/src/domain/upload/constants/upload.constants.js';
import uploadsEntity from '../apps/uploads/src/domain/upload/entities/upload.schema.js';
import uploadsRepository from '../apps/uploads/src/domain/upload/repositories/uploads.repository.js';
import databaseConfig from '../libs/shared/src/configs/database.config.js';
import { animatedPng, invalidPngs, splitPng } from './png-fixtures.mjs';
import { verifyUploadRetentionMigration } from './upload-retention-migration.cases.mjs';

const uploadResponse = z.object({
  id: z.uuid(),
  original_name: z.string(),
  media_kind: z.literal('CSV'),
  size_bytes: z.number(),
  decoded_pixels: z.null(),
  state: z.literal('COMPLETE'),
  created_at: z.iso.datetime(),
  expires_at: z.iso.datetime(),
  availability: z.object({ can_download: z.literal(true), reason: z.null() }),
  validation: z.object({ state: z.literal('PASSED'), safe_message: z.null() }),
});
const outputReference = z.strictObject({ upload_id: z.uuid() });

function assertRetention(file: { created_at: string; expires_at: string }) {
  assert.equal(Date.parse(file.expires_at) - Date.parse(file.created_at), 720 * 60 * 60 * 1000);
}

async function readUpload(response: Response, status: number): Promise<z.infer<typeof uploadResponse>> {
  assert.equal(response.status, status);
  const payload: unknown = await response.json();
  assert.ok(payload && typeof payload === 'object' && !('storage_key' in payload) && !('sha256' in payload));
  const file = uploadResponse.parse(payload);
  assertRetention(file);
  return file;
}

async function assertError(response: Response, status: number, code: string): Promise<void> {
  assert.equal(response.status, status);
  const payload: unknown = await response.json();
  assert.equal(z.object({ error: z.object({ code: z.string() }) }).parse(payload).error.code, code);
}

async function assertAttachment(response: Response, name: string, type: string, bytes: Buffer): Promise<void> {
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), type);
  assert.equal(response.headers.get('content-disposition'), 'attachment; filename="' + name + '"');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('content-range'), null);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
}

function address(server: { address(): unknown }): string {
  const value = z.object({ port: z.number() }).parse(server.address());
  return 'http://127.0.0.1:' + value.port;
}

await test('BE-05 Uploads over HTTP, PostgreSQL and a private file directory', async (t) => {
  const base = databaseConfig.databaseEnvironment.parse(process.env);
  const dbName = 'be05_uploads_' + randomBytes(6).toString('hex');
  const admin = await new DataSource({ type: 'postgres', ...databaseConfig.databaseOptions(base) }).initialize();
  await admin.query('CREATE DATABASE ' + dbName);
  const storageDir = await mkdtemp(join(tmpdir(), 'be05-uploads-'));
  const ownerId = randomUUID();
  const otherId = randomUUID();
  const token = randomBytes(32).toString('base64url');
  const ownerCookie = 'vcp_session=' + randomBytes(32).toString('base64url');
  const otherCookie = 'vcp_session=' + randomBytes(32).toString('base64url');
  const authServer = createServer((request, response) => {
    const cookie = request.headers.cookie;
    if (request.url === '/api/v1/auth/session' && (cookie === ownerCookie || cookie === otherCookie)) {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ user: { id: cookie === ownerCookie ? ownerId : otherId } }));
    } else {
      response.writeHead(401).end();
    }
  });
  const settings = { ...base, DB_DATABASE: dbName };
  const db = uploadsDatabase.uploadsDataSource(settings);
  const apps = new Set<{ close(): Promise<void> }>();
  t.after(async () => {
    try {
      await Promise.all([...apps].map((app) => app.close()));
      if (db.isInitialized) {
        await db.destroy();
      }
      await admin.query('DROP DATABASE ' + dbName);
    } finally {
      authServer.close();
      await Promise.all([admin.destroy(), rm(storageDir, { recursive: true, force: true })]);
    }
  });
  await new Promise<void>((ready, reject) => {
    authServer.once('error', reject).listen(0, '127.0.0.1', ready);
  });

  await t.test('NFR08 backfills only missing dates and accepts old writers across DST changes', () =>
    verifyUploadRetentionMigration(admin, settings),
  );
  await db.initialize();
  assert.equal((await db.runMigrations()).length, 4);
  assert.equal((await db.runMigrations()).length, 0);
  const uploads = db.getRepository(uploadsEntity.uploadSchema);
  const appOrigin = 'http://127.0.0.1:3800';
  async function startApp() {
    const app = await uploadsApp.createUploadsApp({
      ...settings,
      APP_ORIGIN: appOrigin,
      AUTH_ORIGIN: address(authServer),
      APP_PORT: 3003,
      UPLOADS_STORAGE_DIR: storageDir,
      UPLOADS_INTERNAL_TOKEN: token,
    });
    apps.add(app);
    await app.listen(0, '127.0.0.1');
    return app;
  }

  let app = await startApp();
  let origin = await app.getUrl();
  const publicPath = '/api/v1/uploads';
  const content = 'id,price\r\n1,30\r\n';
  const requestKey = randomUUID();
  const authorization = 'Bearer ' + token;
  const authHeaders = { Authorization: authorization };
  const ownerHeaders = { Cookie: ownerCookie };

  function send(
    key: string,
    value: string | Uint8Array<ArrayBuffer> = content,
    name = 'input.csv',
    browserOrigin = appOrigin,
  ): Promise<Response> {
    const form = new FormData();
    form.set('upload_request_key', key);
    form.set('file', new Blob([value]), name);
    return fetch(origin + publicPath, {
      method: 'POST',
      headers: { Cookie: ownerCookie, Origin: browserOrigin },
      body: form,
    });
  }

  function lookup(key: string, cookie = ownerCookie): Promise<Response> {
    return fetch(origin + publicPath + '/by-request/' + key, { headers: { Cookie: cookie } });
  }

  await t.test('rejects unfinished multipart bodies without metadata or bytes', async () => {
    await assertError(await lookup(requestKey), 404, 'RESOURCE_UNAVAILABLE');
    const boundary = 'be05-unterminated';
    const body =
      '--' +
      boundary +
      '\r\nContent-Disposition: form-data; name="upload_request_key"\r\n\r\n' +
      requestKey +
      '\r\n--' +
      boundary +
      '\r\nContent-Disposition: form-data; name="file"; filename="input.csv"\r\n\r\n' +
      content;
    const response = await fetch(origin + publicPath, {
      method: 'POST',
      headers: { ...ownerHeaders, Origin: appOrigin, 'Content-Type': 'multipart/form-data; boundary=' + boundary },
      body,
    });
    await assertError(response, 400, 'INVALID_REQUEST');

    const checkedSession = new Promise<void>((ready) => authServer.once('request', () => ready()));
    const interrupted = request(origin + publicPath, {
      method: 'POST',
      headers: {
        ...ownerHeaders,
        Origin: appOrigin,
        'Content-Type': 'multipart/form-data; boundary=' + boundary,
        'Content-Length': Buffer.byteLength(body) + 100,
      },
    });
    const closed = new Promise<void>((ready) => interrupted.once('close', ready));
    interrupted.on('error', () => undefined);
    interrupted.write(body);
    await checkedSession;
    interrupted.destroy();
    await closed;
    await assertError(await lookup(requestKey), 404, 'RESOURCE_UNAVAILABLE');
    assert.equal(await uploads.count(), 0);
    assert.deepEqual(await readdir(storageDir), []);
  });

  await t.test('accepts 10 MiB exactly and rejects 10 MiB plus one byte', async () => {
    const max = uploadTypes.maxUploadBytes;
    const valid = 'col\n' + 'x'.repeat(max - 4);
    const filename = '\u0434\u0430\u043d\u043d\u044b\u0435.csv';
    const accepted = await readUpload(await send(randomUUID(), valid, filename), 201);
    assert.equal(accepted.original_name, filename);
    assert.equal(accepted.size_bytes, max);
    const key = randomUUID();
    await assertError(await send(key, valid + 'x'), 413, 'UPLOAD_TOO_LARGE');
    await assertError(await lookup(key), 404, 'RESOURCE_UNAVAILABLE');
    assert.equal(await uploads.count(), 1);
    assert.equal((await readdir(storageDir)).length, 1);
  });

  await t.test('validates structure and UTF-8 before publishing a CSV', async () => {
    const key = randomUUID();
    await assertError(await send(key, '"unterminated'), 422, 'INPUT_INVALID');
    await assertError(await send(key, new Uint8Array([0xc3, 0x28])), 422, 'INPUT_INVALID');
    await assertError(await send(key, 'id,id\n1,2'), 422, 'INPUT_INVALID');
    await assertError(await send(key, content, 'input.png'), 415, 'UNSUPPORTED_FILE_TYPE');
    await assertError(await lookup(key), 404, 'RESOURCE_UNAVAILABLE');
  });

  await t.test('publishes the bytes before metadata and recovers concurrent repeats across restart', async () => {
    const responses = await Promise.all([send(requestKey), send(requestKey)]);
    const [first, second] = await Promise.all(responses.map((response) => readUpload(response, 201)));
    assert.ok(first && second);
    assert.deepEqual(first, second);
    const inputId = first.id;
    const record = await uploads.findOneByOrFail({ id: inputId });
    assert.equal(record.ownerId, ownerId);
    assert.equal(record.sha256, createHash('sha256').update(content).digest('hex'));
    assert.equal(await readFile(join(storageDir, record.storageKey + '.csv'), 'utf-8'), content);
    assert.equal((await readdir(storageDir)).length, 2);

    await app.close();
    apps.delete(app);
    app = await startApp();
    origin = await app.getUrl();
    assert.deepEqual(await readUpload(await lookup(requestKey), 200), first);
    assert.deepEqual(await readUpload(await send(requestKey), 201), first);
    await assertError(await send(requestKey, 'id,price\n1,31'), 409, 'REQUEST_KEY_CONFLICT');
    await assertError(await lookup(requestKey, otherCookie), 404, 'RESOURCE_UNAVAILABLE');
    await assertError(
      await fetch(origin + publicPath + '/' + inputId, { headers: { Cookie: otherCookie } }),
      404,
      'RESOURCE_UNAVAILABLE',
    );
    await assertError(await fetch(origin + publicPath + '/' + inputId), 401, 'AUTH_REQUIRED');
    await assertError(
      await fetch(origin + publicPath, { method: 'POST', headers: ownerHeaders }),
      403,
      'ORIGIN_FORBIDDEN',
    );
  });

  await t.test('rejects same-size corruption on both lookups, retry, download and executor read', async () => {
    const key = randomUUID();
    const accepted = await readUpload(await send(key), 201);
    const record = await uploads.findOneByOrFail({ id: accepted.id });
    const stored = join(storageDir, record.storageKey + '.csv');
    const changed = content.replace('1,30', '1,90');
    assert.notEqual(changed, content);
    assert.equal(Buffer.byteLength(changed), record.sizeBytes);
    await writeFile(stored, changed);

    const publicUpload = origin + publicPath + '/' + accepted.id;
    const internalUpload = origin + '/internal/v1/uploads/' + accepted.id + '?owner_id=' + ownerId;
    await assertError(await fetch(publicUpload, { headers: ownerHeaders }), 404, 'RESOURCE_UNAVAILABLE');
    await assertError(await fetch(publicUpload + '/download', { headers: ownerHeaders }), 404, 'RESOURCE_UNAVAILABLE');
    await assertError(await lookup(key), 404, 'RESOURCE_UNAVAILABLE');
    await assertError(await send(key), 404, 'RESOURCE_UNAVAILABLE');
    await assertError(await fetch(internalUpload, { headers: authHeaders }), 404, 'RESOURCE_UNAVAILABLE');
    assert.equal(await readFile(stored, 'utf8'), changed);

    await writeFile(stored, content);
    assert.deepEqual(await readUpload(await send(key), 201), accepted);
  });

  await t.test('imports JSON once, verifies CSV bytes and keeps the original retry identity private', async () => {
    const key = randomUUID();
    const source = '[{"item":"a,b","price":11},{"price":8,"item":"C"}]';
    const csv = Buffer.from('item,price\n"a,b",11\nC,8\n');
    const responses = await Promise.all([send(key, source, 'prices.JSON'), send(key, source, 'prices.JSON')]);
    const [first, second] = await Promise.all(responses.map((response) => readUpload(response, 201)));
    assert.ok(first);
    assert.deepEqual(first, second);
    assert.equal(first.original_name, 'prices.json.csv');
    assert.equal(first.size_bytes, csv.length);
    const recovered = await lookup(key);
    assert.doesNotMatch(await recovered.clone().text(), /sha256|jsonRequest|storage_key/);
    assert.deepEqual(await readUpload(recovered, 200), first);
    const url = origin + publicPath + '/' + first.id + '/download';
    await assertAttachment(
      await fetch(url, { headers: ownerHeaders }),
      first.original_name,
      'text/csv; charset=utf-8',
      csv,
    );
    await assertError(await fetch(url, { headers: { Cookie: otherCookie } }), 404, 'RESOURCE_UNAVAILABLE');
    await assertError(await lookup(key, otherCookie), 404, 'RESOURCE_UNAVAILABLE');
    await assertError(await send(key, source + ' ', 'prices.JSON'), 409, 'REQUEST_KEY_CONFLICT');
    await assertError(await send(key, source, 'prices.json'), 409, 'REQUEST_KEY_CONFLICT');
    await assertError(await send(key, csv.toString(), first.original_name), 409, 'REQUEST_KEY_CONFLICT');
    const row = await uploads.findOneByOrFail({ id: first.id });
    assert.equal(row.sha256, createHash('sha256').update(csv).digest('hex'));
    assert.ok(row.jsonRequestSha256);
  });

  await t.test('rejects malformed, nested and oversized JSON with no usable upload', async () => {
    const key = randomUUID();
    for (const body of ['[', '[]', '[{"x":1},{"y":2}]', '[{"x":null}]', '[{"x":[1]}]', '[{"x":1,"x":2}]']) {
      await assertError(await send(key, body, 'test.json'), 422, 'INVALID_JSON');
    }
    await assertError(await send(key, new Uint8Array([0xc3, 0x28]), 'test.json'), 422, 'INVALID_JSON');
    const limit = '[{"x":1}]'.padEnd(uploadTypes.maxUploadBytes);
    await assertError(await send(key, limit + ' ', 'test.json'), 413, 'UPLOAD_TOO_LARGE');
    await assertError(await lookup(key), 404, 'RESOURCE_UNAVAILABLE');
    const accepted = await readUpload(await send(key, limit, 'test.json'), 201);
    assert.equal(accepted.size_bytes, 4);
  });

  await t.test('NFR08 denies access at the exact expiry instant without removing stored bytes', async (context) => {
    const key = randomUUID();
    const started = Date.now();
    const created = await send(key);
    const serverTime = Number(created.headers.get('x-server-time-ms'));
    assert.ok(serverTime >= started && serverTime <= Date.now());
    assert.equal(created.headers.get('access-control-allow-origin'), appOrigin);
    assert.match(created.headers.get('access-control-expose-headers') ?? '', /\bx-server-time-ms\b/i);
    const file = await readUpload(created, 201);
    const url = origin + publicPath + '/' + file.id;
    const expiry = Date.parse(file.expires_at);
    // Only the application clock is stubbed. PostgreSQL and the operating system keep their own clocks.
    let instant = expiry - 1;
    context.mock.method(Date, 'now', () => instant);
    const before = await lookup(key);
    assert.equal(before.headers.get('x-server-time-ms'), String(instant));
    assert.deepEqual(await readUpload(before, 200), file);
    assert.deepEqual(await readUpload(await send(key), 201), file);
    await assertAttachment(
      await fetch(url + '/download', { headers: ownerHeaders }),
      'input.csv',
      'text/csv; charset=utf-8',
      Buffer.from(content),
    );
    instant = expiry;
    const expired = await lookup(key);
    assert.equal(expired.headers.get('x-server-time-ms'), String(expiry));
    assert.match(expired.headers.get('access-control-expose-headers') ?? '', /\bx-server-time-ms\b/i);
    await assertError(expired, 410, 'UPLOAD_EXPIRED');
    await assertError(await lookup(key, otherCookie), 404, 'RESOURCE_UNAVAILABLE');
    await assertError(await send(key), 410, 'UPLOAD_EXPIRED');
    for (const path of [url, url + '/download']) {
      await assertError(await fetch(path, { headers: ownerHeaders }), 410, 'UPLOAD_EXPIRED');
      await assertError(await fetch(path, { headers: { Cookie: otherCookie } }), 404, 'RESOURCE_UNAVAILABLE');
    }
    const internal = origin + '/internal/v1/uploads/' + file.id;
    for (const path of [internal, internal + '/run-input']) {
      await assertError(await fetch(path + '?owner_id=' + ownerId, { headers: authHeaders }), 410, 'UPLOAD_EXPIRED');
      await assertError(
        await fetch(path + '?owner_id=' + otherId, { headers: authHeaders }),
        404,
        'RESOURCE_UNAVAILABLE',
      );
    }
    const row = await uploads.findOneByOrFail({ id: file.id });
    assert.equal(row.state, 'COMPLETE');
    assert.equal(row.expiresAt?.getTime(), expiry);
    assert.equal(await readFile(join(storageDir, row.storageKey + '.csv'), 'utf8'), content);
  });

  await t.test('NFR08 excludes expired JSON imports from CSV forecast history and retries', async () => {
    const key = randomUUID();
    const source = '[{"item":"historical","price":23}]';
    const first = await readUpload(await send(key, source, 'prices.json'), 201);
    const fresh = await readUpload(await send(randomUUID(), 'item,price\nhistorical,23\n'), 201);
    const history = async () => {
      const path = origin + '/internal/v1/uploads/' + fresh.id + '/run-input?owner_id=' + ownerId;
      const response = await fetch(path, { headers: { ...authHeaders, 'x-forecast-history': 'csv' } });
      assert.equal(response.status, 200);
      return z.object({ matching_input_ids: z.array(z.uuid()) }).parse(await response.json()).matching_input_ids;
    };
    assert.deepEqual(new Set(await history()), new Set([fresh.id, first.id]));
    await db.query(
      `UPDATE uploads SET created_at=now()-interval '721 hours', expires_at=now()-interval '1 hour' WHERE id=$1`,
      [first.id],
    );
    assert.deepEqual(await history(), [fresh.id]);
    await assertError(await send(key, source, 'prices.json'), 410, 'UPLOAD_EXPIRED');
    await assertError(await lookup(key), 410, 'UPLOAD_EXPIRED');
    assert.equal(await uploads.countBy({ uploadRequestKey: key }), 1);
  });

  await t.test('checks expiry and deletion at download time without revealing the file to another owner', async () => {
    const accepted = await readUpload(await send(randomUUID()), 201);
    const url = origin + publicPath + '/' + accepted.id + '/download';
    await assertError(await fetch(url), 401, 'AUTH_REQUIRED');
    await assertError(await fetch(url, { headers: { Cookie: otherCookie } }), 404, 'RESOURCE_UNAVAILABLE');
    const now = Date.now();
    await uploads.update(accepted.id, { createdAt: new Date(now - 2000), expiresAt: new Date(now - 1000) });
    await assertError(await fetch(url, { headers: ownerHeaders }), 410, 'UPLOAD_EXPIRED');
    await assertError(await fetch(url, { headers: { Cookie: otherCookie } }), 404, 'RESOURCE_UNAVAILABLE');
    await uploads.update(accepted.id, { state: 'DELETED' });
    await assertError(await fetch(url, { headers: ownerHeaders }), 410, 'UPLOAD_DELETED');
  });

  await t.test('accepts uploads from the local Swagger origin and documents error responses', async () => {
    assert.equal((await fetch(origin + '/swagger/')).status, 200);
    await readUpload(await send(randomUUID(), content, 'input.csv', origin), 201);
    await assertError(
      await fetch(origin + publicPath, { method: 'POST', headers: { Origin: origin } }),
      401,
      'AUTH_REQUIRED',
    );
    await assertError(await send(randomUUID(), content, 'input.csv', 'http://127.0.0.1:3801'), 403, 'ORIGIN_FORBIDDEN');
    await assertError(await send(randomUUID(), content, 'input.csv', 'https://other.example'), 403, 'ORIGIN_FORBIDDEN');

    const response = await fetch(origin + '/swagger/json');
    assert.equal(response.status, 200);
    const payload: unknown = await response.json();
    const document = z
      .object({
        paths: z.object({
          '/api/v1/uploads': z.object({ post: z.object({ responses: z.record(z.string(), z.unknown()) }) }),
        }),
      })
      .parse(payload);
    const responses = document.paths[publicPath].post.responses;
    for (const status of ['201', '400', '401', '403', '404', '409', '410', '413', '415', '422', '500', '503']) {
      assert.ok(Object.hasOwn(responses, status), 'Missing Swagger response ' + status);
    }
    const errorResponse = z.object({
      content: z.object({
        'application/json': z.object({
          schema: z.object({
            properties: z.object({
              error: z.object({ properties: z.object({ code: z.object({ enum: z.array(z.string()) }) }) }),
            }),
          }),
        }),
      }),
    });
    const errorCodes = (status: string) =>
      errorResponse.parse(responses[status]).content['application/json'].schema.properties.error.properties.code.enum;
    assert.deepEqual(errorCodes('403'), ['ORIGIN_FORBIDDEN']);
    assert.deepEqual(errorCodes('410'), ['UPLOAD_EXPIRED', 'UPLOAD_DELETED']);
  });

  await t.test('keeps production uploads restricted to APP_ORIGIN', async () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const production = await startApp();
      const productionOrigin = await production.getUrl();
      assert.equal((await fetch(productionOrigin + '/swagger/json')).status, 404);
      const form = new FormData();
      form.set('upload_request_key', randomUUID());
      form.set('file', new Blob([content]), 'input.csv');
      await assertError(
        await fetch(productionOrigin + publicPath, {
          method: 'POST',
          headers: { Cookie: ownerCookie, Origin: productionOrigin },
          body: form,
        }),
        403,
        'ORIGIN_FORBIDDEN',
      );
      await readUpload(
        await fetch(productionOrigin + publicPath, {
          method: 'POST',
          headers: { Cookie: ownerCookie, Origin: appOrigin },
          body: form,
        }),
        201,
      );
    } finally {
      if (previous === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = previous;
      }
    }
  });

  await t.test('registers a checked, immutable output for the authenticated attempt', async () => {
    const attemptId = randomUUID();
    const path = origin + '/internal/v1/attempts/' + attemptId + '/output';
    const sendOutput = (value: string, id = ownerId) => {
      const form = new FormData();
      form.set('owner_id', id);
      form.set('file', new Blob([value]), 'output.csv');
      return fetch(path, { method: 'POST', headers: authHeaders, body: form });
    };
    await assertError(await fetch(path, { method: 'POST', headers: ownerHeaders }), 401, 'AUTH_REQUIRED');
    await assertError(await sendOutput('a,b\n1'), 422, 'INPUT_INVALID');
    assert.equal(await uploads.countBy({ sourceAttemptId: attemptId }), 0);

    const output = 'id,price\n';
    const results = await Promise.all([sendOutput(output), sendOutput(output)]);
    const ids = await Promise.all(
      results.map(async (response) => {
        assert.equal(response.status, 201);
        const payload: unknown = await response.json();
        return outputReference.parse(payload).upload_id;
      }),
    );
    const [id] = ids;
    assert.ok(id);
    assert.deepEqual(ids, [id, id]);
    const record = await uploads.findOneByOrFail({ sourceAttemptId: attemptId });
    assert.equal(record.id, id);
    assert.equal(record.ownerId, ownerId);
    const headerOnly = await fetch(origin + publicPath + '/' + id + '/download', { headers: ownerHeaders });
    await assertAttachment(headerOnly, 'output.csv', 'text/csv; charset=utf-8', Buffer.from(output));
    await assertError(await sendOutput(content), 409, 'ATTEMPT_OUTPUT_CONFLICT');
    await assertError(await sendOutput(output, otherId), 409, 'ATTEMPT_OUTPUT_CONFLICT');

    const internal = origin + '/internal/v1/uploads/' + id + '?owner_id=';
    await assertError(await fetch(internal + ownerId, { headers: ownerHeaders }), 401, 'AUTH_REQUIRED');
    await assertError(await fetch(internal + otherId, { headers: authHeaders }), 404, 'RESOURCE_UNAVAILABLE');
    const result = await fetch(internal + ownerId, { headers: authHeaders });
    assert.equal(result.status, 200);
    assert.equal(await result.text(), output);

    const stored = join(storageDir, record.storageKey + '.csv');
    await writeFile(stored, 'id,other\n');
    await assertError(await fetch(internal + ownerId, { headers: authHeaders }), 404, 'RESOURCE_UNAVAILABLE');
    await assertError(await sendOutput(output), 404, 'RESOURCE_UNAVAILABLE');
    await rm(stored);
    await assertError(
      await fetch(origin + publicPath + '/' + id, { headers: ownerHeaders }),
      404,
      'RESOURCE_UNAVAILABLE',
    );
    assert.equal(await uploads.countBy({ sourceAttemptId: attemptId }), 1);
  });

  await t.test(
    'NFR08 applies 720 hours to intermediate and final files without renewal on attempt replay',
    async () => {
      for (const filename of ['intermediate.png', 'export.csv']) {
        const image = filename.endsWith('.png');
        const bytes = image ? Buffer.from(splitPng) : Buffer.from(content);
        const attempt = randomUUID();
        const path = origin + '/internal/v1/attempts/' + attempt + '/output';
        const register = () => {
          const form = new FormData();
          form.set('owner_id', ownerId);
          if (image) form.set('image_format', 'PNG');
          form.set('file', new Blob([bytes]), filename);
          return fetch(path, { method: 'POST', headers: authHeaders, body: form });
        };
        const output = async () => {
          const response = await register();
          assert.equal(response.status, 201);
          return outputReference.parse(await response.json()).upload_id;
        };
        const read = (owner: string) => fetch(path + '?owner_id=' + owner, { headers: authHeaders });
        const metadata = async () => {
          const response = await read(ownerId);
          assert.equal(response.status, 200);
          const schema = uploadResponse.pick({ id: true, created_at: true, expires_at: true });
          return schema.parse(await response.json());
        };
        const id = await output();
        const first = await metadata();
        assert.equal(first.id, id);
        assertRetention(first);
        assert.equal(await output(), id);
        assert.deepEqual(await metadata(), first);
        await db.query(
          `UPDATE uploads SET created_at=now()-interval '721 hours', expires_at=now()-interval '1 hour' WHERE id=$1`,
          [id],
        );
        await assertError(await read(ownerId), 410, 'UPLOAD_EXPIRED');
        await assertError(await read(otherId), 404, 'RESOURCE_UNAVAILABLE');
        await assertError(await register(), 410, 'UPLOAD_EXPIRED');
        const record = await uploads.findOneByOrFail({ sourceAttemptId: attempt });
        assert.equal(record.id, id);
        assert.deepEqual(await readFile(join(storageDir, record.storageKey + (image ? '.png' : '.csv'))), bytes);
      }
    },
  );

  await t.test('BE-14.7 delivers the entire quoted CSV even when the client requests a byte range', async () => {
    const csv = '\uFEFFid;notes\r\n1;"first; line\r\nsecond ""line"""\r\n' + '2;ok\r\n'.repeat(50);
    const form = new FormData();
    form.set('owner_id', ownerId);
    form.set('delimiter', ';');
    form.set('file', new Blob([csv]), 'export.csv');
    const output = await fetch(origin + '/internal/v1/attempts/' + randomUUID() + '/output', {
      method: 'POST',
      headers: authHeaders,
      body: form,
    });
    assert.equal(output.status, 201);
    const id = outputReference.parse(await output.json()).upload_id;
    const response = await fetch(origin + publicPath + '/' + id + '/download', {
      headers: { ...ownerHeaders, Range: 'bytes=0-15' },
    });
    await assertAttachment(response, 'export.csv', 'text/csv; charset=utf-8', Buffer.from(csv));
  });

  await t.test('BE-14.7 downloads the original PNG and JPEG with matching metadata', async () => {
    const jpeg = await sharp(splitPng).jpeg().toBuffer();
    for (const [format, bytes] of [
      ['PNG', splitPng],
      ['JPEG', jpeg],
    ] satisfies [string, Buffer][]) {
      const name = 'preview.' + format.toLowerCase();
      const response = await send(randomUUID(), Buffer.from(bytes), name);
      assert.equal(response.status, 201);
      const metadata = uploadResponse
        .extend({
          media_kind: z.literal('IMAGE'),
          image_format: z.literal(format),
          width: z.literal(1),
          height: z.literal(1),
          decoded_pixels: z.literal(1),
          size_bytes: z.literal(bytes.length),
        })
        .parse(await response.json());
      assertRetention(metadata);
      const image = await fetch(origin + publicPath + '/' + metadata.id + '/download', { headers: ownerHeaders });
      await assertAttachment(image, name, 'image/' + format.toLowerCase(), bytes);
    }
  });

  await t.test('recovers the committed image when the publish acknowledgement is lost', async (subtest) => {
    const repository = app.get(uploadsRepository.UploadsRepository);
    const publish = repository.publish.bind(repository);
    subtest.mock.method(repository, 'publish', async (input: Parameters<typeof publish>[0]) => {
      await publish(input);
      throw new Error('Acknowledgement lost after commit');
    });
    const key = randomUUID();
    await assertError(await send(key, Buffer.from(splitPng), 'published.png'), 503, 'SERVICE_UNAVAILABLE');
    subtest.mock.restoreAll();
    const row = await uploads.findOneByOrFail({ ownerId, uploadRequestKey: key });
    const recovered = await send(key, Buffer.from(splitPng), 'published.png');
    assert.equal(recovered.status, 201);
    assert.equal(z.object({ id: z.uuid() }).parse(await recovered.json()).id, row.id);
    assert.deepEqual(await readFile(join(storageDir, row.storageKey + '.png')), splitPng);
  });

  await t.test('requires a complete static PNG with valid chunk checksums', async () => {
    assert.equal((await send(randomUUID(), Buffer.from(splitPng), 'split.png')).status, 201);
    await assertError(
      await send(randomUUID(), Buffer.from(animatedPng), 'two-frames.png'),
      422,
      'IMAGE_ANIMATION_UNSUPPORTED',
    );
    for (const invalid of invalidPngs) {
      await assertError(await send(randomUUID(), Buffer.from(invalid), 'invalid.png'), 422, 'IMAGE_INVALID');
    }
  });
  await t.test('validates decoded dimensions, bytes and animation before publishing', async () => {
    const image = async (width: number) =>
      sharp({ create: { width, height: 4000, channels: 3, background: 'teal' } })
        .png()
        .toBuffer();
    const max = await image(5000);
    const key = randomUUID();
    const accepted = await send(key, Buffer.from(max), 'limit.png');
    assert.equal(accepted.status, 201);
    const schema = z.object({
      id: z.uuid(),
      width: z.literal(5000),
      height: z.literal(4000),
      decoded_pixels: z.literal(20000000),
      image_format: z.literal('PNG'),
    });
    const metadata = schema.parse(await accepted.json());
    assert.deepEqual(schema.parse(await (await send(key, Buffer.from(max), 'limit.png')).json()), metadata);
    await assertError(
      await send(randomUUID(), Buffer.from(await image(5001)), 'over.png'),
      422,
      'IMAGE_PIXEL_LIMIT_EXCEEDED',
    );
    await assertError(
      await send(randomUUID(), Buffer.from(max.subarray(0, max.length / 2)), 'broken.png'),
      422,
      'IMAGE_INVALID',
    );
    await assertError(await send(randomUUID(), Buffer.from(max), 'wrong.jpg'), 415, 'UNSUPPORTED_FILE_TYPE');
    const animated = Buffer.concat([
      max.subarray(0, 33),
      Buffer.from('000000086163544c000000020000000000000000', 'hex'),
      max.subarray(33),
    ]);
    await assertError(await send(randomUUID(), animated, 'animated.png'), 422, 'IMAGE_ANIMATION_UNSUPPORTED');
  });
});

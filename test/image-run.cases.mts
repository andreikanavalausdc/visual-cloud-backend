import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';

import sharp from 'sharp';
import { z } from 'zod';

import snapshots from '../apps/runs/src/domain/run/contracts/source-snapshots.js';
import { assertResponse, readOpenApi, responseSchema } from './openapi-response.mjs';

export async function verifyImageRun(
  origins: { workflows: string; uploads: string; runs: string },
  headers: { Cookie: string; Origin: string },
  csvId: string,
  otherCookie: string,
): Promise<void> {
  const post = (path: string, data: object) =>
    fetch(path, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
  const [workflowsApi, uploadsApi, runsApi] = await Promise.all([
    readOpenApi(origins.workflows),
    readOpenApi(origins.uploads),
    readOpenApi(origins.runs),
  ]);
  const list = await fetch(origins.workflows + '/operations?input_kind=IMAGE', { headers });
  const operations: unknown = await list.json();
  assertResponse(responseSchema(workflowsApi, '/api/v1/operations', 'get', 200), operations);
  const { items } = z
    .object({ items: z.object({ id: z.uuid(), input_kind: z.literal('IMAGE'), code: z.string() }).array() })
    .parse(operations);
  assert.equal(items.length, 2);
  function node(code: string, parameters: object) {
    const item = items.find((op) => op.code === code);
    assert.ok(item);
    return { client_id: code, operation_version_id: item.id, title: code, parameters, position_x: 0, position_y: 0 };
  }
  const save = (quality?: number, maxWidth = 80) =>
    post(origins.workflows + '/workflows', {
      name: 'Photos',
      request_key: randomUUID(),
      graph: {
        nodes: [node('resize', { max_width: maxWidth, max_height: 60 }), node('export', { format: 'JPEG', quality })],
        edges: [{ source_client_id: 'resize', target_client_id: 'export' }],
      },
    });
  assert.equal((await save()).status, 422);
  const saved = await save(85);
  assert.equal(saved.status, 201);
  const { version } = z.object({ version: z.object({ id: z.uuid() }) }).parse(await saved.json());
  const preview = (id: string, versionId = version.id) =>
    post(origins.runs + '/workflow-versions/' + versionId + '/forecasts', { input_upload_id: id });
  assert.equal((await preview(csvId)).status, 422);
  let launchKey = randomUUID();
  const start = (id: string, forecast?: string, versionId = version.id) =>
    post(origins.runs + '/runs', {
      request_key: (launchKey = randomUUID()),
      workflow_version_id: versionId,
      input_upload_id: id,
      priority: 'BALANCED',
      forecast_id: forecast,
    });
  assert.equal((await start(csvId)).status, 422);
  const files = z.object({ upload: snapshots.uploadSnapshot }).array();
  const resultSchema = z.object({
    run: z.object({ status: z.string(), error_code: z.string().nullable() }),
    results: files,
    intermediate_files: files,
  });
  async function complete(response: Response) {
    assert.equal(response.status, 201);
    const accepted: unknown = await response.json();
    assertResponse(responseSchema(runsApi, '/api/v1/runs', 'post', 201), accepted);
    const acceptedVersion = z.object({ workflow_version_id: z.uuid() }).parse(accepted).workflow_version_id;
    const lookup = await fetch(
      origins.runs + '/workflow-versions/' + acceptedVersion + '/runs/by-request/' + launchKey,
      { headers },
    );
    assert.equal(lookup.status, 200);
    const found: unknown = await lookup.json();
    assertResponse(
      responseSchema(runsApi, '/api/v1/workflow-versions/{id}/runs/by-request/{requestKey}', 'get', 200),
      found,
    );
    const identity = z.object({ run_id: z.uuid(), accepted_at: z.iso.datetime() });
    assert.deepEqual(identity.parse(found), identity.parse(accepted));
    const { run_id } = z.object({ run_id: z.uuid() }).parse(accepted);
    for (let i = 0; i < 70; i++) {
      const state = await fetch(origins.runs + '/runs/' + run_id, { headers });
      const data: unknown = await state.json();
      assertResponse(responseSchema(runsApi, '/api/v1/runs/{id}', 'get', 200), data);
      const result = resultSchema.parse(data);
      if (result.run.status === 'FAILED' || result.run.status === 'SUCCEEDED') {
        return { ...result, runId: run_id };
      }
      await wait(100);
    }
    assert.fail('Image run did not reach a terminal state');
  }

  const forecastSchema = z.object({
    id: z.uuid(),
    recommended_priority: z.null(),
    recommendation_reason: z.null(),
    alternatives: z.object({ launch_allowed: z.boolean(), blocking_reason: z.string().nullable() }).array().length(3),
  });
  // The initial profile uses the same fallback for each priority, so no mode wins a tied forecast.
  const forecastContract = responseSchema(runsApi, '/api/v1/workflow-versions/{id}/forecasts', 'post', 201);
  async function readForecast(inputId: string, versionId?: string) {
    const response = await preview(inputId, versionId);
    assert.equal(response.status, 201);
    const payload: unknown = await response.json();
    assertResponse(forecastContract, payload);
    return forecastSchema.parse(payload);
  }
  for (const [width, height, expectedHeight] of [
    [160, 120, 60],
    [320, 120, 30],
    [70000, 2, 1],
  ] satisfies [number, number, number][]) {
    const source = sharp({ create: { width, height, channels: 3, background: 'orange' } });
    const wide = width === 70000;
    const bytes = await (wide ? source.png() : source.jpeg()).toBuffer();
    const form = new FormData();
    const requestKey = randomUUID();
    form.set('upload_request_key', requestKey);
    form.set('file', new Blob([Buffer.from(bytes)]), wide ? 'wide.png' : 'photo.jpg');
    const upload = await fetch(origins.uploads + '/uploads', { headers, method: 'POST', body: form });
    const json: unknown = await upload.json();
    assertResponse(responseSchema(uploadsApi, '/api/v1/uploads', 'post', 201), json);
    const input = snapshots.uploadSnapshot.parse(json);
    for (const [path, route] of [
      ['/uploads/' + input.id, '/api/v1/uploads/{id}'],
      ['/uploads/by-request/' + requestKey, '/api/v1/uploads/by-request/{key}'],
    ] satisfies [string, string][]) {
      const read = await fetch(origins.uploads + path, { headers });
      assert.equal(read.status, 200);
      const data: unknown = await read.json();
      assertResponse(responseSchema(uploadsApi, route, 'get', 200), data);
      assert.deepEqual(data, json);
    }

    if (wide) {
      const full = z.object({ version: z.object({ id: z.uuid() }) }).parse(await (await save(85, width)).json());
      const blocked = await readForecast(input.id, full.version.id);
      assert.ok(
        blocked.alternatives.every((item) => !item.launch_allowed && item.blocking_reason === 'NO_ELIGIBLE_RUNTIME'),
      );
      assert.equal((await start(input.id, blocked.id, full.version.id)).status, 422);
      const failed = await complete(await start(input.id, undefined, full.version.id));
      assert.equal(failed.run.status, 'FAILED');
      assert.equal(failed.run.error_code, 'NO_ELIGIBLE_RUNTIME');
      assert.equal(failed.intermediate_files[0]?.upload.decoded_pixels, width * height);
      assert.equal(failed.results.length, 0);
    }

    const forecast = await readForecast(input.id);
    assert.ok(forecast.alternatives.every((item) => item.launch_allowed));
    const result = await complete(await start(input.id, forecast.id));
    assert.equal(result.run.status, 'SUCCEEDED');
    const output = result.results[0]?.upload;
    const png = result.intermediate_files[0]?.upload;
    assert.ok(output?.media_kind === 'IMAGE' && png?.media_kind === 'IMAGE');
    assert.deepEqual([png.image_format, png.width, png.height], ['PNG', 80, expectedHeight]);
    assert.deepEqual([output.image_format, output.width, output.height], ['JPEG', 80, expectedHeight]);
    if (!wide && width === 160) {
      const response = await fetch(origins.runs + '/runs/' + result.runId + '/events', { headers });
      const stream = response.body?.getReader();
      assert.ok(stream);
      let frame = '';
      try {
        const decoder = new TextDecoder();
        while (!frame.includes('\n\n')) {
          const part = await stream.read();
          assert.ok(!part.done && part.value instanceof Uint8Array);
          frame += decoder.decode(part.value, { stream: true });
        }
      } finally {
        await stream.cancel();
      }
      const data = frame.split('\n').find((line) => line.startsWith('data: '));
      assert.ok(data);
      const snapshot: unknown = JSON.parse(data.slice(6));
      assertResponse(responseSchema(runsApi, '/api/v1/runs/{id}', 'get', 200), snapshot);
      assert.equal(resultSchema.parse(snapshot).results[0]?.upload.id, output.id);
      const graph = z
        .object({ graph: z.object({ nodes: z.object({ id: z.uuid() }).array() }) })
        .parse(
          await fetch(origins.workflows + '/workflow-versions/' + version.id, { headers }).then((item) => item.json()),
        );
      for (const node of graph.graph.nodes) {
        const detail = await fetch(origins.runs + '/runs/' + result.runId + '/nodes/' + node.id, { headers });
        assert.equal(detail.status, 200);
        assertResponse(responseSchema(runsApi, '/api/v1/runs/{runId}/nodes/{nodeId}', 'get', 200), await detail.json());
      }
    }
    const url = origins.uploads + '/uploads/' + output.id + '/download';
    assert.equal((await fetch(url, { headers: { Cookie: otherCookie } })).status, 404);
    const download = await fetch(url, { headers });
    assert.equal(download.headers.get('content-type'), 'image/jpeg');
    const meta = await sharp(Buffer.from(await download.arrayBuffer())).metadata();
    assert.deepEqual([meta.width, meta.height], [80, expectedHeight]);
  }
}

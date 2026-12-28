import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import type { DataSource } from 'typeorm';

import type { WorkflowGraphRTO } from '../apps/workflows/src/domain/workflow/contracts/rto/workflow.rto.js';
import { assertResponse, readOpenApi, responseSchema } from './openapi-response.mjs';
import { readWorkflowPage } from './workflow-list.cases.mjs';

interface CopyCase {
  database: DataSource;
  origin: string;
  otherCookie: string;
  graph: { nodes: object[]; edges: object[] };
  read: (path: string, session?: string) => Promise<Response>;
  save: (path: string, body: object, session?: string) => Promise<Response>;
  error: (response: Response, status: number) => Promise<{ code: string }>;
  saved: (response: Response) => Promise<{
    workflow: { id: string; name: string };
    version: { id: string; version: number };
    graph: WorkflowGraphRTO;
    node_id_map: { client_id: string; node_id: string }[];
  }>;
}

type Saved = Awaited<ReturnType<CopyCase['saved']>>;

function assertCopy(first: Saved, result: Saved, name: string) {
  assert.notEqual(result.workflow.id, first.workflow.id);
  assert.equal(result.workflow.name, name);
  assert.equal(result.version.version, 1);
  assert.notEqual(result.version.id, first.version.id);
  const mapping = new Map(result.node_id_map.map(({ client_id, node_id }) => [client_id, node_id]));
  const originals = new Set(first.graph.nodes.map(({ id }) => id));
  assert.equal(result.node_id_map.length, originals.size);
  assert.deepEqual(new Set(mapping.keys()), originals);
  assert.equal(new Set(mapping.values()).size, originals.size);
  for (const id of mapping.values()) assert.ok(!originals.has(id));
  assert.deepEqual(
    result.graph.nodes,
    first.graph.nodes.map((node) => ({ ...node, id: mapping.get(node.id) })),
  );
  assert.deepEqual(
    result.graph.edges,
    first.graph.edges.map((edge) => ({
      source_node_id: mapping.get(edge.source_node_id),
      target_node_id: mapping.get(edge.target_node_id),
    })),
  );
}

export async function verifyWorkflowCopy({ read, save, saved, error, otherCookie, graph, origin, database }: CopyCase) {
  // Deliberately store nodes in a different order from the chain.
  const create = {
    name: 'Copy source',
    request_key: randomUUID(),
    graph: { ...graph, nodes: [...graph.nodes].reverse() },
  };
  const first = await saved(await save('workflows', create));
  const source = 'workflows/' + first.workflow.id;
  const revise = {
    request_key: randomUUID(),
    base_version_id: first.version.id,
    graph: { nodes: graph.nodes.slice(-1), edges: [] },
  };
  const latest = await saved(await save(source + '/versions', revise));
  assert.equal((await save(source + '/pin', { is_pinned: true })).status, 200);
  const before: unknown = await (await read(source)).json();
  const version = 'workflow-versions/' + first.version.id;
  const original: unknown = await (await read(version)).json();
  const copy = { name: 'Selected copy', source_version_id: first.version.id, request_key: randomUUID() };
  for (const invalid of [
    { ...copy, graph },
    { ...copy, source_version_id: 'bad' },
    { ...copy, name: ' ' },
    { ...copy, is_pinned: true },
  ]) {
    assert.equal((await error(await save('workflows', invalid), 400)).code, 'INVALID_REQUEST');
  }
  assert.equal((await error(await save('workflows', copy, ''), 401)).code, 'AUTH_REQUIRED');
  assert.equal((await error(await save('workflows', copy, otherCookie), 404)).code, 'RESOURCE_UNAVAILABLE');
  assert.equal(
    (await error(await save('workflows', { ...copy, source_version_id: randomUUID() }), 404)).code,
    'RESOURCE_UNAVAILABLE',
  );

  const [left, right] = await Promise.all([save('workflows', copy), save('workflows', copy)]);
  const payload: unknown = await left.clone().json();
  assertResponse(responseSchema(await readOpenApi(origin), '/api/v1/workflows', 'post', 201), payload);
  const result = await saved(left);
  assert.deepEqual(await saved(right), result);
  assertCopy(first, result, copy.name);
  assert.notEqual(result.version.id, latest.version.id);
  assert.deepEqual(await (await read(source)).json(), before);
  assert.deepEqual(await (await read(version)).json(), original);
  const page = await readWorkflowPage(read, { q: copy.name });
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0]?.id, result.workflow.id);
  assert.equal(page.items[0]?.is_pinned, false);
  const recovery = 'workflow-saves/' + copy.request_key;
  assert.deepEqual(await (await read(recovery)).json(), { state: 'SUCCEEDED', result: payload });
  assert.equal((await read(recovery, otherCookie)).status, 404);

  for (const conflict of [
    { ...copy, name: 'Another name' },
    { ...copy, source_version_id: latest.version.id },
    { ...copy, request_key: create.request_key },
    { ...copy, request_key: revise.request_key },
    { ...create, name: copy.name, request_key: copy.request_key },
  ]) {
    assert.equal((await error(await save('workflows', conflict), 409)).code, 'REQUEST_KEY_CONFLICT');
  }
  // A draft newer than both published versions must never be selectable as a copy source.
  const draft = randomUUID();
  await database.query('INSERT INTO app.workflow_versions (id, workflow_id, version) VALUES ($1, $2, 3)', [
    draft,
    first.workflow.id,
  ]);
  assert.equal((await save(source + '/archive', {})).status, 200);
  const archivedQuery = { q: create.name, archived_only: 'true' };
  const archived = await readWorkflowPage(read, archivedQuery);
  assert.ok(archived.items[0]?.archived_at);
  assert.equal(archived.items[0].latest_version?.id, latest.version.id);
  assert.deepEqual(await saved(await save('workflows', copy)), result);

  const duplicate = { name: 'Archived duplicate', source_version_id: latest.version.id, request_key: randomUUID() };
  assert.equal((await error(await save('workflows', duplicate, otherCookie), 404)).code, 'RESOURCE_UNAVAILABLE');
  for (const id of [draft, randomUUID()]) {
    const invalid = await save('workflows', { ...duplicate, source_version_id: id });
    assert.equal((await error(invalid, 404)).code, 'RESOURCE_UNAVAILABLE');
  }
  const [created, concurrent] = await Promise.all([save('workflows', duplicate), save('workflows', duplicate)]);
  const body: unknown = await created.clone().json();
  const active = await saved(created);
  assertCopy(latest, active, duplicate.name);
  assert.deepEqual(await saved(concurrent), active);
  assert.deepEqual(await saved(await save('workflows', duplicate)), active);
  const receipt = 'workflow-saves/' + duplicate.request_key;
  assert.deepEqual(await (await read(receipt)).json(), { state: 'SUCCEEDED', result: body });
  assert.equal((await read(receipt, otherCookie)).status, 404);
  for (const changed of [{ name: 'Changed' }, { source_version_id: first.version.id }]) {
    const conflict = await save('workflows', { ...duplicate, ...changed });
    assert.equal((await error(conflict, 409)).code, 'REQUEST_KEY_CONFLICT');
  }
  const copies = await readWorkflowPage(read, { q: duplicate.name });
  assert.equal(copies.items.length, 1);
  assert.equal(copies.items[0]?.id, active.workflow.id);
  assert.equal(copies.items[0]?.latest_version?.id, active.version.id);
  assert.equal(copies.items[0]?.is_pinned, false);
  assert.equal(copies.items[0]?.archived_at, null);
  assert.equal((await read('workflows/' + active.workflow.id, otherCookie)).status, 404);
  assert.equal((await save(source + '/pin', { is_pinned: true })).status, 404);
  assert.equal((await save(source + '/rename', { name: 'Blocked' })).status, 404);
  const edit = { request_key: randomUUID(), base_version_id: latest.version.id, graph };
  assert.equal((await save(source + '/versions', edit)).status, 404);
  assert.deepEqual(await readWorkflowPage(read, archivedQuery), archived);
  assert.deepEqual(await (await read(version)).json(), original);
  assert.deepEqual(await readWorkflowPage(read, { q: copy.name }), page);
  assert.equal((await save('workflows/' + active.workflow.id + '/archive', {})).status, 200);
  assert.equal((await save('workflows/' + result.workflow.id + '/archive', {})).status, 200);
}

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import type { WorkflowGraphRTO } from '../apps/workflows/src/domain/workflow/contracts/rto/workflow.rto.js';
import { assertResponse, readOpenApi, responseSchema } from './openapi-response.mjs';
import { readWorkflowPage } from './workflow-list.cases.mjs';

interface CopyCase {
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

export async function verifyWorkflowCopy({ read, save, saved, error, otherCookie, graph, origin }: CopyCase) {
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
  assert.notEqual(result.workflow.id, first.workflow.id);
  assert.equal(result.workflow.name, copy.name);
  assert.equal(result.version.version, 1);
  assert.ok(![first.version.id, latest.version.id].includes(result.version.id));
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
  assert.equal((await save(source + '/archive', {})).status, 200);
  assert.deepEqual(await saved(await save('workflows', copy)), result);
  assert.equal(
    (await error(await save('workflows', { ...copy, request_key: randomUUID() }), 404)).code,
    'RESOURCE_UNAVAILABLE',
  );
  assert.deepEqual(await readWorkflowPage(read, { q: copy.name }), page);
  assert.equal((await save('workflows/' + result.workflow.id + '/archive', {})).status, 200);
}

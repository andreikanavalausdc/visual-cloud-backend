import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';

import { DataSource } from 'typeorm';
import { z } from 'zod';

import workflowsAppModule from '../apps/workflows/src/app.module.js';
import type workflowsConfig from '../apps/workflows/src/configs/schema.config.js';
import workflowsDatabase from '../apps/workflows/src/configs/workflows-data-source.js';
import { assertResponse, readOpenApi, responseSchema } from './openapi-response.mjs';
import { readWorkflowPage, verifyWorkflowPagination } from './workflow-list.cases.mjs';

const operationResponse = z.object({
  id: z.uuid(),
  code: z.string(),
  input_kind: z.literal('CSV'),
  output_kind: z.literal('CSV'),
  version: z.literal(1),
  parameter_contract: z.record(z.string(), z.json()),
});
const saveResponse = z.object({
  workflow: z.object({ id: z.uuid(), name: z.string() }),
  version: z.object({ id: z.uuid(), version: z.number(), published_at: z.iso.datetime() }),
  graph: z.object({
    nodes: z.array(
      z.object({
        id: z.uuid(),
        operation_version_id: z.uuid(),
        title: z.string(),
        parameters: z.record(z.string(), z.json()),
        position_x: z.number(),
        position_y: z.number(),
      }),
    ),
    edges: z.array(z.object({ source_node_id: z.uuid(), target_node_id: z.uuid() })),
  }),
  node_id_map: z.array(z.object({ client_id: z.string(), node_id: z.uuid() })),
});
const errorResponse = z.object({
  error: z.object({
    code: z.string(),
    current_version_id: z.uuid().optional(),
    field_errors: z.array(
      z.object({
        path: z.string(),
        code: z.string(),
        node_client_id: z.string().optional(),
        edge: z.object({ source_client_id: z.string(), target_client_id: z.string() }).optional(),
      }),
    ),
  }),
});

interface TestSettings {
  config: workflowsConfig.WorkflowsEnvironment;
  cookie: string;
  otherCookie: string;
  logout: () => Promise<void>;
}

export async function registerWorkflowCases(t: TestContext, settings: TestSettings): Promise<void> {
  const { config, cookie, otherCookie } = settings;
  const previous = workflowsDatabase.workflowsDataSource(config);
  const migrations = previous.options.migrations;
  assert.ok(Array.isArray(migrations));
  await previous.setOptions({ migrations: migrations.slice(0, 1) }).initialize();
  try {
    assert.equal((await previous.runMigrations()).length, 1);
    await previous.undoLastMigration();
    assert.equal((await previous.runMigrations()).length, 1);
  } finally {
    await previous.destroy();
  }
  const database = await workflowsDatabase.workflowsDataSource(config).initialize();
  t.after(() => database.destroy());
  assert.equal((await database.runMigrations()).length, 1);
  assert.equal((await database.runMigrations()).length, 0);
  let app = await workflowsAppModule.createWorkflowsApp(config);
  t.after(() => app.close());
  await app.listen(0, '127.0.0.1');
  let origin = await app.getUrl();

  const read = (path: string, session = cookie): Promise<Response> =>
    fetch(origin + '/api/v1/' + path, { headers: { Cookie: session } });
  const save = (path: string, body: object, session = cookie, browserOrigin = config.APP_ORIGIN): Promise<Response> =>
    fetch(origin + '/api/v1/' + path, {
      method: 'POST',
      headers: { Origin: browserOrigin, Cookie: session, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  const saved = async (response: Response): Promise<z.infer<typeof saveResponse>> => {
    const payload: unknown = await response.json();
    assert.equal(response.status, 201, JSON.stringify(payload));
    return saveResponse.parse(payload);
  };
  const error = async (response: Response, status: number): Promise<z.infer<typeof errorResponse>['error']> => {
    const payload: unknown = await response.json();
    assert.equal(response.status, status, JSON.stringify(payload));
    return errorResponse.parse(payload).error;
  };

  let operations: z.infer<typeof operationResponse>[] = [];
  await t.test('catalog is tied to an active session and includes the four exact CSV contracts', async () => {
    assert.equal((await error(await read('operations', ''), 401)).code, 'AUTH_REQUIRED');
    const response = await read('operations');
    assert.equal(response.status, 200);
    const catalog = z.object({ items: operationResponse.array(), next_cursor: z.null() }).parse(await response.json());
    operations = catalog.items;
    assert.deepEqual(operations.map((operation) => operation.code).sort(), [
      'export',
      'filter',
      'transform',
      'validate',
    ]);
    assert.equal(new Set(operations.map((operation) => operation.id)).size, 4);
  });

  function node(code: string, parameters: object, clientId = code) {
    const operation = operations.find((item) => item.code === code);
    assert.ok(operation);
    return {
      client_id: clientId,
      operation_version_id: operation.id,
      title: code,
      parameters,
      position_x: 0.125,
      position_y: -18.25,
    };
  }
  function edge(source: string, target: string) {
    return { source_client_id: source, target_client_id: target };
  }
  const graph = {
    nodes: [
      node('validate', { required_columns: ['price'] }),
      node('filter', { column: 'price', operator: 'GT', value: 10 }),
      node('transform', { source: 'price', target: 'amount' }),
      node('export', { delimiter: ',' }),
    ],
    edges: [edge('validate', 'filter'), edge('filter', 'transform'), edge('transform', 'export')],
  };
  const create = { request_key: randomUUID(), name: 'Prices', graph };

  await t.test('rejects invalid graphs and locates errors without committing the workflow or request key', async () => {
    const cases = [
      {
        graph: { ...graph, edges: [...graph.edges, edge('export', 'validate')] },
        code: 'GRAPH_INVALID',
        path: 'graph.edges[3]',
        issue: 'CYCLE_DETECTED',
        connection: edge('export', 'validate'),
      },
      {
        graph: { ...graph, edges: [edge('validate', 'missing')] },
        code: 'GRAPH_INVALID',
        path: 'graph.edges[0]',
        issue: 'EDGE_NODE_UNAVAILABLE',
        connection: edge('validate', 'missing'),
      },
      {
        graph: { ...graph, edges: [edge('validate', 'filter'), edge('validate', 'transform')] },
        code: 'GRAPH_INVALID',
        path: 'graph.edges[1]',
        issue: 'NON_SEQUENTIAL_CONNECTION',
        connection: edge('validate', 'transform'),
      },
      { graph: { ...graph, edges: [] }, code: 'GRAPH_INVALID', path: 'graph.nodes[0]', block: 'validate' },
      {
        graph: {
          nodes: Array.from({ length: 31 }, (_, i) => node('export', { delimiter: ',' }, 'node-' + i)),
          edges: [],
        },
        code: 'GRAPH_INVALID',
        path: 'graph.nodes[30]',
        block: 'node-30',
      },
      {
        graph: { nodes: [node('filter', { column: 'price', operator: 'GT' })], edges: [] },
        code: 'PARAMETERS_INVALID',
        path: 'graph.nodes[0].parameters.value',
        block: 'filter',
      },
      {
        graph: { nodes: [node('transform', { source: 'price', target: 'price' })], edges: [] },
        code: 'PARAMETERS_INVALID',
        path: 'graph.nodes[0].parameters.target',
        block: 'transform',
      },
      {
        graph: { nodes: [node('export', { delimiter: '|' })], edges: [] },
        code: 'PARAMETERS_INVALID',
        path: 'graph.nodes[0].parameters.delimiter',
        block: 'export',
      },
      {
        graph: { nodes: [node('validate', { required_columns: ['a', ''] })], edges: [] },
        code: 'PARAMETERS_INVALID',
        path: 'graph.nodes[0].parameters.required_columns[1]',
        block: 'validate',
      },
      {
        graph: { nodes: [node('filter', { column: 'price', operator: 'GT', value: '10' })], edges: [] },
        code: 'PARAMETERS_INVALID',
        path: 'graph.nodes[0].parameters.value',
        block: 'filter',
      },
    ];
    for (const invalid of cases) {
      const result = await error(await save('workflows', { ...create, graph: invalid.graph }), 422);
      assert.equal(result.code, invalid.code);
      const field = result.field_errors.find((field) => field.path === invalid.path);
      assert.ok(field, JSON.stringify(result));
      assert.equal(field.node_client_id, invalid.block);
      assert.deepEqual(field.edge, invalid.connection);
      if (invalid.issue) {
        assert.equal(field.code, invalid.issue);
      }
    }

    const historicalId = randomUUID();
    await database.query(
      `
      INSERT INTO app.operation_versions (id, code, title, version, input_kind, output_kind, parameter_contract, description)
      VALUES ($1, 'historical', 'Historical operation', 1, 'JSON', 'CSV', '{"type":"object"}', '')
    `,
      [historicalId],
    );
    const incompatible = {
      nodes: [
        node('export', { delimiter: ';' }),
        {
          ...node('filter', {}),
          operation_version_id: historicalId,
          client_id: 'historical',
        },
      ],
      edges: [edge('export', 'historical')],
    };
    const mismatch = await error(await save('workflows', { ...create, graph: incompatible }), 422);
    assert.deepEqual(
      mismatch.field_errors.find((field) => field.code === 'INCOMPATIBLE_CONNECTION')?.edge,
      incompatible.edges[0],
    );

    assert.equal((await error(await read('workflow-saves/' + create.request_key), 404)).code, 'RESOURCE_UNAVAILABLE');
    assert.deepEqual(await (await read('workflows')).json(), { items: [], next_cursor: null });
    assert.equal(
      (await error(await save('workflows', create, cookie, 'https://other.example.test'), 403)).code,
      'ORIGIN_FORBIDDEN',
    );
  });

  let first: z.infer<typeof saveResponse> | undefined;
  await t.test('concurrent retries publish one version and reads restore the graph after restart', async () => {
    const [left, right] = await Promise.all([
      save('workflows', create).then(saved),
      save('workflows', create).then(saved),
    ]);
    first = left;
    assert.deepEqual(left, right);
    assert.equal(left.version.version, 1);
    const ids = new Map(left.node_id_map.map((entry) => [entry.client_id, entry.node_id]));
    assert.equal(ids.size, graph.nodes.length);
    assert.deepEqual(
      left.graph.nodes,
      graph.nodes.map(({ client_id, ...original }) => ({ ...original, id: ids.get(client_id) })),
    );
    assert.deepEqual(
      left.graph.edges,
      graph.edges.map(({ source_client_id, target_client_id }) => ({
        source_node_id: ids.get(source_client_id),
        target_node_id: ids.get(target_client_id),
      })),
    );
    const reordered = {
      ...create,
      graph: {
        ...graph,
        nodes: graph.nodes.map((item) =>
          item.client_id === 'filter' ? { ...item, parameters: { value: 10, operator: 'GT', column: 'price' } } : item,
        ),
      },
    };
    assert.deepEqual(await saved(await save('workflows', reordered)), left);
    assert.equal(
      (await error(await save('workflows', { ...create, name: 'Different' }), 409)).code,
      'REQUEST_KEY_CONFLICT',
    );
    await app.close();
    app = await workflowsAppModule.createWorkflowsApp(config);
    await app.listen(0, '127.0.0.1');
    origin = await app.getUrl();
    const recovery = await read('workflow-saves/' + create.request_key);
    assert.equal(recovery.status, 200);
    const recovered = z.object({ state: z.literal('SUCCEEDED'), result: saveResponse }).parse(await recovery.json());
    assert.deepEqual(recovered.result, left);
    const version = await read('workflow-versions/' + left.version.id);
    assert.equal(version.status, 200);
    const versionBody = z
      .object({
        graph: saveResponse.shape.graph,
        operations: operationResponse.array(),
        workflow_id: z.uuid(),
      })
      .parse(await version.json());
    assert.deepEqual(versionBody.graph, left.graph);
    assert.equal(versionBody.workflow_id, left.workflow.id);
    assert.equal(versionBody.operations.length, 4);

    await assert.rejects(
      database.query('UPDATE app.workflow_nodes SET title = $1 WHERE workflow_version_id = $2', [
        'Modified',
        left.version.id,
      ]),
      { code: '23514' },
    );
    await assert.rejects(
      database.query('DELETE FROM app.workflow_edges WHERE workflow_version_id = $1', [left.version.id]),
      {
        code: '23514',
      },
    );
    await assert.rejects(
      database.query('UPDATE app.workflow_versions SET published_at = NULL WHERE id = $1', [left.version.id]),
      {
        code: '23514',
      },
    );
  });

  await t.test('only one concurrent edit wins and old versions stay readable and owner-scoped', async () => {
    assert.ok(first);
    const path = 'workflows/' + first.workflow.id + '/versions';
    const revise = {
      request_key: randomUUID(),
      base_version_id: first.version.id,
      graph: { nodes: [node('export', { delimiter: ';' })], edges: [] },
    };
    const [left, right] = await Promise.all([save(path, revise), save(path, { ...revise, request_key: randomUUID() })]);
    assert.deepEqual([left.status, right.status].sort(), [201, 409]);
    const second = await saved(left.status === 201 ? left : right);
    const conflict = await error(left.status === 409 ? left : right, 409);
    assert.equal(second.version.version, 2);
    assert.equal(conflict.code, 'VERSION_CONFLICT');
    assert.equal(conflict.current_version_id, second.version.id);

    const historical = z
      .object({ graph: saveResponse.shape.graph })
      .parse(await (await read('workflow-versions/' + first.version.id)).json());
    assert.deepEqual(historical.graph, first.graph);
    const detail = z
      .object({ latest_version: z.object({ id: z.uuid() }) })
      .parse(await (await read('workflows/' + first.workflow.id)).json());
    assert.equal(detail.latest_version.id, second.version.id);
    await database.query('INSERT INTO app.workflow_versions (id, workflow_id, version) VALUES ($1, $2, 3)', [
      randomUUID(),
      first.workflow.id,
    ]);
    const [listed] = (await readWorkflowPage(read)).items;
    assert.equal(listed?.latest_version?.id, second.version.id);
    assert.equal(listed?.latest_version?.version, 2);
    assert.equal(listed?.node_count, 1);
    assert.deepEqual(listed?.operation_codes, ['export']);
    assert.deepEqual(await (await read('workflows', otherCookie)).json(), { items: [], next_cursor: null });
    for (const resource of [
      'workflows/' + first.workflow.id,
      'workflow-versions/' + first.version.id,
      'workflow-saves/' + create.request_key,
    ]) {
      assert.equal((await error(await read(resource, otherCookie), 404)).code, 'RESOURCE_UNAVAILABLE');
    }
    assert.equal((await error(await save(path, revise, otherCookie), 404)).code, 'RESOURCE_UNAVAILABLE');
  });

  await t.test('publishes the maximum-length chain with 30 blocks', async () => {
    const nodes = Array.from({ length: 30 }, (_, index) => node('export', { delimiter: ',' }, 'block-' + index));
    const edges = Array.from({ length: 29 }, (_, index) => edge('block-' + index, 'block-' + (index + 1)));
    const result = await saved(
      await save(
        'workflows',
        {
          request_key: randomUUID(),
          name: '30 blocks',
          graph: { nodes, edges },
        },
        otherCookie,
      ),
    );
    assert.equal(result.graph.nodes.length, 30);
    assert.equal(result.graph.edges.length, 29);
    const page = await readWorkflowPage(read, {}, otherCookie);
    assert.equal(page.items.length, 1);
    assert.equal(page.items[0]?.id, result.workflow.id);
    assert.equal(page.items[0]?.node_count, 30);
    assert.deepEqual(page.items[0]?.operation_codes, Array<string>(30).fill('export'));
  });

  await t.test(
    'BE-14.1 lists published CSV and IMAGE operations in edge order and handles unversioned workflows',
    async () => {
      const csv = await saved(
        await save('workflows', {
          request_key: randomUUID(),
          name: 'Orders',
          graph: {
            nodes: [
              node('export', { delimiter: ',' }),
              node('filter', { column: 'price', operator: 'LT', value: 100 }, 'upper'),
              node('validate', { required_columns: ['price'] }),
              node('filter', { column: 'price', operator: 'GT', value: 10 }, 'lower'),
            ],
            edges: [edge('upper', 'export'), edge('validate', 'lower'), edge('lower', 'upper')],
          },
        }),
      );
      const catalog = z
        .object({
          items: z.object({ id: z.uuid(), code: z.string(), input_kind: z.literal('IMAGE') }).array(),
        })
        .parse(await (await read('operations?input_kind=IMAGE')).json());
      function imageNode(code: string, parameters: object) {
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
      const image = await saved(
        await save('workflows', {
          request_key: randomUUID(),
          name: 'Photos',
          graph: {
            nodes: [imageNode('resize', { max_width: 100, max_height: 80 }), imageNode('export', { format: 'PNG' })],
            edges: [edge('resize', 'export')],
          },
        }),
      );
      const emptyId = randomUUID();
      await database.query(
        'INSERT INTO app.workflows (id, owner_id, name) SELECT $1, owner_id, $2 FROM app.workflows WHERE id = $3',
        [emptyId, 'Empty', csv.workflow.id],
      );
      const { items } = await readWorkflowPage(read);
      for (const [id, input, codes] of [
        [csv.workflow.id, 'CSV', ['validate', 'filter', 'filter', 'export']],
        [image.workflow.id, 'IMAGE', ['resize', 'export']],
        [emptyId, null, []],
      ] satisfies [string, string | null, string[]][]) {
        const item = items.find((entry) => entry.id === id);
        assert.ok(item);
        assert.equal(item.input_kind, input);
        assert.equal(item.node_count, codes.length);
        assert.deepEqual(item.operation_codes, codes);
        if (id === emptyId) assert.equal(item.latest_version, null);
      }
    },
  );

  await t.test('the OpenAPI list contract covers populated and unversioned workflows', async () => {
    const paths = await readOpenApi(origin);
    const route = '/api/v1/workflows';
    const { get } = z
      .object({ get: z.object({ parameters: z.array(z.object({ name: z.string() })) }) })
      .parse(paths[route]);
    assert.deepEqual(get.parameters.map((param) => param.name).sort(), ['cursor', 'q', 'sort']);
    assertResponse(responseSchema(paths, route, 'get', 200), await (await read('workflows')).json());
  });

  await t.test('BE-14.2 lists, filters and paginates only workflows owned by the active user', async (context) => {
    assert.ok(first);
    await verifyWorkflowPagination(context, database, app.get(DataSource).logger, read, otherCookie, first.workflow.id);
  });

  await t.test('logout revokes access to workflow lists', async () => {
    await settings.logout();
    assert.equal((await error(await read('workflows'), 401)).code, 'AUTH_REQUIRED');
  });
}

import { createHash, randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { DataSource } from 'typeorm';
import { z } from 'zod';

import type { SaveWorkflowInput } from '../contracts/inputs/save-workflow.input';
import type { ListWorkflowsParams, OwnerResourceParams, WorkflowChange } from '../contracts/params/workflow.params';
import type { SaveWorkflowResult } from '../contracts/results/save-workflow.result';
import type { SavedWorkflowVersionResult } from '../contracts/results/saved-workflow-version.result';
import type {
  GraphInput,
  OperationVersion,
  Workflow,
  WorkflowCard,
  WorkflowGraph,
  WorkflowListItem,
  WorkflowMetadata,
  WorkflowVersion,
} from '../contracts/workflow.types';
import { asParameters } from '../helpers/validate-graph.helper';

const parameters = z.record(z.string(), z.json());
const workflowRow = z.object({
  id: z.uuid(),
  name: z.string(),
  created_at: z.date(),
  archived_at: z.date().nullable(),
});
const versionRow = z.object({
  id: z.uuid(),
  version: z.int().positive(),
  created_at: z.date(),
  workflow_id: z.uuid(),
  published_at: z.date(),
});
const nodeRow = z.object({
  id: z.uuid(),
  operation_version_id: z.uuid(),
  title: z.string(),
  parameters,
  position_x: z.number(),
  position_y: z.number(),
});
const edgeRow = z.object({ source_node_id: z.uuid(), target_node_id: z.uuid() });
const operationRow = z.object({
  id: z.uuid(),
  code: z.string(),
  title: z.string(),
  version: z.int().positive(),
  input_kind: z.enum(['CSV', 'JSON', 'IMAGE']),
  output_kind: z.enum(['CSV', 'JSON', 'IMAGE']),
  parameter_contract: parameters,
  description: z.string(),
});
const metadataRow = workflowRow.extend({ is_pinned: z.boolean() });
const listRow = metadataRow.extend({
  latest_id: z.uuid().nullable(),
  latest_version: z.int().positive().nullable(),
  latest_created_at: z.date().nullable(),
});
const cardRow = listRow.extend({ sort_key: z.string() });
const stepRow = z.object({
  workflow_version_id: z.uuid(),
  id: z.uuid(),
  source_node_id: z.uuid().nullable(),
  code: z.string(),
  input_kind: z.enum(['CSV', 'IMAGE']),
});
const saveRow = z.object({ workflow_version_id: z.uuid(), client_ids: z.array(z.string()) });

function fingerprint(input: SaveWorkflowInput): Buffer {
  const intent =
    input.kind === 'copy'
      ? { kind: input.kind, name: input.name, sourceVersionId: input.sourceVersionId }
      : input.kind === 'create'
        ? { kind: input.kind, name: input.name, graph: input.graph }
        : { kind: input.kind, workflowId: input.workflowId, baseVersionId: input.baseVersionId, graph: input.graph };
  const serialized = JSON.stringify(intent, (_key, value: unknown): unknown => {
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      const object: Record<string, unknown> = Object.fromEntries(Object.entries(value));
      return Object.fromEntries(
        Object.keys(object)
          .sort()
          .map((field) => [field, object[field]]),
      );
    }
    return value;
  });
  return createHash('sha256').update(serialized).digest();
}

function mapWorkflow(row: z.infer<typeof workflowRow>): Workflow {
  return { id: row.id, name: row.name, createdAt: row.created_at, archivedAt: row.archived_at };
}

function mapVersion(row: z.infer<typeof versionRow>): WorkflowVersion {
  return {
    id: row.id,
    version: row.version,
    createdAt: row.created_at,
    workflowId: row.workflow_id,
    publishedAt: row.published_at,
  };
}

function mapOperation(row: z.infer<typeof operationRow>): OperationVersion {
  return {
    id: row.id,
    code: row.code,
    title: row.title,
    description: row.description,
    version: row.version,
    inputKind: row.input_kind,
    outputKind: row.output_kind,
    parameterContract: row.parameter_contract,
  };
}

function mapListItem(row: z.infer<typeof listRow>): WorkflowListItem {
  return {
    ...mapWorkflow(row),
    isPinned: row.is_pinned,
    latestVersion:
      row.latest_id === null || row.latest_version === null || row.latest_created_at === null
        ? null
        : { id: row.latest_id, version: row.latest_version, createdAt: row.latest_created_at },
  };
}

const workflowColumns = `w.id, w.name, w.created_at, w.archived_at, w.is_pinned,
  v.id AS latest_id, v.version AS latest_version, v.created_at AS latest_created_at`;
const latestVersionJoin = `
  LEFT JOIN LATERAL (
    SELECT id, version, created_at FROM app.workflow_versions WHERE workflow_id = w.id AND published_at IS NOT NULL
    ORDER BY version DESC LIMIT 1
  ) v ON TRUE
`;

function workflowPageQuery(params: ListWorkflowsParams, limit: number): { sql: string; values: (string | number)[] } {
  const { sort, q, ownerId, cursor } = params;
  const ascending = sort.endsWith('_asc');
  const direction = ascending ? 'ASC' : 'DESC';
  const bySteps = sort.startsWith('steps');
  const byName = sort.startsWith('name');
  const name = 'LOWER(w.name COLLATE "pg_c_utf8")';
  const key = bySteps ? 'steps.total' : byName ? name : 'w.created_at';
  const order = `ORDER BY ${key} ${direction}, w.id ${direction}`;
  const values: (string | number)[] = [ownerId, limit];
  const bind = (value: string): string => '$' + values.push(value);
  const search = q ? `AND STRPOS(${name}, LOWER(${bind(q)}::text COLLATE "pg_c_utf8")) > 0` : '';
  let seek = '';
  if (cursor) {
    const id = bind(cursor.id);
    if (cursor.key === undefined) {
      seek = `AND (w.created_at, w.id) < (SELECT created_at, id FROM app.workflows WHERE owner_id = $1 AND id = ${id})`;
    } else {
      seek = `AND (${key}, w.id) ${ascending ? '>' : '<'} (${bind(cursor.key)}, ${id}::uuid)`;
    }
  }
  const pins = params.pinnedOnly ? 'AND w.is_pinned' : '';
  const archive = params.archivedOnly ? 'w.archived_at IS NOT NULL' : 'w.archived_at IS NULL';
  const page = `WHERE w.owner_id = $1 AND ${archive} ${pins} ${search} ${seek} ${order} LIMIT $2`;

  if (bySteps) {
    return {
      sql: `SELECT ${workflowColumns}, steps.total::text AS sort_key
            FROM app.workflows w ${latestVersionJoin}
            CROSS JOIN LATERAL (
              SELECT COUNT(*)::int AS total FROM app.workflow_nodes WHERE workflow_version_id = v.id
            ) steps
            ${page}`,
      values,
    };
  }
  // Limit first, then resolve only the versions on this page. Preserve PostgreSQL microseconds in the seek key.
  const textKey = byName ? name : `TO_CHAR(w.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
  return {
    sql: `SELECT ${workflowColumns}, ${textKey} AS sort_key
          FROM (SELECT w.id, w.name, w.created_at, w.archived_at, w.is_pinned FROM app.workflows w ${page}) w
          ${latestVersionJoin}
          ${order}`,
    values,
  };
}

// Ordinal records the editor's array order. A published graph is one immutable chain.
function mapCards(rows: z.infer<typeof cardRow>[], steps: z.infer<typeof stepRow>[]): WorkflowCard[] {
  const chains = new Map<string, Map<string | null, z.infer<typeof stepRow>>>();
  for (const step of steps) {
    const chain = chains.get(step.workflow_version_id) ?? new Map<string | null, z.infer<typeof stepRow>>();
    chain.set(step.source_node_id, step);
    chains.set(step.workflow_version_id, chain);
  }
  return rows.map((row) => {
    const item = { ...mapListItem(row), sortKey: row.sort_key };
    if (!row.latest_id) return { ...item, inputKind: null, operationCodes: [] };
    const chain = chains.get(row.latest_id);
    const root = chain?.get(null);
    if (!root || !chain) throw new Error('Published workflow has no root');
    const operationCodes = [root.code];
    let node = chain.get(root.id);
    while (node && operationCodes.length < chain.size) {
      operationCodes.push(node.code);
      node = chain.get(node.id);
    }
    if (node || operationCodes.length !== chain.size) throw new Error('Invalid published workflow chain');
    return { ...item, inputKind: root.input_kind, operationCodes };
  });
}

async function findOperations(manager: EntityManager, ids: string[]): Promise<OperationVersion[]> {
  const rows: unknown = await manager.query(
    'SELECT * FROM app.operation_versions WHERE id = ANY($1::uuid[]) ORDER BY code, version',
    [ids],
  );
  return operationRow.array().parse(rows).map(mapOperation);
}

async function findVersion(manager: EntityManager, params: OwnerResourceParams): Promise<WorkflowVersion | null> {
  const rows: unknown = await manager.query(
    `
    SELECT v.* FROM app.workflow_versions v JOIN app.workflows w ON w.id = v.workflow_id
    WHERE v.id = $1 AND w.owner_id = $2 AND v.published_at IS NOT NULL
  `,
    [params.id, params.ownerId],
  );
  const [row] = versionRow.array().parse(rows);
  return row ? mapVersion(row) : null;
}

async function readGraph(manager: EntityManager, versionId: string): Promise<WorkflowGraph> {
  const nodeRows: unknown = await manager.query(
    'SELECT * FROM app.workflow_nodes WHERE workflow_version_id = $1 ORDER BY ordinal',
    [versionId],
  );
  const edgeRows: unknown = await manager.query(
    'SELECT * FROM app.workflow_edges WHERE workflow_version_id = $1 ORDER BY ordinal',
    [versionId],
  );
  return {
    nodes: nodeRow
      .array()
      .parse(nodeRows)
      .map((node) => ({
        id: node.id,
        operationVersionId: node.operation_version_id,
        title: node.title,
        parameters: node.parameters,
        positionX: node.position_x,
        positionY: node.position_y,
      })),
    edges: edgeRow
      .array()
      .parse(edgeRows)
      .map((edge) => ({
        sourceNodeId: edge.source_node_id,
        targetNodeId: edge.target_node_id,
      })),
  };
}

async function readSaveResult(
  manager: EntityManager,
  ownerId: string,
  versionId: string,
  clientIds: string[],
): Promise<SaveWorkflowResult> {
  const version = await findVersion(manager, { ownerId, id: versionId });
  if (version === null) {
    throw new Error('Saved version is missing');
  }
  const rows: unknown = await manager.query('SELECT * FROM app.workflows WHERE id = $1 AND owner_id = $2', [
    version.workflowId,
    ownerId,
  ]);
  const [workflow] = workflowRow.array().parse(rows);
  if (!workflow) {
    throw new Error('Saved workflow is missing');
  }
  const graph = await readGraph(manager, versionId);
  return {
    workflow: mapWorkflow(workflow),
    version,
    graph,
    nodeIdMap: graph.nodes.map((node, index) => {
      const clientId = clientIds[index];
      if (clientId === undefined) {
        throw new Error('Saved node mapping is missing');
      }
      return { clientId, nodeId: node.id };
    }),
  };
}

export class WorkflowSaveRepository {
  constructor(private readonly manager: EntityManager) {}

  async findRecordedSave(input: SaveWorkflowInput): Promise<SaveWorkflowResult | 'conflict' | null> {
    const rows: unknown = await this.manager.query(
      `
      SELECT workflow_version_id, client_ids,
             request_fingerprint = $3 AS matches
      FROM app.workflow_saves WHERE owner_id = $1 AND request_key = $2
    `,
      [input.ownerId, input.requestKey, fingerprint(input)],
    );
    const [save] = saveRow.extend({ matches: z.boolean() }).array().parse(rows);
    if (!save) {
      return null;
    }
    return save.matches
      ? readSaveResult(this.manager, input.ownerId, save.workflow_version_id, save.client_ids)
      : 'conflict';
  }

  async lockWorkflow(params: OwnerResourceParams): Promise<VersionSummaryResult | null> {
    const workflows: unknown = await this.manager.query(
      'SELECT id FROM app.workflows WHERE id = $1 AND owner_id = $2 AND archived_at IS NULL FOR UPDATE',
      [params.id, params.ownerId],
    );
    if (z.object({ id: z.uuid() }).array().parse(workflows).length === 0) {
      return null;
    }
    const rows: unknown = await this.manager.query(
      `
      SELECT id, version FROM app.workflow_versions
      WHERE workflow_id = $1 AND published_at IS NOT NULL ORDER BY version DESC LIMIT 1
    `,
      [params.id],
    );
    const [latest] = z.object({ id: z.uuid(), version: z.int().positive() }).array().parse(rows);
    if (!latest) {
      throw new Error('Published workflow has no version');
    }
    return latest;
  }

  findOperations(ids: string[]): Promise<OperationVersion[]> {
    return findOperations(this.manager, ids);
  }

  async copySource(params: OwnerResourceParams): Promise<GraphInput | null> {
    // Keep the source active until commit. A published version and its graph are immutable.
    const rows: unknown = await this.manager.query(
      `SELECT v.id FROM app.workflow_versions v JOIN app.workflows w ON w.id = v.workflow_id
       WHERE v.id = $1 AND w.owner_id = $2 AND w.archived_at IS NULL AND v.published_at IS NOT NULL
       FOR SHARE OF w`,
      [params.id, params.ownerId],
    );
    if (!z.array(z.object({ id: z.uuid() })).parse(rows).length) return null;
    const graph = await readGraph(this.manager, params.id);
    return {
      nodes: graph.nodes.map(({ id, ...node }) => ({ ...node, clientId: id })),
      edges: graph.edges.map(({ sourceNodeId, targetNodeId }) => ({
        sourceClientId: sourceNodeId,
        targetClientId: targetNodeId,
      })),
    };
  }

  async publish(input: SaveWorkflowInput, version: number, graph: GraphInput): Promise<SaveWorkflowResult> {
    const { ownerId, requestKey } = input;
    const workflowId = input.kind === 'revise' ? input.workflowId : randomUUID();
    if (input.kind !== 'revise') {
      await this.manager.query('INSERT INTO app.workflows (id, owner_id, name) VALUES ($1, $2, $3)', [
        workflowId,
        ownerId,
        input.name,
      ]);
    }
    const versionId = randomUUID();
    await this.manager.query('INSERT INTO app.workflow_versions (id, workflow_id, version) VALUES ($1, $2, $3)', [
      versionId,
      workflowId,
      version,
    ]);
    const nodeIds = new Map<string, string>();
    const nodes = graph.nodes.map((node, ordinal) => {
      const id = randomUUID();
      nodeIds.set(node.clientId, id);
      return {
        id,
        ordinal,
        operation_version_id: node.operationVersionId,
        title: node.title,
        parameters: asParameters(node.parameters),
        position_x: node.positionX,
        position_y: node.positionY,
      };
    });
    const edges = graph.edges.map((edge, ordinal) => ({
      ordinal,
      source_node_id: nodeIds.get(edge.sourceClientId),
      target_node_id: nodeIds.get(edge.targetClientId),
    }));

    await this.manager.query(
      `
      INSERT INTO app.workflow_nodes
        (workflow_version_id, id, ordinal, operation_version_id, title, parameters, position_x, position_y)
      SELECT $1, id, ordinal, operation_version_id, title, parameters, position_x, position_y
      FROM JSONB_TO_RECORDSET($2::jsonb) AS node(
        id uuid, ordinal integer, operation_version_id uuid, title text,
        parameters jsonb, position_x double precision, position_y double precision
      )
    `,
      [versionId, JSON.stringify(nodes)],
    );
    await this.manager.query(
      `
      INSERT INTO app.workflow_edges (workflow_version_id, ordinal, source_node_id, target_node_id)
      SELECT $1, ordinal, source_node_id, target_node_id
      FROM JSONB_TO_RECORDSET($2::jsonb) AS edge(ordinal integer, source_node_id uuid, target_node_id uuid)
    `,
      [versionId, JSON.stringify(edges)],
    );
    await this.manager.query('UPDATE app.workflow_versions SET published_at = CLOCK_TIMESTAMP() WHERE id = $1', [
      versionId,
    ]);

    const clientIds = [...nodeIds.keys()];
    await this.manager.query(
      `
      INSERT INTO app.workflow_saves (owner_id, request_key, request_fingerprint, workflow_version_id, client_ids)
      VALUES ($1, $2, $3, $4, $5)
    `,
      [ownerId, requestKey, fingerprint(input), versionId, clientIds],
    );
    return readSaveResult(this.manager, ownerId, versionId, clientIds);
  }
}

interface VersionSummaryResult {
  id: string;
  version: number;
}

@Injectable()
export class WorkflowsRepository {
  constructor(private readonly database: DataSource) {}

  async listOperations(kind: 'CSV' | 'IMAGE'): Promise<OperationVersion[]> {
    const rows: unknown = await this.database.query(
      'SELECT * FROM app.operation_versions WHERE input_kind = $1 AND output_kind = $1 ORDER BY code, version',
      [kind],
    );
    return operationRow.array().parse(rows).map(mapOperation);
  }

  async list(params: ListWorkflowsParams, limit: number): Promise<WorkflowCard[]> {
    const { sql, values } = workflowPageQuery(params, limit);
    const rows: unknown = await this.database.query(sql, values);
    const page = cardRow.array().parse(rows);
    const versionIds = page.flatMap((row) => row.latest_id ?? []);
    if (versionIds.length === 0) return mapCards(page, []);
    // Only IDs selected above are eligible. Never read node parameters, titles or files for a listing.
    const steps: unknown = await this.database.query(
      `SELECT n.workflow_version_id, n.id, e.source_node_id, o.code, o.input_kind
       FROM app.workflow_nodes n
       JOIN app.operation_versions o ON o.id = n.operation_version_id
       LEFT JOIN app.workflow_edges e ON e.workflow_version_id = n.workflow_version_id
         AND e.target_node_id = n.id AND e.workflow_version_id = ANY($1::uuid[])
       WHERE n.workflow_version_id = ANY($1::uuid[])`,
      [versionIds],
    );
    return mapCards(page, stepRow.array().parse(steps));
  }

  async changeMetadata(params: OwnerResourceParams, change: WorkflowChange): Promise<WorkflowMetadata | null> {
    const assignments = {
      rename: 'name = $3',
      archive: 'archived_at = COALESCE(archived_at, CLOCK_TIMESTAMP())',
      restore: 'archived_at = NULL',
    };
    // The existing archive trigger clears pins. Repeating an archive keeps the original timestamp.
    const rows: unknown = await this.database.query(
      `WITH updated AS (
         UPDATE app.workflows SET ${assignments[change.kind]}
         WHERE id = $1 AND owner_id = $2 ${change.kind === 'rename' ? 'AND archived_at IS NULL' : ''}
         RETURNING id, name, created_at, archived_at, is_pinned
       ) SELECT * FROM updated`,
      change.kind === 'rename' ? [params.id, params.ownerId, change.name] : [params.id, params.ownerId],
    );
    const [row] = metadataRow.array().parse(rows);
    return row ? { ...mapWorkflow(row), isPinned: row.is_pinned } : null;
  }

  async setPin(params: OwnerResourceParams, isPinned: boolean): Promise<boolean | null> {
    // Check ownership and archive status in the same statement that sets the requested state.
    const rows: unknown = await this.database.query(
      `WITH updated AS (
         UPDATE app.workflows SET is_pinned = $3
         WHERE id = $1 AND owner_id = $2 AND archived_at IS NULL
         RETURNING is_pinned
       ) SELECT is_pinned FROM updated`,
      [params.id, params.ownerId, isPinned],
    );
    const [row] = z.object({ is_pinned: z.boolean() }).array().parse(rows);
    return row?.is_pinned ?? null;
  }

  async findWorkflow(params: OwnerResourceParams): Promise<WorkflowListItem | null> {
    const rows: unknown = await this.database.query(
      `SELECT ${workflowColumns} FROM app.workflows w ${latestVersionJoin} WHERE w.id = $1 AND w.owner_id = $2`,
      [params.id, params.ownerId],
    );
    const [row] = listRow.array().parse(rows);
    return row ? mapListItem(row) : null;
  }

  async findPublishedVersion(params: OwnerResourceParams): Promise<SavedWorkflowVersionResult | null> {
    const version = await findVersion(this.database.manager, params);
    if (version === null) {
      return null;
    }
    const graph = await readGraph(this.database.manager, version.id);
    const operations = await findOperations(
      this.database.manager,
      graph.nodes.map((node) => node.operationVersionId),
    );
    return { version, graph, operations };
  }

  async findSave(params: OwnerResourceParams): Promise<SaveWorkflowResult | null> {
    const rows: unknown = await this.database.query(
      'SELECT workflow_version_id, client_ids FROM app.workflow_saves WHERE owner_id = $1 AND request_key = $2',
      [params.ownerId, params.id],
    );
    const [save] = saveRow.array().parse(rows);
    return save
      ? readSaveResult(this.database.manager, params.ownerId, save.workflow_version_id, save.client_ids)
      : null;
  }

  withSaveTransaction<T>(
    input: SaveWorkflowInput,
    save: (transaction: WorkflowSaveRepository) => Promise<T>,
  ): Promise<T> {
    return this.database.transaction(async (manager) => {
      await manager.query('SELECT PG_ADVISORY_XACT_LOCK(HASHTEXT($1), HASHTEXT($2))', [
        input.ownerId,
        input.requestKey,
      ]);
      return save(new WorkflowSaveRepository(manager));
    });
  }
}

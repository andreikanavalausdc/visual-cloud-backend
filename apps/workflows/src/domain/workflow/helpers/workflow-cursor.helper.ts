import { createHash } from 'node:crypto';

import { z } from 'zod';

import { RequestError } from '../../../../../../libs/bootstrap/src/http';
import { listWorkflowsDTO, resourceId } from '../contracts/dto/workflow.dto';
import type { ListWorkflowsParams } from '../contracts/params/workflow.params';
import type { WorkflowCard } from '../contracts/workflow.types';
import { parseWorkflowDTO } from './parse-workflow-dto.helper';

const cursorPayload = z.strictObject({ id: resourceId, key: z.string(), context: z.string() });

// Detect an incompatible page or a damaged token. The SQL owner predicate enforces access independently.
function context(params: ListWorkflowsParams, id: string, key: string): string {
  const scope = params.archivedOnly ? 'archive-v1' : params.pinnedOnly ? 'pinned-v1' : 1;
  return createHash('sha256')
    .update(JSON.stringify([scope, params.ownerId, params.q, params.sort, id, key]))
    .digest('base64url');
}

export function workflowCursor(params: ListWorkflowsParams, item: WorkflowCard): string {
  if (params.legacy) return item.id;
  const { id, sortKey: key } = item;
  return Buffer.from(JSON.stringify({ id, key, context: context(params, id, key) })).toString('base64url');
}

export function parseWorkflowListParams(ownerId: string, query: unknown): ListWorkflowsParams {
  const { q, sort, cursor, pinned_only, archived_only } = parseWorkflowDTO(listWorkflowsDTO, query);
  if (pinned_only === 'true' && archived_only === 'true') throw new RequestError('INVALID_REQUEST');
  const params: ListWorkflowsParams = {
    ownerId,
    q: q ?? '',
    sort: sort ?? 'created_desc',
    pinnedOnly: pinned_only === 'true',
    archivedOnly: archived_only === 'true',
    legacy: pinned_only !== 'true' && archived_only !== 'true' && q === undefined && sort === undefined,
  };
  if (cursor === undefined) return params;
  if (params.legacy) return { ...params, cursor: { id: parseWorkflowDTO(resourceId, cursor) } };

  const bytes = Buffer.from(cursor, 'base64url');
  if (bytes.toString('base64url') !== cursor) throw new RequestError('INVALID_REQUEST');
  let payload: unknown;
  try {
    payload = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new RequestError('INVALID_REQUEST');
  }
  const decoded = cursorPayload.safeParse(payload);
  if (!decoded.success) throw new RequestError('INVALID_REQUEST');
  const { id, key } = decoded.data;
  if (
    decoded.data.context !== context(params, id, key) ||
    (params.sort.startsWith('created') &&
      (!z.iso.datetime({ precision: 6 }).safeParse(key).success || key.startsWith('0000'))) ||
    (params.sort.startsWith('steps') && !/^(?:[0-9]|[12][0-9]|30)$/.test(key)) ||
    key.includes('\0') ||
    /\p{Surrogate}/u.test(key)
  ) {
    throw new RequestError('INVALID_REQUEST');
  }
  return { ...params, cursor: { id, key } };
}

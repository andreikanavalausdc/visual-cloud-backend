import { z } from 'zod';

function isStorableText(value: string): boolean {
  return !value.includes('\0') && !/\p{Surrogate}/u.test(value);
}

const title = (max: number) => z.string().trim().min(1).max(max).refine(isStorableText);
const clientId = z.string().min(1).max(128).refine(isStorableText);
export const resourceId = z.uuid().transform((value) => value.toLowerCase());

export const workflowSort = z.enum(['created_desc', 'created_asc', 'name_asc', 'name_desc', 'steps_asc', 'steps_desc']);
export const listWorkflowsDTO = z.object({
  q: z.string().trim().max(120).refine(isStorableText).optional(),
  sort: workflowSort.optional(),
  pinned_only: z.enum(['true', 'false']).optional(),
  archived_only: z.enum(['true', 'false']).optional(),
  cursor: z.string().min(1).max(2048).optional(),
});

export const setWorkflowPinDTO = z.strictObject({ is_pinned: z.boolean() });
export const renameWorkflowDTO = z.strictObject({ name: title(120) });
export const archiveActionDTO = z.strictObject({}).optional();

export const graphDTO = z.strictObject({
  nodes: z.array(
    z.strictObject({
      client_id: clientId,
      operation_version_id: resourceId,
      title: title(80),
      parameters: z.json(),
      position_x: z.number(),
      position_y: z.number(),
    }),
  ),
  edges: z.array(
    z.strictObject({
      source_client_id: clientId,
      target_client_id: clientId,
    }),
  ),
});

export const createWorkflowDTO = renameWorkflowDTO.extend({ request_key: resourceId, graph: graphDTO });
export const copyWorkflowDTO = renameWorkflowDTO.extend({ request_key: resourceId, source_version_id: resourceId });
export const saveWorkflowVersionDTO = z.strictObject({
  request_key: resourceId,
  base_version_id: resourceId,
  graph: graphDTO,
});

import { z } from 'zod';

import type { GraphInput } from './workflow.types';

function isStorableText(value: string): boolean {
  return !value.includes('\0') && !/\p{Surrogate}/u.test(value);
}

const title = (max: number) => z.string().trim().min(1).max(max).refine(isStorableText);
const clientId = z.string().min(1).max(128).refine(isStorableText);
export const resourceId = z.uuid().transform((value) => value.toLowerCase());

const graphDTO = z.strictObject({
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

export const createWorkflowDTO = z.strictObject({ request_key: resourceId, name: title(120), graph: graphDTO });
export const saveWorkflowVersionDTO = z.strictObject({
  request_key: resourceId,
  base_version_id: resourceId,
  graph: graphDTO,
});

export function mapGraphDTOToGraphInput(graph: z.infer<typeof graphDTO>): GraphInput {
  return {
    nodes: graph.nodes.map((node) => ({
      clientId: node.client_id,
      operationVersionId: node.operation_version_id,
      title: node.title,
      parameters: node.parameters,
      positionX: node.position_x,
      positionY: node.position_y,
    })),
    edges: graph.edges.map((edge) => ({
      sourceClientId: edge.source_client_id,
      targetClientId: edge.target_client_id,
    })),
  };
}

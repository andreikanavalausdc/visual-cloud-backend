import type { z } from 'zod';

import type { graphDTO } from '../contracts/dto/workflow.dto';
import type { GraphInput } from '../contracts/workflow.types';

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

import { isDeepStrictEqual } from 'node:util';

import type { NodeEvidence, RunEvidence } from './research-client';
import type { Plan } from './study-protocol';

export function matchesImageLineage(
  snapshot: RunEvidence,
  nodes: NodeEvidence[],
  plan: Plan,
  inputId: string,
): boolean {
  const graph = snapshot.workflow?.graph;
  if (
    !graph ||
    snapshot.workflow?.version.id !== plan.workflowVersionId ||
    graph.nodes.length !== 2 ||
    graph.edges.length !== 1 ||
    plan.operations.length !== 2 ||
    snapshot.intermediate_files?.length !== 1 ||
    snapshot.results.length !== 1
  )
    return false;
  const [edge] = graph.edges;
  if (!edge) return false;
  const ordered = [edge.source_node_id, edge.target_node_id];
  const outputs = [snapshot.intermediate_files[0], snapshot.results[0]];
  return ordered.every((nodeId, index) => {
    const frozen = plan.operations[index];
    const published = graph.nodes.find((item) => item.id === nodeId);
    const node = nodes.find((item) => item.node_id === nodeId);
    const attempt = node?.attempts[0];
    const output = outputs[index];
    return (
      !!frozen &&
      !!published &&
      !!attempt &&
      !!output &&
      node?.attempts.length === 1 &&
      attempt.status === 'SUCCEEDED' &&
      published.operation_version_id === frozen.id &&
      node.operation.code === frozen.code &&
      node.operation.version === frozen.version &&
      node.operation.input_kind === 'IMAGE' &&
      node.operation.output_kind === 'IMAGE' &&
      isDeepStrictEqual(published.parameters, frozen.parameters) &&
      isDeepStrictEqual(node.operation.parameters, frozen.parameters) &&
      attempt.input.id === (index === 0 ? inputId : outputs[index - 1]?.upload.id) &&
      attempt.output?.id === output.upload.id &&
      output.source_attempt_id === attempt.id
    );
  });
}

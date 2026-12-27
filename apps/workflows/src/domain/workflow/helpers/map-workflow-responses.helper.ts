import type { SaveWorkflowResult } from '../contracts/results/save-workflow.result';
import type { SavedWorkflowVersionResult } from '../contracts/results/saved-workflow-version.result';
import type {
  OperationRTO,
  SavedVersionRTO,
  SaveWorkflowRTO,
  VersionSummaryRTO,
  WorkflowCardRTO,
  WorkflowGraphRTO,
  WorkflowListItemRTO,
  WorkflowRTO,
  WorkflowVersionRTO,
} from '../contracts/rto/workflow.rto';
import type {
  OperationVersion,
  VersionSummary,
  Workflow,
  WorkflowCard,
  WorkflowGraph,
  WorkflowListItem,
  WorkflowVersion,
} from '../contracts/workflow.types';

export function mapOperationToRTO(operation: OperationVersion): OperationRTO {
  return {
    id: operation.id,
    code: operation.code,
    title: operation.title,
    description: operation.description,
    version: operation.version,
    input_kind: operation.inputKind,
    output_kind: operation.outputKind,
    parameter_contract: operation.parameterContract,
  };
}

export function mapWorkflowToRTO(workflow: Workflow): WorkflowRTO {
  return {
    id: workflow.id,
    name: workflow.name,
    created_at: workflow.createdAt.toISOString(),
    archived_at: workflow.archivedAt?.toISOString() ?? null,
  };
}

function mapVersionSummaryToRTO(version: VersionSummary): VersionSummaryRTO {
  return { id: version.id, version: version.version, created_at: version.createdAt.toISOString() };
}

function mapWorkflowVersionToRTO(version: WorkflowVersion): WorkflowVersionRTO {
  return {
    ...mapVersionSummaryToRTO(version),
    workflow_id: version.workflowId,
    published_at: version.publishedAt.toISOString(),
  };
}

function mapWorkflowGraphToRTO(graph: WorkflowGraph): WorkflowGraphRTO {
  return {
    nodes: graph.nodes.map((node) => ({
      id: node.id,
      operation_version_id: node.operationVersionId,
      title: node.title,
      parameters: node.parameters,
      position_x: node.positionX,
      position_y: node.positionY,
    })),
    edges: graph.edges.map((edge) => ({
      source_node_id: edge.sourceNodeId,
      target_node_id: edge.targetNodeId,
    })),
  };
}

export function mapWorkflowListItemToRTO(workflow: WorkflowListItem): WorkflowListItemRTO {
  return {
    ...mapWorkflowToRTO(workflow),
    is_pinned: workflow.isPinned,
    latest_version: workflow.latestVersion ? mapVersionSummaryToRTO(workflow.latestVersion) : null,
  };
}

export function mapWorkflowCardToRTO(workflow: WorkflowCard): WorkflowCardRTO {
  return {
    ...mapWorkflowListItemToRTO(workflow),
    input_kind: workflow.inputKind,
    node_count: workflow.operationCodes.length,
    operation_codes: workflow.operationCodes,
  };
}

export function mapSavedVersionToRTO(saved: SavedWorkflowVersionResult): SavedVersionRTO {
  return {
    ...mapWorkflowVersionToRTO(saved.version),
    graph: mapWorkflowGraphToRTO(saved.graph),
    operations: saved.operations.map(mapOperationToRTO),
  };
}

export function mapSaveWorkflowResultToRTO(save: SaveWorkflowResult): SaveWorkflowRTO {
  return {
    workflow: mapWorkflowToRTO(save.workflow),
    version: mapWorkflowVersionToRTO(save.version),
    graph: mapWorkflowGraphToRTO(save.graph),
    node_id_map: save.nodeIdMap.map(({ clientId, nodeId }) => ({ client_id: clientId, node_id: nodeId })),
  };
}

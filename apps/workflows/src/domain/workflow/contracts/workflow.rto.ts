import type {
  OperationVersion,
  SavedVersion,
  SaveWorkflowResult,
  VersionSummary,
  Workflow,
  WorkflowGraph,
  WorkflowListItem,
  WorkflowVersion,
} from './workflow.types';

export interface OperationRTO {
  id: string;
  code: string;
  title: string;
  description: string;
  version: number;
  input_kind: OperationVersion['inputKind'];
  output_kind: OperationVersion['outputKind'];
  parameter_contract: OperationVersion['parameterContract'];
}

export interface WorkflowRTO {
  id: string;
  name: string;
  created_at: string;
  archived_at: string | null;
}

interface VersionSummaryRTO {
  id: string;
  version: number;
  created_at: string;
}

interface WorkflowVersionRTO extends VersionSummaryRTO {
  workflow_id: string;
  published_at: string;
}

interface WorkflowGraphRTO {
  nodes: {
    id: string;
    operation_version_id: string;
    title: string;
    parameters: OperationVersion['parameterContract'];
    position_x: number;
    position_y: number;
  }[];
  edges: { source_node_id: string; target_node_id: string }[];
}

export interface WorkflowListItemRTO extends WorkflowRTO {
  latest_version: VersionSummaryRTO | null;
}

export interface SavedVersionRTO extends WorkflowVersionRTO {
  graph: WorkflowGraphRTO;
  operations: OperationRTO[];
}

export interface SaveWorkflowRTO {
  workflow: WorkflowRTO;
  version: WorkflowVersionRTO;
  graph: WorkflowGraphRTO;
  node_id_map: { client_id: string; node_id: string }[];
}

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

function mapWorkflowToRTO(workflow: Workflow): WorkflowRTO {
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
    latest_version: workflow.latestVersion ? mapVersionSummaryToRTO(workflow.latestVersion) : null,
  };
}

export function mapSavedVersionToRTO(saved: SavedVersion): SavedVersionRTO {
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

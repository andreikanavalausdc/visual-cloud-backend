import type { json, z } from 'zod';

export type JsonValue = z.infer<ReturnType<typeof json>>;
export type Parameters = Record<string, JsonValue>;
export type DataKind = 'CSV' | 'JSON' | 'IMAGE';

export interface OperationVersion {
  id: string;
  code: string;
  title: string;
  version: number;
  inputKind: DataKind;
  outputKind: DataKind;
  parameterContract: Parameters;
  description: string;
}

export interface GraphNodeInput {
  clientId: string;
  operationVersionId: string;
  title: string;
  parameters: JsonValue;
  positionX: number;
  positionY: number;
}

export interface GraphEdgeInput {
  sourceClientId: string;
  targetClientId: string;
}

export interface GraphInput {
  nodes: GraphNodeInput[];
  edges: GraphEdgeInput[];
}

export type SaveWorkflowInput = { ownerId: string; requestKey: string; graph: GraphInput } & (
  { kind: 'create'; name: string } | { kind: 'revise'; workflowId: string; baseVersionId: string }
);

export interface Workflow {
  id: string;
  name: string;
  createdAt: Date;
  archivedAt: Date | null;
}

export interface VersionSummary {
  id: string;
  version: number;
  createdAt: Date;
}

export interface WorkflowVersion extends VersionSummary {
  workflowId: string;
  publishedAt: Date;
}

export interface WorkflowNode extends Omit<GraphNodeInput, 'clientId'> {
  id: string;
  parameters: Parameters;
}

export interface WorkflowEdge {
  sourceNodeId: string;
  targetNodeId: string;
}

export interface WorkflowGraph {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
}

export interface SaveWorkflowResult {
  workflow: Workflow;
  version: WorkflowVersion;
  graph: WorkflowGraph;
  nodeIdMap: { clientId: string; nodeId: string }[];
}

export interface SavedVersion {
  version: WorkflowVersion;
  graph: WorkflowGraph;
  operations: OperationVersion[];
}

export interface WorkflowListItem extends Workflow {
  latestVersion: VersionSummary | null;
}

export interface ListWorkflowsParams {
  ownerId: string;
  beforeId?: string;
}

export interface OwnerResourceParams {
  ownerId: string;
  id: string;
}

import type { Workflow, WorkflowGraph, WorkflowVersion } from '../workflow.types';

export interface SaveWorkflowResult {
  workflow: Workflow;
  version: WorkflowVersion;
  graph: WorkflowGraph;
  nodeIdMap: { clientId: string; nodeId: string }[];
}

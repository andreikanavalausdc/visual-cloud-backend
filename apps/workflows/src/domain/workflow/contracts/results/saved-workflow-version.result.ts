import type { OperationVersion, WorkflowGraph, WorkflowVersion } from '../workflow.types';

export interface SavedWorkflowVersionResult {
  version: WorkflowVersion;
  graph: WorkflowGraph;
  operations: OperationVersion[];
}

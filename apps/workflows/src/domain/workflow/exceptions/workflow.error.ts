import type { GraphEdgeInput } from '../contracts/workflow.types';

export interface GraphIssue {
  path: string;
  code: string;
  message: string;
  nodeClientId?: string;
  edge?: GraphEdgeInput;
}

export class GraphValidationError extends Error {
  constructor(
    readonly code: 'GRAPH_INVALID' | 'PARAMETERS_INVALID',
    readonly issues: GraphIssue[],
  ) {
    super(code);
  }
}

export class WorkflowUnavailableError extends Error {}

export class RequestKeyConflictError extends Error {}

export class VersionConflictError extends Error {
  constructor(readonly currentVersionId: string) {
    super('Workflow version changed');
  }
}

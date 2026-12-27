import type { GraphInput } from '../workflow.types';

export type SaveWorkflowInput = { ownerId: string; requestKey: string } & (
  | { kind: 'create'; name: string; graph: GraphInput }
  | { kind: 'copy'; name: string; sourceVersionId: string }
  | { kind: 'revise'; workflowId: string; baseVersionId: string; graph: GraphInput }
);

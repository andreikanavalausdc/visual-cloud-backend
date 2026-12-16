import type { GraphInput } from '../workflow.types';

export type SaveWorkflowInput = { ownerId: string; requestKey: string; graph: GraphInput } & (
  { kind: 'create'; name: string } | { kind: 'revise'; workflowId: string; baseVersionId: string }
);

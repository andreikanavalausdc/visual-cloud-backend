import type { z } from 'zod';

import type { workflowSort } from '../dto/workflow.dto';

export interface ListWorkflowsParams {
  ownerId: string;
  q: string;
  sort: z.infer<typeof workflowSort>;
  pinnedOnly: boolean;
  archivedOnly: boolean;
  legacy: boolean;
  cursor?: { id: string; key?: string };
}

export interface OwnerResourceParams {
  ownerId: string;
  id: string;
}

export type WorkflowChange = { kind: 'rename'; name: string } | { kind: 'archive' | 'restore' };

import type { z } from 'zod';

import type { workflowSort } from '../dto/workflow.dto';

export interface ListWorkflowsParams {
  ownerId: string;
  q: string;
  sort: z.infer<typeof workflowSort>;
  pinnedOnly: boolean;
  legacy: boolean;
  cursor?: { id: string; key?: string };
}

export interface OwnerResourceParams {
  ownerId: string;
  id: string;
}

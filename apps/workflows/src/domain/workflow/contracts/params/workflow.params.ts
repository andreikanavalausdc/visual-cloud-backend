export interface ListWorkflowsParams {
  ownerId: string;
  beforeId?: string;
}

export interface OwnerResourceParams {
  ownerId: string;
  id: string;
}

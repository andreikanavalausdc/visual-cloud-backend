import type { OperationVersion } from '../workflow.types';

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

export interface VersionSummaryRTO {
  id: string;
  version: number;
  created_at: string;
}

export interface WorkflowVersionRTO extends VersionSummaryRTO {
  workflow_id: string;
  published_at: string;
}

export interface WorkflowGraphRTO {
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

export interface WorkflowPinRTO {
  id: string;
  is_pinned: boolean;
}

export interface WorkflowMetadataRTO extends WorkflowRTO {
  is_pinned: boolean;
}

export interface WorkflowListItemRTO extends WorkflowMetadataRTO {
  latest_version: VersionSummaryRTO | null;
}

export interface WorkflowCardRTO extends WorkflowListItemRTO {
  input_kind: 'CSV' | 'IMAGE' | null;
  node_count: number;
  operation_codes: string[];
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

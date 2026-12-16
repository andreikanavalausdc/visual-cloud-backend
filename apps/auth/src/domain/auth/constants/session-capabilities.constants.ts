export const sessionFeatureFlags = {
  registration: false,
  workflow_management: false,
  history: false,
  detailed_measurements: false,
  cancellation: false,
  mobile_saved_run: false,
  research: false,
};

export const sessionCapabilities = {
  ...sessionFeatureFlags,
  supported_input_kinds: ['CSV'],
  max_upload_bytes: 10_485_760,
  max_graph_nodes: 30,
};

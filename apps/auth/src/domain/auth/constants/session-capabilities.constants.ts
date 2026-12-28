import { maxFileBytes } from '../../../../../../libs/shared/src/contracts/file-metadata.contract';
import { imageFormat, maxImagePixels } from '../../../../../../libs/shared/src/contracts/image.contract';
export const sessionFeatureFlags = {
  registration: false,
  profile_editing: true,
  workflow_management: true,
  json_to_csv: true,
  history: false,
  detailed_measurements: false,
  cancellation: false,
  mobile_saved_run: false,
  research: false,
};

export const sessionCapabilities = {
  ...sessionFeatureFlags,
  supported_input_kinds: ['CSV', 'IMAGE'],
  max_image_pixels: maxImagePixels,
  supported_image_formats: [...imageFormat.options],
  max_upload_bytes: maxFileBytes,
  max_graph_nodes: 30,
};

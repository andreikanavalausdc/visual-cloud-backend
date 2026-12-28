export type UploadErrorCode =
  | 'UPLOAD_TOO_LARGE'
  | 'UNSUPPORTED_FILE_TYPE'
  | 'INPUT_INVALID'
  | 'INVALID_JSON'
  | 'IMAGE_INVALID'
  | 'IMAGE_PIXEL_LIMIT_EXCEEDED'
  | 'IMAGE_ANIMATION_UNSUPPORTED'
  | 'RESOURCE_UNAVAILABLE'
  | 'UPLOAD_EXPIRED'
  | 'UPLOAD_DELETED'
  | 'REQUEST_KEY_CONFLICT'
  | 'ATTEMPT_OUTPUT_CONFLICT'
  | 'SERVICE_UNAVAILABLE';

export class UploadError extends Error {
  constructor(
    readonly code: UploadErrorCode,
    options?: ErrorOptions,
  ) {
    super(code, options);
  }
}

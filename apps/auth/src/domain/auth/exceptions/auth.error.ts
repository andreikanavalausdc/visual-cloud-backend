export class AuthError extends Error {
  constructor(
    readonly code: 'INVALID_CREDENTIALS' | 'AUTH_REQUIRED' | 'SERVICE_UNAVAILABLE',
    options?: ErrorOptions,
  ) {
    super(code, options);
  }
}

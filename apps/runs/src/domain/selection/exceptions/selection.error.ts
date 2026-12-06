export class SelectionError extends Error {
  constructor(readonly code: 'FORECAST_STALE' | 'FORECAST_UNAVAILABLE' | 'NO_ELIGIBLE_RUNTIME') {
    super(code);
  }
}

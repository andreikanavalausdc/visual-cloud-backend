export interface RunRequestParams {
  ownerId: string;
  workflowVersionId: string;
  requestKey: string;
}

export interface RunParams {
  ownerId: string;
  id: string;
}

export interface RunHistoryParams {
  ownerId: string;
  workflowId: string;
  cursor?: string;
}

export const runHistoryPageSize = 50;

export interface RunEventsParams extends RunParams {
  afterRevision: number;
}

export const runEventsBatchSize = 16;

export interface SessionCredentials {
  cookieName: string;
  token: string;
}

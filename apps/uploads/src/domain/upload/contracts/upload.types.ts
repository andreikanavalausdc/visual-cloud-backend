export const maxUploadBytes = 10 * 1024 * 1024;

export interface OwnerUploadParams {
  ownerId: string;
  id: string;
}

export interface UploadRequestParams {
  ownerId: string;
  uploadRequestKey: string;
}

interface RegisterUploadFile {
  ownerId: string;
  originalName: string;
  content: Buffer;
}

export type RegisterUploadInput = RegisterUploadFile &
  ({ kind: 'input'; uploadRequestKey: string } | { kind: 'output'; attemptId: string; delimiter: ',' | ';' });

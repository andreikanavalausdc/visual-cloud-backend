interface RegisterUploadFile {
  ownerId: string;
  originalName: string;
  content: Buffer;
}

export type RegisterUploadInput = RegisterUploadFile &
  (
    | { kind: 'input'; uploadRequestKey: string }
    | { kind: 'output'; attemptId: string; format: ',' | ';' | 'PNG' | 'JPEG' }
  );

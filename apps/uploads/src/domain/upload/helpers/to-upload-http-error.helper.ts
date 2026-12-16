import { RequestError } from '../../../../../../libs/bootstrap/src/http';
import { UploadError } from '../exceptions/upload.error';

export function toUploadHttpError(error: unknown): never {
  if (error instanceof UploadError) {
    throw new RequestError(error.code, { cause: error });
  }
  throw error;
}

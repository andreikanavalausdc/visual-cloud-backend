import { RequestError } from '../../../../../../libs/bootstrap/src/http';
import { AuthError } from '../exceptions/auth.error';

export function toAuthHttpError(error: unknown): never {
  if (error instanceof AuthError) {
    throw new RequestError(error.code, { cause: error.cause });
  }
  throw error;
}

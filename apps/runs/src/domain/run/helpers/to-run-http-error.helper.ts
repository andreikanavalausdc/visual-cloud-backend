import { RequestError } from '../../../../../../libs/bootstrap/src/http';
import { SelectionError } from '../../selection/exceptions/selection.error';
import {
  InputKindMismatchError,
  InvalidRunCursorError,
  RunDependencyUnavailableError,
  RunRequestKeyConflictError,
  RunUnavailableError,
} from '../exceptions/run.error';

export function toRunHttpError(error: unknown): never {
  if (error instanceof InputKindMismatchError) throw new RequestError('INPUT_KIND_MISMATCH');
  if (error instanceof InvalidRunCursorError) throw new RequestError('INVALID_REQUEST');
  if (error instanceof RunUnavailableError) {
    throw new RequestError('RESOURCE_UNAVAILABLE');
  }
  if (error instanceof RunRequestKeyConflictError) {
    throw new RequestError('REQUEST_KEY_CONFLICT');
  }
  if (error instanceof RunDependencyUnavailableError) {
    throw new RequestError('SERVICE_UNAVAILABLE', { cause: error.cause });
  }
  if (error instanceof SelectionError) {
    throw new RequestError(error.code);
  }
  throw error;
}

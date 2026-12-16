import { RequestError } from '../../../../../../libs/bootstrap/src/http';
import {
  GraphValidationError,
  RequestKeyConflictError,
  VersionConflictError,
  WorkflowUnavailableError,
} from '../exceptions/workflow.error';

export function toWorkflowHttpError(error: unknown): never {
  if (error instanceof GraphValidationError) {
    throw new RequestError(error.code, {
      fieldErrors: error.issues.map((issue) => ({
        path: issue.path,
        code: issue.code,
        message: issue.message,
        node_client_id: issue.nodeClientId,
        edge: issue.edge && {
          source_client_id: issue.edge.sourceClientId,
          target_client_id: issue.edge.targetClientId,
        },
      })),
    });
  }
  if (error instanceof VersionConflictError) {
    throw new RequestError('VERSION_CONFLICT', { currentVersionId: error.currentVersionId });
  }
  if (error instanceof RequestKeyConflictError) {
    throw new RequestError('REQUEST_KEY_CONFLICT');
  }
  if (error instanceof WorkflowUnavailableError) {
    throw new RequestError('RESOURCE_UNAVAILABLE');
  }
  throw error;
}

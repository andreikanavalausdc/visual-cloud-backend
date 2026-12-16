import type { AttemptJobSource } from '../contracts/attempt-dispatch.types';
import type { CsvDelimiter, Operation } from '../contracts/operation.types';

interface AttemptDispatch {
  owner_id: string;
  job: {
    contract_version: 1;
    attempt_id: string;
    input_kind: 'CSV';
    operation_code: Operation['code'];
    operation_version: Operation['version'];
    parameters: Operation['parameters'];
    input: { upload_id: string };
    input_delimiter: CsvDelimiter;
  };
}

export function mapAttemptJobSourceToDispatch(attempt: AttemptJobSource): AttemptDispatch {
  return {
    owner_id: attempt.ownerId,
    job: {
      contract_version: 1,
      attempt_id: attempt.id,
      input_kind: 'CSV',
      operation_code: attempt.operation.code,
      operation_version: attempt.operation.version,
      parameters: attempt.operation.parameters,
      input: { upload_id: attempt.inputUploadId },
      input_delimiter: attempt.inputDelimiter,
    },
  };
}

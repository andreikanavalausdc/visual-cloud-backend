import type { AttemptJobSource } from '../contracts/attempt-dispatch.types';
import type { CsvDelimiter, Operation } from '../contracts/operation.types';

interface AttemptDispatch {
  cancellation?: true;
  owner_id: string;
  job: {
    contract_version: 1;
    attempt_id: string;
    operation_code: Operation['code'];
    operation_version: Operation['version'];
    parameters: Operation['parameters'];
    input: { upload_id: string };
  } & ({ input_kind: 'CSV'; input_delimiter: CsvDelimiter } | { input_kind: 'IMAGE' });
}
export function mapAttemptJobSourceToDispatch(attempt: AttemptJobSource): AttemptDispatch {
  const { operation, inputDelimiter } = attempt;
  if (operation.input_kind !== 'IMAGE' && !inputDelimiter) throw new Error('Missing CSV input delimiter');
  return {
    owner_id: attempt.ownerId,
    ...(attempt.cancellationEnabled && { cancellation: true }),
    job: {
      contract_version: 1,
      attempt_id: attempt.id,
      operation_code: operation.code,
      operation_version: operation.version,
      parameters: operation.parameters,
      input: { upload_id: attempt.inputUploadId },
      ...(inputDelimiter && operation.input_kind !== 'IMAGE'
        ? { input_kind: 'CSV', input_delimiter: inputDelimiter }
        : { input_kind: 'IMAGE' }),
    },
  };
}

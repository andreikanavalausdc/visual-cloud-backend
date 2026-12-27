import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';

import type { RunsEnvironment } from '../../../configs/schema.config';
import { RUNS_SETTINGS } from '../../../configs/schema.config';
import type { CompletedAttempt } from '../../../domain/run/contracts/attempt.types';
import { attemptErrorCode } from '../../../domain/run/contracts/attempt.types';
import type { DispatchableAttempt } from '../../../domain/run/contracts/attempt-dispatch.types';
import { mapAttemptJobSourceToDispatch } from '../../../domain/run/helpers/map-attempt-job-source-to-dispatch.helper';
import { matchesImageOutput } from '../../../domain/selection/helpers/image-workload.helper';
import { StepFunctionsService } from './step-functions.service';
import { UploadsClient } from './uploads.client';

const resultEnvelope = { attempt_id: z.uuid(), contract_version: z.literal(1) };
const attemptResult = z.discriminatedUnion('outcome', [
  z.strictObject({ ...resultEnvelope, outcome: z.literal('CANCELLED') }),
  z.object({ ...resultEnvelope, outcome: z.literal('SUCCEEDED'), output: z.object({ upload_id: z.uuid() }) }),
  z.object({ ...resultEnvelope, outcome: z.literal('FAILED'), error: z.object({ code: attemptErrorCode }) }),
]);

const safeErrors: Record<z.infer<typeof attemptErrorCode>, string> = {
  INPUT_IMAGE_INVALID: 'Invalid or unsupported image',
  INPUT_CSV_INVALID: 'Input CSV is invalid',
  INPUT_COLUMN_MISSING: 'Required column is missing',
  INPUT_NUMBER_INVALID: 'Filter column must contain a finite decimal number',
  INPUT_COLUMN_CONFLICT: 'Target column already exists',
  INPUT_UNAVAILABLE: 'Attempt input is unavailable',
  OUTPUT_INVALID: 'Output file could not be accepted',
};

const localTimeout: CompletedAttempt = {
  outcome: 'FAILED',
  code: 'EXECUTOR_ENVIRONMENT_FAILED',
  message: 'Local executor delivery timed out before an output could be verified',
};

const awsEnvironmentFailure: CompletedAttempt = {
  outcome: 'FAILED',
  code: 'EXECUTOR_ENVIRONMENT_FAILED',
  message: 'The selected AWS environment could not complete the attempt',
};

function classifyDispatchRejection(status: number): CompletedAttempt {
  if (status === 413) {
    return { outcome: 'FAILED', code: 'EXECUTOR_JOB_TOO_LARGE', message: 'Job exceeds the local executor size limit' };
  }
  if (status === 401 || status === 403 || status === 404 || status === 405) {
    return {
      outcome: 'FAILED',
      code: 'EXECUTOR_CONFIGURATION_ERROR',
      message: 'Local executor endpoint or credentials are invalid',
    };
  }
  return { outcome: 'FAILED', code: 'EXECUTOR_JOB_REJECTED', message: 'Local executor rejected the job' };
}

@Injectable()
export class AttemptDeliveryClient {
  constructor(
    @Inject(RUNS_SETTINGS) private readonly settings: RunsEnvironment,
    private readonly stepFunctions: StepFunctionsService,
    private readonly uploads: UploadsClient,
  ) {}

  async executeAttempt(attempt: DispatchableAttempt): Promise<CompletedAttempt | null> {
    const result = await this.deliver(attempt);
    if (result?.outcome === 'SUCCEEDED') {
      const { operation, imageInput } = attempt;
      const { output } = result;
      if (
        operation.input_kind === 'IMAGE'
          ? imageInput?.media_kind !== 'IMAGE' ||
            imageInput.id !== attempt.inputUploadId ||
            output.media_kind !== 'IMAGE' ||
            !matchesImageOutput(imageInput, operation, output)
          : output.media_kind !== 'CSV'
      ) {
        return { outcome: 'FAILED', code: 'OUTPUT_INVALID', message: safeErrors.OUTPUT_INVALID };
      }
    }
    return result;
  }

  private async deliver(attempt: DispatchableAttempt): Promise<CompletedAttempt | null> {
    if (attempt.stateMachineArn) {
      return this.executeAwsAttempt(attempt, attempt.stateMachineArn);
    }
    if (attempt.wasClaimed) {
      // Recover a lost response even on the last delivery. Never redispatch after the deadline.
      const registered = await this.uploads.readAttemptOutput(attempt).catch((error: unknown) => {
        if (Date.now() < attempt.deliveryDeadline.getTime()) throw error;
        return null;
      });
      if (registered) {
        return { outcome: 'SUCCEEDED', output: registered };
      }
    }
    const remaining = attempt.deliveryDeadline.getTime() - Date.now();
    if (remaining <= 0) return localTimeout;
    // A lost local reply cannot prove that the previous executor stopped.
    // Keep checking for a committed upload, without dispatching more work.
    if (attempt.cancelRequested) return null;
    return this.executeLocalAttempt(attempt, Math.min(12_000, remaining));
  }

  private async executeAwsAttempt(
    attempt: DispatchableAttempt,
    stateMachineArn: string,
  ): Promise<CompletedAttempt | null> {
    const deadline = attempt.deliveryDeadline.getTime();
    const beforeDeadline = (): boolean => Date.now() < deadline;
    // A failed recovery probe must not block Step Functions polling or deadline handling.
    const registered = attempt.wasClaimed ? await this.uploads.readAttemptOutput(attempt).catch(() => null) : null;
    if (registered) {
      return { outcome: 'SUCCEEDED', output: registered };
    }
    if (!attempt.runtimeEnvironment || !beforeDeadline()) {
      return awsEnvironmentFailure;
    }
    const execution = await this.stepFunctions
      .getOrStartExecution({
        attemptId: attempt.id,
        stateMachineArn,
        environment: attempt.runtimeEnvironment,
        observeOnly: attempt.cancelRequested,
        deadline,
      })
      .catch((error: unknown) => {
        if (beforeDeadline()) {
          throw error;
        }
        return null;
      });
    if (!execution) {
      return awsEnvironmentFailure;
    }
    if (execution.status === 'PENDING') {
      return beforeDeadline() ? null : awsEnvironmentFailure;
    }
    const output = await this.uploads.readAttemptOutput(attempt).catch((error: unknown) => {
      if (beforeDeadline()) {
        throw error;
      }
      return null;
    });
    if (output) {
      return { outcome: 'SUCCEEDED', output };
    }
    if (execution.status === 'FAILED') {
      return awsEnvironmentFailure;
    }
    try {
      const payload: unknown = JSON.parse(execution.output);
      const result = attemptResult.safeParse(payload);
      if (
        result.success &&
        result.data.attempt_id === attempt.id &&
        result.data.outcome === 'CANCELLED' &&
        attempt.cancellationEnabled
      ) {
        return { outcome: 'CANCELLED' };
      }
      if (result.success && result.data.attempt_id === attempt.id && result.data.outcome === 'FAILED') {
        const code = result.data.error.code;
        return { outcome: 'FAILED', code, message: safeErrors[code] };
      }
    } catch {
      // Step Functions returned an unreadable result.
    }
    return awsEnvironmentFailure;
  }

  private async executeLocalAttempt(attempt: DispatchableAttempt, timeoutMs: number): Promise<CompletedAttempt> {
    const response = await fetch(this.settings.LOCAL_EXECUTOR_ORIGIN + '/internal/v1/attempts', {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: 'Bearer ' + this.settings.LOCAL_EXECUTOR_TOKEN,
        'Content-Type': 'application/json',
      },
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify(mapAttemptJobSourceToDispatch(attempt)),
    });
    if (!response.ok) {
      await response.body?.cancel();
      const { status } = response;
      if (status >= 400 && status < 500 && status !== 408 && status !== 425 && status !== 429) {
        return classifyDispatchRejection(status);
      }
      throw new Error('Temporary local executor response ' + status);
    }

    const payload: unknown = await response.json();
    const result = attemptResult.parse(payload);
    if (result.attempt_id !== attempt.id) {
      throw new Error('Unexpected local attempt result');
    }
    if (result.outcome === 'CANCELLED') {
      if (!attempt.cancellationEnabled) throw new Error('Unexpected local cancellation');
      // A first dispatch has no earlier executor that could have published an output.
      if (!attempt.wasClaimed) return { outcome: 'CANCELLED' };
      const committed = await this.uploads.readAttemptOutput(attempt);
      return committed ? { outcome: 'SUCCEEDED', output: committed } : { outcome: 'CANCELLED' };
    }
    if (result.outcome === 'FAILED') {
      return { outcome: 'FAILED', code: result.error.code, message: safeErrors[result.error.code] };
    }

    const output = await this.uploads.readAttemptOutput(attempt);
    if (!output || output.id !== result.output.upload_id) {
      throw new Error('Attempt output registration could not be verified');
    }
    return { outcome: 'SUCCEEDED', output };
  }
}

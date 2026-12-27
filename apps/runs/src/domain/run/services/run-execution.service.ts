import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';

import type { RuntimeEnvironment } from '../../selection/contracts/selection.types';
import { SelectionService } from '../../selection/services/selection.service';
import type { CompletedAttempt } from '../contracts/attempt.types';
import type { DispatchableAttempt } from '../contracts/attempt-dispatch.types';
import type { CreateRunInput, CreateRunSnapshot } from '../contracts/inputs/create-run.input';
import type { CsvDelimiter, Operation } from '../contracts/operation.types';
import type { AcceptedRun } from '../contracts/run-snapshot.schema';
import type { RunPriority } from '../contracts/run-status.types';
import type { UploadSnapshot } from '../contracts/source-snapshots';
import { RunsRepository } from '../repositories/runs.repository';

@Injectable()
export class RunExecutionService {
  constructor(
    private readonly repository: RunsRepository,
    private readonly selection: SelectionService,
  ) {}

  start(
    input: CreateRunInput,
    snapshot: CreateRunSnapshot,
    stateMachineArn?: string,
    cancellationEnabled = false,
  ): Promise<{ run: AcceptedRun; created: boolean }> {
    return this.repository.transaction(async (manager) => {
      const existing = await this.repository.findByRequestForUpdate(manager, input);
      if (existing) {
        return { run: existing, created: false };
      }

      const profile = await this.selection.resolveLaunchProfile(manager, input);
      const { run, first } = await this.repository.insertRun(
        manager,
        input,
        snapshot,
        profile.id,
        stateMachineArn,
        cancellationEnabled,
      );
      const failed = await this.prepareBlock(manager, {
        runId: run.id,
        executionId: first.id,
        position: 0,
        operation: first.operation,
        priority: input.priority,
        profileId: profile.id,
        upload: snapshot.input,
        delimiter: snapshot.input.media_kind === 'CSV' ? ',' : null,
      });
      if (failed) {
        await this.repository.refreshMeasurementsAndRecordSnapshot(manager, run.id);
      } else {
        await this.repository.recordSnapshot(manager, run.id);
      }
      return { run: failed ? { ...run, status: 'FAILED' } : run, created: true };
    });
  }

  completeAttempt(
    attempt: DispatchableAttempt,
    result: CompletedAttempt,
    outputDelimiter: CsvDelimiter | null,
  ): Promise<void> {
    return this.repository.transaction(async (manager) => {
      if (!(await this.repository.finishClaimedAttempt(manager, attempt, result))) {
        return;
      }

      if (result.outcome === 'CANCELLED') {
        await this.repository.markCancelled(manager, attempt.runId);
      } else if (result.outcome === 'FAILED') {
        await this.repository.failRun(manager, attempt, result);
      } else {
        await this.advanceRun(manager, attempt, result.output, outputDelimiter);
      }
      await this.repository.refreshMeasurementsAndRecordSnapshot(manager, attempt.runId);
    });
  }

  private async advanceRun(
    manager: EntityManager,
    attempt: DispatchableAttempt,
    output: UploadSnapshot,
    delimiter: CsvDelimiter | null,
  ): Promise<void> {
    const next = await this.repository.findNextExecution(manager, attempt);
    if (!next) {
      await this.repository.markSucceeded(manager, attempt.runId);
      return;
    }
    if (next.cancellationRequested) {
      await this.repository.markCancelled(manager, attempt.runId);
      return;
    }

    const failed = await this.prepareBlock(manager, {
      runId: attempt.runId,
      executionId: next.id,
      position: attempt.position + 1,
      operation: next.operation,
      priority: next.priority,
      profileId: next.profileId,
      upload: output,
      delimiter,
    });
    if (!failed) {
      await this.repository.incrementRevision(manager, attempt.runId);
    }
  }

  private async prepareBlock(
    manager: EntityManager,
    params: {
      runId: string;
      executionId: string;
      position: number;
      upload: UploadSnapshot;
      delimiter: CsvDelimiter | null;
      operation: Operation;
      priority: RunPriority;
      profileId: string | null;
    },
  ): Promise<boolean> {
    let decisionId: string | null = null;
    let runtimeEnvironment: RuntimeEnvironment | null = null;
    if (params.profileId) {
      const decision = await this.selection.selectRuntime(manager, {
        executionId: params.executionId,
        attempt: 1,
        input: params.upload,
        operation: params.operation,
        priority: params.priority,
        profileId: params.profileId,
      });
      if (decision.failureCode) {
        await this.repository.failBlock(manager, params, { code: decision.failureCode, message: decision.explanation });
        return true;
      }
      decisionId = decision.id;
      const candidate = decision.candidates.find((item) => item.id === decision.selectedCandidateId);
      if (!candidate?.eligible) {
        throw new Error('Stored selection has no eligible runtime');
      }
      runtimeEnvironment = candidate.runtimeConfiguration.environment;
    }

    await this.repository.enqueueAttempt(manager, {
      executionId: params.executionId,
      inputUploadId: params.upload.id,
      inputKind: params.upload.media_kind,
      delimiter: params.delimiter,
      decisionId,
      runtimeEnvironment,
    });
    return false;
  }
}

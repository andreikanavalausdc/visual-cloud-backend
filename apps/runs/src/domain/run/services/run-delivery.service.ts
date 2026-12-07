import type { OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { Injectable } from '@nestjs/common';

import { RunClients } from '../../../modules/run-clients/services/run-clients.service';
import { csvDelimiter } from '../contracts/run.types';
import { RunsRepository } from '../repositories/runs.repository';

@Injectable()
export class RunDeliveryService implements OnApplicationBootstrap, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private active?: Promise<void>;
  private stopping = false;

  constructor(
    private readonly repository: RunsRepository,
    private readonly clients: RunClients,
  ) {}

  onApplicationBootstrap(): void {
    this.schedule(0);
  }

  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    clearTimeout(this.timer);
    await this.active;
  }

  private schedule(delay: number): void {
    if (!this.stopping) {
      this.timer = setTimeout(() => {
        this.active = this.tick();
      }, delay).unref();
    }
  }

  private async tick(): Promise<void> {
    let delay = 250;
    try {
      const attempt = await this.repository.claimAttempt();
      if (attempt) {
        delay = 0;
        try {
          const result = await this.clients.executeAttempt(attempt);
          if (!result) {
            await this.repository.deferAttempt(attempt);
            return;
          }
          const delimiter =
            result.outcome === 'SUCCEEDED' && attempt.operation.code === 'export'
              ? csvDelimiter.parse(attempt.operation.parameters.delimiter)
              : attempt.inputDelimiter;
          await this.repository.completeAttempt(attempt, result, delimiter);
        } catch {
          await this.repository.retryAttempt(attempt);
        }
      }
    } catch {
      console.error('Runs: delivery state temporarily unavailable');
      delay = 2000;
    } finally {
      this.schedule(delay);
    }
  }
}

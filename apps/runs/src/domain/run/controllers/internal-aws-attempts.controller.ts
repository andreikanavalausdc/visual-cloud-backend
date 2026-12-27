import { timingSafeEqual } from 'node:crypto';

import { Body, Header, HttpCode, Inject, Param, Post, Req, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Request, Response } from 'express';

import { RequestError } from '../../../../../../libs/bootstrap/src/http';
import { InternalController } from '../../../../../../libs/shared/src/decorators/internal-controller.decorator';
import type { RunsEnvironment } from '../../../configs/schema.config';
import { RUNS_SETTINGS } from '../../../configs/schema.config';
import {
  cancellationProbeDTO,
  claimAwsAttemptDTO,
  recordExecutorMeasurementDTO,
} from '../contracts/dto/internal-aws-attempt.dto';
import { resourceId } from '../contracts/run-identity.schema';
import { mapAttemptJobSourceToDispatch } from '../helpers/map-attempt-job-source-to-dispatch.helper';
import { RunsService } from '../services/runs.service';

@ApiExcludeController()
@InternalController('attempts', 1)
export class InternalAwsAttemptsController {
  constructor(
    private readonly runs: RunsService,
    @Inject(RUNS_SETTINGS) private readonly settings: RunsEnvironment,
  ) {}

  @Post(':id/claim')
  @Header('Cache-Control', 'no-store')
  async claim(
    @Param('id') rawId: string,
    @Body() body: unknown,
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    this.authenticate(request);
    const id = resourceId.safeParse(rawId);
    const dto = claimAwsAttemptDTO.safeParse(body);
    if (!id.success || !dto.success) {
      throw new RequestError('INVALID_REQUEST');
    }
    const attempt = await this.runs.claimAwsAttempt({ id: id.data, environment: dto.data.environment });
    if (attempt === 'CANCELLED') {
      response.setHeader('X-Attempt-Cancelled', 'true');
      response.status(204).end();
    } else if (attempt) {
      response.status(200).json(mapAttemptJobSourceToDispatch(attempt));
    } else {
      response.status(204).end();
    }
  }

  @Post(':id/cancellation')
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  async cancellation(
    @Param('id') rawId: string,
    @Body() body: unknown,
    @Req() request: Request,
  ): Promise<{ cancel_requested: boolean }> {
    const dto = cancellationProbeDTO.safeParse(body);
    if (!dto.success) throw new RequestError('INVALID_REQUEST');
    this.authenticate(request, dto.data.environment === 'LOCAL');
    const id = resourceId.safeParse(rawId);
    if (!id.success) throw new RequestError('INVALID_REQUEST');
    const requested = await this.runs.cancellationRequested(id.data, dto.data.environment);
    if (requested === null) throw new RequestError('RESOURCE_UNAVAILABLE');
    return { cancel_requested: requested };
  }

  @Post(':id/measurements')
  @Header('Cache-Control', 'no-store')
  @HttpCode(204)
  async record(@Param('id') rawId: string, @Body() body: unknown, @Req() request: Request): Promise<void> {
    this.authenticate(request);
    const id = resourceId.safeParse(rawId);
    const dto = recordExecutorMeasurementDTO.safeParse(body);
    if (!id.success || !dto.success) {
      throw new RequestError('INVALID_REQUEST');
    }
    const recorded = await this.runs.recordExecutorObservation(
      { attemptId: id.data, environment: dto.data.environment },
      { processingMs: dto.data.processing_ms, actualCpuMicroseconds: dto.data.actual_cpu_microseconds },
    );
    if (!recorded) {
      throw new RequestError('RESOURCE_UNAVAILABLE');
    }
  }

  private authenticate(request: Request, local = false): void {
    const token = local ? this.settings.LOCAL_EXECUTOR_TOKEN : this.settings.AWS_EXECUTOR_TOKEN;
    if (!token) {
      throw new RequestError('RESOURCE_UNAVAILABLE');
    }
    const expected = Buffer.from('Bearer ' + token);
    const header = Buffer.from(request.get('authorization') ?? '');
    if (header.length !== expected.length || !timingSafeEqual(header, expected)) {
      throw new RequestError('AUTH_REQUIRED');
    }
  }
}

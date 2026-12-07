import { timingSafeEqual } from 'node:crypto';

import { Body, Controller, Header, Inject, Param, Post, Req, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Request, Response } from 'express';

import { RequestError } from '../../../../../../libs/bootstrap/src/http';
import type { RunsEnvironment } from '../../../configs/schema.config';
import { RUNS_SETTINGS } from '../../../configs/schema.config';
import { claimAwsAttempt } from '../contracts/attempt-dispatch.types';
import { resourceId } from '../contracts/run.types';
import { mapAttemptJobSourceToDispatch } from '../helpers/map-attempt-job-source-to-dispatch.helper';
import { RunsService } from '../services/runs.service';

@ApiExcludeController()
@Controller('internal/v1/attempts')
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
    const token = this.settings.AWS_EXECUTOR_TOKEN;
    if (!token) {
      throw new RequestError('RESOURCE_UNAVAILABLE');
    }
    const expected = Buffer.from('Bearer ' + token);
    const header = Buffer.from(request.get('authorization') ?? '');
    if (header.length !== expected.length || !timingSafeEqual(header, expected)) {
      throw new RequestError('AUTH_REQUIRED');
    }
    const id = resourceId.safeParse(rawId);
    const dto = claimAwsAttempt.safeParse(body);
    if (!id.success || !dto.success) {
      throw new RequestError('INVALID_REQUEST');
    }
    const attempt = await this.runs.claimAwsAttempt({ id: id.data, environment: dto.data.environment });
    if (attempt) {
      response.status(200).json(mapAttemptJobSourceToDispatch(attempt));
    } else {
      response.status(204).end();
    }
  }
}

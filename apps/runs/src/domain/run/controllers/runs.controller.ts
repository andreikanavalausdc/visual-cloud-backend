import { Body, Controller, Get, Header, Inject, Param, Post, Req, Res } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import { parse } from 'cookie';
import type { Request, Response } from 'express';
import type { z } from 'zod';

import { allowsBrowserWriteOrigin, RequestError } from '../../../../../../libs/bootstrap/src/http';
import { ApiHttpError } from '../../../../../../libs/bootstrap/src/swagger';
import { sessionCookieName } from '../../../../../../libs/shared/src/contracts/session-cookie';
import { AuthClient } from '../../../../../../libs/shared/src/modules/auth-client/services/auth-client.service';
import type { RunsEnvironment } from '../../../configs/schema.config';
import { RUNS_SETTINGS } from '../../../configs/schema.config';
import { createRunDTO } from '../contracts/run.dto';
import type { AcceptedRunRTO, RunSnapshotRTO } from '../contracts/run.rto';
import { mapAcceptedRunToRTO, mapRunSnapshotToRTO } from '../contracts/run.rto';
import type { SessionCredentials } from '../contracts/run.types';
import { resourceId, runPriority } from '../contracts/run.types';
import { RunRequestKeyConflictError, RunUnavailableError } from '../exceptions/run.error';
import { RunsService } from '../services/runs.service';

function parseDTO<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new RequestError('INVALID_REQUEST', {
      fieldErrors: parsed.error.issues.map((issue) => ({
        path: issue.path.map(String).join('.'),
        code: 'INVALID_FIELD',
        message: issue.message,
      })),
    });
  }
  return parsed.data;
}

function toHttpError(error: unknown): never {
  if (error instanceof RunUnavailableError) {
    throw new RequestError('RESOURCE_UNAVAILABLE');
  }
  if (error instanceof RunRequestKeyConflictError) {
    throw new RequestError('REQUEST_KEY_CONFLICT');
  }
  throw error;
}

@ApiTags('Runs')
@ApiCookieAuth('session')
@Controller('api/v1')
export class RunsController {
  constructor(
    private readonly runs: RunsService,
    private readonly auth: AuthClient,
    @Inject(RUNS_SETTINGS) private readonly settings: RunsEnvironment,
  ) {}

  @Post('runs')
  @Header('Cache-Control', 'no-store')
  @ApiCreatedResponse({ description: 'Run accepted' })
  @ApiOkResponse({ description: 'Existing run for the same request' })
  @ApiBadRequestResponse({ description: 'Invalid run request' })
  @ApiHttpError('AUTH_REQUIRED')
  @ApiHttpError('ORIGIN_FORBIDDEN')
  @ApiHttpError('RESOURCE_UNAVAILABLE')
  @ApiHttpError('REQUEST_KEY_CONFLICT')
  @ApiHttpError('REQUEST_TOO_LARGE')
  @ApiHttpError('INTERNAL_ERROR')
  @ApiHttpError('SERVICE_UNAVAILABLE')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['workflow_version_id', 'input_upload_id', 'priority', 'request_key'],
      properties: {
        workflow_version_id: { type: 'string', format: 'uuid' },
        input_upload_id: { type: 'string', format: 'uuid' },
        priority: { type: 'string', enum: runPriority.options },
        request_key: { type: 'string', format: 'uuid' },
        forecast_id: { type: 'string', enum: ['local'] },
      },
    },
  })
  async create(
    @Req() request: Request,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AcceptedRunRTO> {
    const { ownerId, session } = await this.authenticate(request);
    if (!allowsBrowserWriteOrigin(request, this.settings.APP_ORIGIN)) {
      throw new RequestError('ORIGIN_FORBIDDEN');
    }
    const dto = parseDTO(createRunDTO, body);
    const result = await this.runs
      .create(
        {
          ownerId,
          workflowVersionId: dto.workflow_version_id,
          inputUploadId: dto.input_upload_id,
          priority: dto.priority,
          requestKey: dto.request_key,
        },
        session,
      )
      .catch(toHttpError);
    response.status(result.created ? 201 : 200);
    return mapAcceptedRunToRTO(result.run);
  }

  @Get('workflow-versions/:id/runs/by-request/:requestKey')
  @Header('Cache-Control', 'no-store')
  async getByRequest(
    @Req() request: Request,
    @Param('id') id: string,
    @Param('requestKey') requestKey: string,
  ): Promise<AcceptedRunRTO> {
    const { ownerId } = await this.authenticate(request);
    const run = await this.runs
      .getByRequest({
        ownerId,
        workflowVersionId: parseDTO(resourceId, id),
        requestKey: parseDTO(resourceId, requestKey),
      })
      .catch(toHttpError);
    return mapAcceptedRunToRTO(run);
  }

  @Get('runs/:id')
  @Header('Cache-Control', 'no-store')
  async getSnapshot(@Req() request: Request, @Param('id') id: string): Promise<RunSnapshotRTO> {
    const { ownerId } = await this.authenticate(request);
    const snapshot = await this.runs.getSnapshot({ ownerId, id: parseDTO(resourceId, id) }).catch(toHttpError);
    return mapRunSnapshotToRTO(snapshot);
  }

  private async authenticate(request: Request): Promise<{ ownerId: string; session: SessionCredentials }> {
    const cookieName = sessionCookieName(this.settings.APP_ORIGIN);
    const token = parse(request.headers.cookie ?? '')[cookieName];
    if (token === undefined) {
      throw new RequestError('AUTH_REQUIRED');
    }
    const ownerId = await this.auth.getOwnerId(cookieName, token);
    return { ownerId, session: { cookieName, token } };
  }
}

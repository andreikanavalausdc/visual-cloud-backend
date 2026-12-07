import { setTimeout as wait } from 'node:timers/promises';

import type { OnModuleDestroy } from '@nestjs/common';
import { Body, Controller, Get, Header, Inject, Param, Post, Query, Req, Res } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { parse } from 'cookie';
import type { Request, Response } from 'express';
import { z } from 'zod';

import { allowsBrowserWriteOrigin, RequestError } from '../../../../../../libs/bootstrap/src/http';
import { ApiHttpError } from '../../../../../../libs/bootstrap/src/swagger';
import { sessionCookieName } from '../../../../../../libs/shared/src/contracts/session-cookie';
import { AuthClient } from '../../../../../../libs/shared/src/modules/auth-client/services/auth-client.service';
import type { RunsEnvironment } from '../../../configs/schema.config';
import { RUNS_SETTINGS } from '../../../configs/schema.config';
import { SelectionError } from '../../selection/exceptions/selection.error';
import type { ForecastSetRTO } from '../contracts/forecast.rto';
import { mapForecastSetToRTO } from '../contracts/forecast.rto';
import { createRunDTO, forecastDTO } from '../contracts/run.dto';
import type { AcceptedRunRTO, RunSnapshotRTO } from '../contracts/run.rto';
import { mapAcceptedRunToRTO, mapRunSnapshotToRTO } from '../contracts/run.rto';
import type { RunParams, RunSnapshot, SessionCredentials } from '../contracts/run.types';
import { resourceId, runEventsBatchSize, runPriority } from '../contracts/run.types';
import type { RunNodeRTO } from '../contracts/run-node.rto';
import { mapRunNodeToRTO } from '../contracts/run-node.rto';
import { forecastSetOpenApiSchema, runNodeOpenApiSchema } from '../contracts/selection.openapi';
import { RunRequestKeyConflictError, RunUnavailableError } from '../exceptions/run.error';
import { RunsService } from '../services/runs.service';
import { writeRunEvent } from './run-events-stream';

const eventRevisionDTO = z
  .string()
  .regex(/^(0|[1-9][0-9]{0,9})$/)
  .transform(Number)
  .pipe(z.int32().nonnegative());
const eventPollMilliseconds = 250;
const heartbeatMilliseconds = 5000;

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
  if (error instanceof SelectionError) {
    throw new RequestError(error.code);
  }
  throw error;
}

@ApiTags('Runs')
@ApiCookieAuth('session')
@Controller('api/v1')
export class RunsController implements OnModuleDestroy {
  private readonly shutdown = new AbortController();

  constructor(
    private readonly runs: RunsService,
    private readonly auth: AuthClient,
    @Inject(RUNS_SETTINGS) private readonly settings: RunsEnvironment,
  ) {}

  onModuleDestroy(): void {
    this.shutdown.abort();
  }

  @Post('workflow-versions/:id/forecasts')
  @Header('Cache-Control', 'no-store')
  @ApiCreatedResponse({ description: 'Forecasts for the three workflow priorities', schema: forecastSetOpenApiSchema })
  @ApiHttpError('AUTH_REQUIRED')
  @ApiHttpError('ORIGIN_FORBIDDEN')
  @ApiHttpError('RESOURCE_UNAVAILABLE')
  @ApiHttpError('FORECAST_UNAVAILABLE')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['input_upload_id'],
      properties: { input_upload_id: { type: 'string', format: 'uuid' } },
    },
  })
  async forecast(@Req() request: Request, @Param('id') id: string, @Body() body: unknown): Promise<ForecastSetRTO> {
    const { ownerId, session } = await this.authenticate(request);
    if (!allowsBrowserWriteOrigin(request, this.settings.APP_ORIGIN)) {
      throw new RequestError('ORIGIN_FORBIDDEN');
    }
    const dto = parseDTO(forecastDTO, body);
    const forecast = await this.runs
      .forecast({ ownerId, workflowVersionId: parseDTO(resourceId, id), inputUploadId: dto.input_upload_id }, session)
      .catch(toHttpError);
    return mapForecastSetToRTO(forecast);
  }

  @Post('runs')
  @Header('Cache-Control', 'no-store')
  @ApiCreatedResponse({ description: 'Run accepted' })
  @ApiOkResponse({ description: 'Existing run for the same request' })
  @ApiBadRequestResponse({ description: 'Invalid run request' })
  @ApiHttpError('AUTH_REQUIRED')
  @ApiHttpError('ORIGIN_FORBIDDEN')
  @ApiHttpError('RESOURCE_UNAVAILABLE')
  @ApiHttpError('REQUEST_KEY_CONFLICT', 'FORECAST_STALE')
  @ApiHttpError('FORECAST_UNAVAILABLE', 'NO_ELIGIBLE_RUNTIME')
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
        forecast_id: {
          oneOf: [
            { type: 'string', format: 'uuid' },
            { type: 'string', enum: ['local'] },
          ],
        },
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
          forecastId: dto.forecast_id === 'local' ? undefined : dto.forecast_id,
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

  @Get('runs/:id/events')
  @ApiOkResponse({
    description: 'Run snapshots and resynchronization over Server-Sent Events',
    content: { 'text/event-stream': { schema: { type: 'string' } } },
  })
  @ApiHeader({ name: 'Last-Event-ID', required: false, description: 'Resume revision supplied by EventSource' })
  @ApiQuery({ name: 'after_revision', required: false, type: Number, description: 'Initial snapshot revision' })
  @ApiHttpError('INVALID_REQUEST')
  @ApiHttpError('AUTH_REQUIRED')
  @ApiHttpError('RESOURCE_UNAVAILABLE')
  async events(
    @Req() request: Request,
    @Res() response: Response,
    @Param('id') id: string,
    @Query('after_revision') afterRevision: unknown,
  ): Promise<void> {
    const { ownerId, session } = await this.authenticate(request);
    const params = { ownerId, id: parseDTO(resourceId, id) };
    const rawRevision = request.get('Last-Event-ID') || afterRevision;
    const revision = rawRevision === undefined ? undefined : parseDTO(eventRevisionDTO, rawRevision);
    const snapshot = await this.runs.getSnapshot(params).catch(toHttpError);
    if (response.destroyed) {
      return;
    }

    response.status(200).set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
    });
    if (request.method === 'HEAD') {
      response.end();
      return;
    }
    const connection = new AbortController();
    response.once('close', () => connection.abort());
    const signal = AbortSignal.any([connection.signal, this.shutdown.signal]);
    response.flushHeaders();
    try {
      response.write('retry: 750\n\n');
      await this.streamEvents(response, signal, session, params, snapshot, revision);
    } catch (error) {
      // The response already contains SSE headers. Reconnect using the last delivered revision.
      if (!signal.aborted && !(error instanceof RequestError)) {
        response.destroy();
      }
    } finally {
      if (!response.destroyed) {
        response.end();
      }
    }
  }

  private async streamEvents(
    response: Response,
    signal: AbortSignal,
    session: SessionCredentials,
    params: RunParams,
    initial: RunSnapshot,
    cursor: number | undefined,
  ): Promise<void> {
    const initialRevision = initial.run.revision;
    let revision = cursor ?? initialRevision;
    if (cursor === undefined || cursor > initialRevision) {
      await writeRunEvent(response, signal, {
        name: cursor === undefined ? 'run_snapshot' : 'resync',
        snapshot: mapRunSnapshotToRTO(initial),
      });
      revision = initialRevision;
    }

    let nextHeartbeat = Date.now() + heartbeatMilliseconds;
    while (!signal.aborted) {
      const events = await this.runs.listSnapshotEvents({ ...params, afterRevision: revision });
      const needsResync =
        (events.length === 0 && revision < initialRevision) ||
        events.some((event, index) => event.run.revision !== revision + index + 1);
      if (needsResync || events.length > 0 || Date.now() >= nextHeartbeat) {
        // Check the session again before disclosing results on a long-lived connection.
        if ((await this.auth.getOwnerId(session.cookieName, session.token)) !== params.ownerId) {
          return;
        }
        if (needsResync) {
          const current = await this.runs.getSnapshot(params);
          await writeRunEvent(response, signal, { name: 'resync', snapshot: mapRunSnapshotToRTO(current) });
          revision = current.run.revision;
        } else if (events.length > 0) {
          for (const event of events) {
            await writeRunEvent(response, signal, { name: 'run_snapshot', snapshot: mapRunSnapshotToRTO(event) });
            revision = event.run.revision;
          }
        } else {
          await writeRunEvent(response, signal);
        }
        nextHeartbeat = Date.now() + heartbeatMilliseconds;
      }
      if (events.length < runEventsBatchSize) {
        await wait(eventPollMilliseconds, undefined, { signal });
      }
    }
  }

  @Get('runs/:runId/nodes/:nodeId')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ description: 'Block details and recorded runtime selections', schema: runNodeOpenApiSchema })
  @ApiHttpError('AUTH_REQUIRED')
  @ApiHttpError('RESOURCE_UNAVAILABLE')
  async getNode(
    @Req() request: Request,
    @Param('runId') runId: string,
    @Param('nodeId') nodeId: string,
  ): Promise<RunNodeRTO> {
    const { ownerId } = await this.authenticate(request);
    const node = await this.runs
      .getNode({ ownerId, runId: parseDTO(resourceId, runId), nodeId: parseDTO(resourceId, nodeId) })
      .catch(toHttpError);
    return mapRunNodeToRTO(node);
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

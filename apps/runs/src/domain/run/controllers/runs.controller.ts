import { Body, Get, Header, Inject, Param, Post, Query, Req, Res } from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { parse } from 'cookie';
import type { Request, Response } from 'express';

import { allowsBrowserWriteOrigin, RequestError } from '../../../../../../libs/bootstrap/src/http';
import { sessionCookieName } from '../../../../../../libs/shared/src/contracts/session-cookie';
import { WebController } from '../../../../../../libs/shared/src/decorators/web-controller.decorator';
import { AuthClient } from '../../../../../../libs/shared/src/modules/auth-client/services/auth-client.service';
import type { RunsEnvironment } from '../../../configs/schema.config';
import { RUNS_SETTINGS } from '../../../configs/schema.config';
import { cancelRunDTO, createRunDTO, eventRevisionDTO, forecastDTO, runHistoryDTO } from '../contracts/dto/run.dto';
import type { SessionCredentials } from '../contracts/params/run.params';
import type { ForecastSetRTO } from '../contracts/rto/forecast.rto';
import type { AcceptedRunRTO, CancellationRequestedRTO, RunSnapshotRTO } from '../contracts/rto/run.rto';
import type { RunHistoryRTO } from '../contracts/rto/run-history.rto';
import type { RunNodeRTO } from '../contracts/rto/run-node.rto';
import { resourceId } from '../contracts/run-identity.schema';
import { isActiveRunStatus } from '../contracts/run-status.types';
import {
  ApiCancelRun,
  ApiCreateRun,
  ApiGetRun,
  ApiRunEvents,
  ApiRunForecast,
  ApiRunHistory,
  ApiRunNode,
} from '../decorators/run-swagger.decorator';
import { mapForecastSetToRTO } from '../helpers/map-forecast-set-to-rto.helper';
import { mapRunHistoryToRTO } from '../helpers/map-run-history-to-rto.helper';
import { mapRunNodeToRTO } from '../helpers/map-run-node-to-rto.helper';
import { mapAcceptedRunToRTO, mapRunSnapshotToRTO } from '../helpers/map-run-snapshot-to-rto.helper';
import { parseRunDTO } from '../helpers/parse-run-dto.helper';
import { toRunHttpError } from '../helpers/to-run-http-error.helper';
import { RunsService } from '../services/runs.service';
import { RunEventsStream } from './run-events-stream';

@ApiTags('Runs')
@ApiCookieAuth('session')
@WebController('', 1)
export class RunsController {
  constructor(
    private readonly runs: RunsService,
    private readonly auth: AuthClient,
    private readonly eventsStream: RunEventsStream,
    @Inject(RUNS_SETTINGS) private readonly settings: RunsEnvironment,
  ) {}

  @Post('workflow-versions/:id/forecasts')
  @Header('Cache-Control', 'no-store')
  @ApiRunForecast()
  async forecast(@Req() request: Request, @Param('id') id: string, @Body() body: unknown): Promise<ForecastSetRTO> {
    const { ownerId, session } = await this.authenticate(request);
    if (!allowsBrowserWriteOrigin(request, this.settings.APP_ORIGIN)) {
      throw new RequestError('ORIGIN_FORBIDDEN');
    }
    const dto = parseRunDTO(forecastDTO, body);
    const forecast = await this.runs
      .forecast(
        { ownerId, workflowVersionId: parseRunDTO(resourceId, id), inputUploadId: dto.input_upload_id },
        session,
      )
      .catch(toRunHttpError);
    return mapForecastSetToRTO(forecast);
  }

  @Post('runs')
  @Header('Cache-Control', 'no-store')
  @ApiCreateRun()
  async create(
    @Req() request: Request,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AcceptedRunRTO> {
    const { ownerId, session } = await this.authenticate(request);
    if (!allowsBrowserWriteOrigin(request, this.settings.APP_ORIGIN)) {
      throw new RequestError('ORIGIN_FORBIDDEN');
    }
    const dto = parseRunDTO(createRunDTO, body);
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
      .catch(toRunHttpError);
    response.status(result.created ? 201 : 200);
    return mapAcceptedRunToRTO(result.run);
  }

  @Post('runs/:id/cancel')
  @Header('Cache-Control', 'no-store')
  @ApiCancelRun()
  async cancel(
    @Req() request: Request,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ): Promise<CancellationRequestedRTO | RunSnapshotRTO> {
    const { ownerId } = await this.authenticate(request);
    if (!allowsBrowserWriteOrigin(request, this.settings.APP_ORIGIN)) {
      throw new RequestError('ORIGIN_FORBIDDEN');
    }
    // Express skips non-JSON payloads. Accept an omitted body only if the request is actually empty.
    if (body === undefined && (request.get('transfer-encoding') || Number(request.get('content-length')) > 0)) {
      throw new RequestError('INVALID_REQUEST');
    }
    parseRunDTO(cancelRunDTO, body);
    const snapshot = await this.runs.cancel({ ownerId, id: parseRunDTO(resourceId, id) }).catch(toRunHttpError);
    const { status, cancelRequestedAt } = snapshot.run;
    if (!isActiveRunStatus(status)) {
      response.status(200);
      return mapRunSnapshotToRTO(snapshot);
    }
    if (cancelRequestedAt === null) throw new RequestError('INTERNAL_ERROR');
    response.status(202);
    return { run_id: snapshot.run.id, status, cancel_requested_at: cancelRequestedAt };
  }

  @Get('workflow-versions/:id/runs/by-request/:requestKey')
  @Header('Cache-Control', 'no-store')
  @ApiGetRun(true)
  async getByRequest(
    @Req() request: Request,
    @Param('id') id: string,
    @Param('requestKey') requestKey: string,
  ): Promise<AcceptedRunRTO> {
    const { ownerId } = await this.authenticate(request);
    const run = await this.runs
      .getByRequest({
        ownerId,
        workflowVersionId: parseRunDTO(resourceId, id),
        requestKey: parseRunDTO(resourceId, requestKey),
      })
      .catch(toRunHttpError);
    return mapAcceptedRunToRTO(run);
  }

  @Get('runs')
  @Header('Cache-Control', 'no-store')
  @ApiRunHistory()
  async history(@Req() request: Request, @Query() query: unknown): Promise<RunHistoryRTO> {
    const { ownerId, session } = await this.authenticate(request);
    const { workflow_id: workflowId, cursor } = parseRunDTO(runHistoryDTO, query);
    const page = await this.runs.history({ ownerId, workflowId, cursor }, session).catch(toRunHttpError);
    return mapRunHistoryToRTO(page);
  }

  @Get('runs/:id')
  @Header('Cache-Control', 'no-store')
  @ApiGetRun()
  async getSnapshot(@Req() request: Request, @Param('id') id: string): Promise<RunSnapshotRTO> {
    const { ownerId } = await this.authenticate(request);
    const snapshot = await this.runs.getSnapshot({ ownerId, id: parseRunDTO(resourceId, id) }).catch(toRunHttpError);
    return mapRunSnapshotToRTO(snapshot);
  }

  @Get('runs/:id/events')
  @ApiRunEvents()
  async events(
    @Req() request: Request,
    @Res() response: Response,
    @Param('id') id: string,
    @Query('after_revision') afterRevision: unknown,
  ): Promise<void> {
    const { ownerId, session } = await this.authenticate(request);
    const params = { ownerId, id: parseRunDTO(resourceId, id) };
    const rawRevision = request.get('Last-Event-ID') || afterRevision;
    const revision = rawRevision === undefined ? undefined : parseRunDTO(eventRevisionDTO, rawRevision);
    const snapshot = await this.runs.getSnapshot(params).catch(toRunHttpError);
    await this.eventsStream.send(response, {
      headOnly: request.method === 'HEAD',
      session,
      params,
      snapshot,
      revision,
    });
  }

  @Get('runs/:runId/nodes/:nodeId')
  @Header('Cache-Control', 'no-store')
  @ApiRunNode()
  async getNode(
    @Req() request: Request,
    @Param('runId') runId: string,
    @Param('nodeId') nodeId: string,
  ): Promise<RunNodeRTO> {
    const { ownerId } = await this.authenticate(request);
    const node = await this.runs
      .getNode({ ownerId, runId: parseRunDTO(resourceId, runId), nodeId: parseRunDTO(resourceId, nodeId) })
      .catch(toRunHttpError);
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

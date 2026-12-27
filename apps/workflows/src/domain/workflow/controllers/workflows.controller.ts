import { Body, Get, Header, HttpCode, Inject, Param, Post, Query, Req } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiCookieAuth,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { parse } from 'cookie';
import type { Request } from 'express';

import { RequestError } from '../../../../../../libs/bootstrap/src/http';
import { ApiHttpError } from '../../../../../../libs/bootstrap/src/swagger';
import { sessionCookieName } from '../../../../../../libs/shared/src/contracts/session-cookie';
import { WebController } from '../../../../../../libs/shared/src/decorators/web-controller.decorator';
import { AuthClient } from '../../../../../../libs/shared/src/modules/auth-client/services/auth-client.service';
import type { WorkflowsEnvironment } from '../../../configs/schema.config';
import { WORKFLOWS_SETTINGS } from '../../../configs/schema.config';
import {
  createWorkflowDTO,
  resourceId,
  saveWorkflowVersionDTO,
  setWorkflowPinDTO,
  workflowSort,
} from '../contracts/dto/workflow.dto';
import type { SaveWorkflowInput } from '../contracts/inputs/save-workflow.input';
import { operationsOpenApiSchema } from '../contracts/openapi/operations.openapi';
import {
  setWorkflowPinOpenApiSchema,
  workflowDetailOpenApiSchema,
  workflowListOpenApiSchema,
  workflowPinOpenApiSchema,
} from '../contracts/openapi/workflow-list.openapi';
import type { OwnerResourceParams } from '../contracts/params/workflow.params';
import type {
  OperationRTO,
  SavedVersionRTO,
  SaveWorkflowRTO,
  WorkflowCardRTO,
  WorkflowListItemRTO,
  WorkflowPinRTO,
} from '../contracts/rto/workflow.rto';
import { mapGraphDTOToGraphInput } from '../helpers/map-graph-dto-to-graph-input.helper';
import {
  mapOperationToRTO,
  mapSavedVersionToRTO,
  mapSaveWorkflowResultToRTO,
  mapWorkflowCardToRTO,
  mapWorkflowListItemToRTO,
} from '../helpers/map-workflow-responses.helper';
import { parseWorkflowDTO } from '../helpers/parse-workflow-dto.helper';
import { toWorkflowHttpError } from '../helpers/to-workflow-http-error.helper';
import { parseWorkflowListParams } from '../helpers/workflow-cursor.helper';
import { WorkflowsService } from '../services/workflows.service';

@ApiTags('Workflows')
@ApiCookieAuth('session')
@WebController('', 1)
export class WorkflowsController {
  constructor(
    private readonly workflows: WorkflowsService,
    private readonly auth: AuthClient,
    @Inject(WORKFLOWS_SETTINGS) private readonly settings: WorkflowsEnvironment,
  ) {}

  @Get('operations')
  @ApiQuery({ name: 'input_kind', required: false, enum: ['CSV', 'IMAGE'] })
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ schema: operationsOpenApiSchema, description: 'Versioned operations for the selected input type' })
  async listOperations(
    @Req() request: Request,
    @Query('input_kind') kind: unknown = 'CSV',
  ): Promise<{ items: OperationRTO[]; next_cursor: null }> {
    await this.ownerId(request);
    if (kind !== 'CSV' && kind !== 'IMAGE') throw new RequestError('INVALID_REQUEST');
    return { items: (await this.workflows.listOperations(kind)).map(mapOperationToRTO), next_cursor: null };
  }

  @Get('workflows')
  @ApiQuery({
    name: 'q',
    required: false,
    description: 'Case-insensitive title substring, trimmed, up to 120 characters',
  })
  @ApiQuery({ name: 'sort', required: false, enum: workflowSort.options, description: 'Defaults to created_desc' })
  @ApiQuery({
    name: 'pinned_only',
    required: false,
    type: Boolean,
    description: 'Only pinned active workflows of this owner. Defaults to false.',
  })
  @ApiQuery({ name: 'cursor', required: false, description: 'Use next_cursor with the same q, sort and pinned_only' })
  @ApiOkResponse({ schema: workflowListOpenApiSchema, description: 'Latest published summaries for the current owner' })
  @Header('Cache-Control', 'no-store')
  async listWorkflows(
    @Req() request: Request,
    @Query() query: unknown,
  ): Promise<{ items: WorkflowCardRTO[]; next_cursor: string | null }> {
    const ownerId = await this.ownerId(request);
    const page = await this.workflows.list(parseWorkflowListParams(ownerId, query));
    return { items: page.items.map(mapWorkflowCardToRTO), next_cursor: page.nextCursor };
  }

  @Post('workflows/:id/pin')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Set the pin state of an active workflow',
    description:
      'Requires the matching browser Origin. Repeating the same state is safe and does not create a version.',
  })
  @ApiParam({ name: 'id', format: 'uuid', type: String })
  @ApiBody({ schema: setWorkflowPinOpenApiSchema })
  @ApiOkResponse({ schema: workflowPinOpenApiSchema, description: 'Persisted pin state' })
  @ApiBadRequestResponse({ description: 'INVALID_REQUEST. Supply a workflow UUID and exactly one boolean is_pinned.' })
  @ApiHttpError('AUTH_REQUIRED')
  @ApiHttpError('ORIGIN_FORBIDDEN')
  @ApiHttpError('RESOURCE_UNAVAILABLE')
  @ApiHttpError('REQUEST_TOO_LARGE')
  @ApiHttpError('SERVICE_UNAVAILABLE')
  async setPin(@Req() request: Request, @Param('id') rawId: string, @Body() body: unknown): Promise<WorkflowPinRTO> {
    const ownerId = await this.ownerIdForWrite(request);
    const id = parseWorkflowDTO(resourceId, rawId);
    const dto = parseWorkflowDTO(setWorkflowPinDTO, body);
    const pinned = await this.workflows.setPin({ ownerId, id }, dto.is_pinned).catch(toWorkflowHttpError);
    return { id, is_pinned: pinned };
  }

  @Get('workflows/:id')
  @ApiParam({ name: 'id', format: 'uuid', type: String })
  @ApiOkResponse({
    schema: workflowDetailOpenApiSchema,
    description: 'Workflow summary and pin state for the current owner',
  })
  @Header('Cache-Control', 'no-store')
  async getWorkflow(
    @Req() request: Request,
    @Param('id') id: string,
  ): Promise<WorkflowListItemRTO & { capabilities: { workflow_management: boolean } }> {
    const params = await this.resource(request, id);
    const workflow = await this.workflows.getWorkflow(params).catch(toWorkflowHttpError);
    return { ...mapWorkflowListItemToRTO(workflow), capabilities: { workflow_management: false } };
  }

  @Get('workflow-versions/:id')
  @Header('Cache-Control', 'no-store')
  async getVersion(@Req() request: Request, @Param('id') id: string): Promise<SavedVersionRTO> {
    const params = await this.resource(request, id);
    return mapSavedVersionToRTO(await this.workflows.getVersion(params).catch(toWorkflowHttpError));
  }

  @Get('workflow-saves/:requestKey')
  @Header('Cache-Control', 'no-store')
  async getSave(
    @Req() request: Request,
    @Param('requestKey') requestKey: string,
  ): Promise<{ state: 'SUCCEEDED'; result: SaveWorkflowRTO }> {
    const params = await this.resource(request, requestKey);
    return {
      state: 'SUCCEEDED',
      result: mapSaveWorkflowResultToRTO(await this.workflows.getSave(params).catch(toWorkflowHttpError)),
    };
  }

  @Post('workflows')
  @Header('Cache-Control', 'no-store')
  async createWorkflow(@Req() request: Request, @Body() body: unknown): Promise<SaveWorkflowRTO> {
    const ownerId = await this.ownerIdForWrite(request);
    try {
      const dto = parseWorkflowDTO(createWorkflowDTO, body);
      const input: SaveWorkflowInput = {
        kind: 'create',
        ownerId,
        name: dto.name,
        requestKey: dto.request_key,
        graph: mapGraphDTOToGraphInput(dto.graph),
      };
      return mapSaveWorkflowResultToRTO(await this.workflows.save(input));
    } catch (error) {
      return toWorkflowHttpError(error);
    }
  }

  @Post('workflows/:id/versions')
  @Header('Cache-Control', 'no-store')
  async saveVersion(@Req() request: Request, @Param('id') id: string, @Body() body: unknown): Promise<SaveWorkflowRTO> {
    const ownerId = await this.ownerIdForWrite(request);
    try {
      const dto = parseWorkflowDTO(saveWorkflowVersionDTO, body);
      const input: SaveWorkflowInput = {
        kind: 'revise',
        ownerId,
        workflowId: parseWorkflowDTO(resourceId, id),
        baseVersionId: dto.base_version_id,
        requestKey: dto.request_key,
        graph: mapGraphDTOToGraphInput(dto.graph),
      };
      return mapSaveWorkflowResultToRTO(await this.workflows.save(input));
    } catch (error) {
      return toWorkflowHttpError(error);
    }
  }

  private ownerId(request: Request): Promise<string> {
    const name = sessionCookieName(this.settings.APP_ORIGIN);
    return this.auth.getOwnerId(name, parse(request.headers.cookie ?? '')[name]);
  }

  private async ownerIdForWrite(request: Request): Promise<string> {
    const ownerId = await this.ownerId(request);
    if (request.get('origin') !== this.settings.APP_ORIGIN) {
      throw new RequestError('ORIGIN_FORBIDDEN');
    }
    return ownerId;
  }

  private async resource(request: Request, id: string): Promise<OwnerResourceParams> {
    const ownerId = await this.ownerId(request);
    return { ownerId, id: parseWorkflowDTO(resourceId, id) };
  }
}

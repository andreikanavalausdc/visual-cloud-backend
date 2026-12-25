import { Body, Get, Header, Inject, Param, Post, Query, Req } from '@nestjs/common';
import { ApiCookieAuth, ApiOkResponse, ApiQuery, ApiTags } from '@nestjs/swagger';
import { parse } from 'cookie';
import type { Request } from 'express';

import { RequestError } from '../../../../../../libs/bootstrap/src/http';
import { sessionCookieName } from '../../../../../../libs/shared/src/contracts/session-cookie';
import { WebController } from '../../../../../../libs/shared/src/decorators/web-controller.decorator';
import { AuthClient } from '../../../../../../libs/shared/src/modules/auth-client/services/auth-client.service';
import type { WorkflowsEnvironment } from '../../../configs/schema.config';
import { WORKFLOWS_SETTINGS } from '../../../configs/schema.config';
import { createWorkflowDTO, resourceId, saveWorkflowVersionDTO } from '../contracts/dto/workflow.dto';
import type { SaveWorkflowInput } from '../contracts/inputs/save-workflow.input';
import { operationsOpenApiSchema } from '../contracts/openapi/operations.openapi';
import type { OwnerResourceParams } from '../contracts/params/workflow.params';
import type {
  OperationRTO,
  SavedVersionRTO,
  SaveWorkflowRTO,
  WorkflowListItemRTO,
} from '../contracts/rto/workflow.rto';
import { mapGraphDTOToGraphInput } from '../helpers/map-graph-dto-to-graph-input.helper';
import {
  mapOperationToRTO,
  mapSavedVersionToRTO,
  mapSaveWorkflowResultToRTO,
  mapWorkflowListItemToRTO,
} from '../helpers/map-workflow-responses.helper';
import { parseWorkflowDTO } from '../helpers/parse-workflow-dto.helper';
import { toWorkflowHttpError } from '../helpers/to-workflow-http-error.helper';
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
  @Header('Cache-Control', 'no-store')
  async listWorkflows(
    @Req() request: Request,
    @Query('cursor') cursor: unknown,
  ): Promise<{ items: WorkflowListItemRTO[]; next_cursor: string | null }> {
    const ownerId = await this.ownerId(request);
    const page = await this.workflows.list({ ownerId, beforeId: parseWorkflowDTO(resourceId.optional(), cursor) });
    return { items: page.items.map(mapWorkflowListItemToRTO), next_cursor: page.nextCursor };
  }

  @Get('workflows/:id')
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
    const ownerId = await this.ownerIdForSave(request);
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
    const ownerId = await this.ownerIdForSave(request);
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

  private async ownerIdForSave(request: Request): Promise<string> {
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

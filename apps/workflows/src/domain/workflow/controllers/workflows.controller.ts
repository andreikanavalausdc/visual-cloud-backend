import { Body, Controller, Get, Header, Inject, Param, Post, Query, Req } from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { parse } from 'cookie';
import type { Request } from 'express';
import type { z } from 'zod';

import { RequestError } from '../../../../../../libs/bootstrap/src/http';
import { sessionCookieName } from '../../../../../../libs/shared/src/contracts/session-cookie';
import { AuthClient } from '../../../../../../libs/shared/src/modules/auth-client/services/auth-client.service';
import type { WorkflowsEnvironment } from '../../../configs/schema.config';
import { WORKFLOWS_SETTINGS } from '../../../configs/schema.config';
import {
  createWorkflowDTO,
  mapGraphDTOToGraphInput,
  resourceId,
  saveWorkflowVersionDTO,
} from '../contracts/workflow.dto';
import type { OperationRTO, SavedVersionRTO, SaveWorkflowRTO, WorkflowListItemRTO } from '../contracts/workflow.rto';
import {
  mapOperationToRTO,
  mapSavedVersionToRTO,
  mapSaveWorkflowResultToRTO,
  mapWorkflowListItemToRTO,
} from '../contracts/workflow.rto';
import type { OwnerResourceParams, SaveWorkflowInput } from '../contracts/workflow.types';
import {
  GraphValidationError,
  RequestKeyConflictError,
  VersionConflictError,
  WorkflowUnavailableError,
} from '../exceptions/workflow.error';
import { WorkflowsService } from '../services/workflows.service';

function parseDTO<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new RequestError('INVALID_REQUEST', {
      fieldErrors: parsed.error.issues.map((issue) => ({
        path: issue.path.reduce<string>(
          (path, segment) =>
            typeof segment === 'number'
              ? path + '[' + segment + ']'
              : [path, String(segment)].filter(Boolean).join('.'),
          '',
        ),
        code: 'INVALID_FIELD',
        message: issue.message,
      })),
    });
  }
  return parsed.data;
}

function toHttpError(error: unknown): never {
  if (error instanceof GraphValidationError) {
    throw new RequestError(error.code, {
      fieldErrors: error.issues.map((issue) => ({
        path: issue.path,
        code: issue.code,
        message: issue.message,
        node_client_id: issue.nodeClientId,
        edge: issue.edge && {
          source_client_id: issue.edge.sourceClientId,
          target_client_id: issue.edge.targetClientId,
        },
      })),
    });
  }
  if (error instanceof VersionConflictError) {
    throw new RequestError('VERSION_CONFLICT', { currentVersionId: error.currentVersionId });
  }
  if (error instanceof RequestKeyConflictError) {
    throw new RequestError('REQUEST_KEY_CONFLICT');
  }
  if (error instanceof WorkflowUnavailableError) {
    throw new RequestError('RESOURCE_UNAVAILABLE');
  }
  throw error;
}

@ApiTags('Workflows')
@ApiCookieAuth('session')
@Controller('api/v1')
export class WorkflowsController {
  constructor(
    private readonly workflows: WorkflowsService,
    private readonly auth: AuthClient,
    @Inject(WORKFLOWS_SETTINGS) private readonly settings: WorkflowsEnvironment,
  ) {}

  @Get('operations')
  @Header('Cache-Control', 'no-store')
  async listOperations(@Req() request: Request): Promise<{ items: OperationRTO[]; next_cursor: null }> {
    await this.ownerId(request);
    return { items: (await this.workflows.listOperations()).map(mapOperationToRTO), next_cursor: null };
  }

  @Get('workflows')
  @Header('Cache-Control', 'no-store')
  async listWorkflows(
    @Req() request: Request,
    @Query('cursor') cursor: unknown,
  ): Promise<{ items: WorkflowListItemRTO[]; next_cursor: string | null }> {
    const ownerId = await this.ownerId(request);
    const page = await this.workflows.list({ ownerId, beforeId: parseDTO(resourceId.optional(), cursor) });
    return { items: page.items.map(mapWorkflowListItemToRTO), next_cursor: page.nextCursor };
  }

  @Get('workflows/:id')
  @Header('Cache-Control', 'no-store')
  async getWorkflow(
    @Req() request: Request,
    @Param('id') id: string,
  ): Promise<WorkflowListItemRTO & { capabilities: { workflow_management: boolean } }> {
    const params = await this.resource(request, id);
    const workflow = await this.workflows.getWorkflow(params).catch(toHttpError);
    return { ...mapWorkflowListItemToRTO(workflow), capabilities: { workflow_management: false } };
  }

  @Get('workflow-versions/:id')
  @Header('Cache-Control', 'no-store')
  async getVersion(@Req() request: Request, @Param('id') id: string): Promise<SavedVersionRTO> {
    const params = await this.resource(request, id);
    return mapSavedVersionToRTO(await this.workflows.getVersion(params).catch(toHttpError));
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
      result: mapSaveWorkflowResultToRTO(await this.workflows.getSave(params).catch(toHttpError)),
    };
  }

  @Post('workflows')
  @Header('Cache-Control', 'no-store')
  async createWorkflow(@Req() request: Request, @Body() body: unknown): Promise<SaveWorkflowRTO> {
    const ownerId = await this.ownerIdForSave(request);
    try {
      const dto = parseDTO(createWorkflowDTO, body);
      const input: SaveWorkflowInput = {
        kind: 'create',
        ownerId,
        name: dto.name,
        requestKey: dto.request_key,
        graph: mapGraphDTOToGraphInput(dto.graph),
      };
      return mapSaveWorkflowResultToRTO(await this.workflows.save(input));
    } catch (error) {
      return toHttpError(error);
    }
  }

  @Post('workflows/:id/versions')
  @Header('Cache-Control', 'no-store')
  async saveVersion(@Req() request: Request, @Param('id') id: string, @Body() body: unknown): Promise<SaveWorkflowRTO> {
    const ownerId = await this.ownerIdForSave(request);
    try {
      const dto = parseDTO(saveWorkflowVersionDTO, body);
      const input: SaveWorkflowInput = {
        kind: 'revise',
        ownerId,
        workflowId: parseDTO(resourceId, id),
        baseVersionId: dto.base_version_id,
        requestKey: dto.request_key,
        graph: mapGraphDTOToGraphInput(dto.graph),
      };
      return mapSaveWorkflowResultToRTO(await this.workflows.save(input));
    } catch (error) {
      return toHttpError(error);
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
    return { ownerId, id: parseDTO(resourceId, id) };
  }
}

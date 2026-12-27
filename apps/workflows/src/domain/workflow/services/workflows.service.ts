import { Injectable } from '@nestjs/common';

import type { SaveWorkflowInput } from '../contracts/inputs/save-workflow.input';
import type { ListWorkflowsParams, OwnerResourceParams, WorkflowChange } from '../contracts/params/workflow.params';
import type { SaveWorkflowResult } from '../contracts/results/save-workflow.result';
import type { SavedWorkflowVersionResult } from '../contracts/results/saved-workflow-version.result';
import type { OperationVersion, WorkflowCard, WorkflowListItem, WorkflowMetadata } from '../contracts/workflow.types';
import { RequestKeyConflictError, VersionConflictError, WorkflowUnavailableError } from '../exceptions/workflow.error';
import { validateGraph } from '../helpers/validate-graph.helper';
import { workflowCursor } from '../helpers/workflow-cursor.helper';
import { WorkflowsRepository } from '../repositories/workflows.repository';

const pageSize = 50;

@Injectable()
export class WorkflowsService {
  constructor(private readonly workflows: WorkflowsRepository) {}

  listOperations(kind: 'CSV' | 'IMAGE'): Promise<OperationVersion[]> {
    return this.workflows.listOperations(kind);
  }

  async list(params: ListWorkflowsParams): Promise<{ items: WorkflowCard[]; nextCursor: string | null }> {
    const rows = await this.workflows.list(params, pageSize + 1);
    const items = rows.slice(0, pageSize);
    const last = items.at(-1);
    return { items, nextCursor: rows.length > pageSize && last ? workflowCursor(params, last) : null };
  }

  async changeMetadata(params: OwnerResourceParams, change: WorkflowChange): Promise<WorkflowMetadata> {
    const result = await this.workflows.changeMetadata(params, change);
    if (!result) throw new WorkflowUnavailableError();
    return result;
  }

  async setPin(params: OwnerResourceParams, isPinned: boolean): Promise<boolean> {
    const saved = await this.workflows.setPin(params, isPinned);
    if (saved === null) throw new WorkflowUnavailableError();
    return saved;
  }

  async getWorkflow(params: OwnerResourceParams): Promise<WorkflowListItem> {
    const workflow = await this.workflows.findWorkflow(params);
    if (!workflow) {
      throw new WorkflowUnavailableError();
    }
    return workflow;
  }

  async getVersion(params: OwnerResourceParams): Promise<SavedWorkflowVersionResult> {
    const version = await this.workflows.findPublishedVersion(params);
    if (!version) {
      throw new WorkflowUnavailableError();
    }
    return version;
  }

  async getSave(params: OwnerResourceParams): Promise<SaveWorkflowResult> {
    const save = await this.workflows.findSave(params);
    if (!save) {
      throw new WorkflowUnavailableError();
    }
    return save;
  }

  save(input: SaveWorkflowInput): Promise<SaveWorkflowResult> {
    return this.workflows.withSaveTransaction(input, async (transaction) => {
      const recorded = await transaction.findRecordedSave(input);
      if (recorded === 'conflict') {
        throw new RequestKeyConflictError();
      }
      if (recorded !== null) {
        return recorded;
      }

      let version = 1;
      if (input.kind === 'revise') {
        const latest = await transaction.lockWorkflow({ ownerId: input.ownerId, id: input.workflowId });
        if (latest === null) {
          throw new WorkflowUnavailableError();
        }
        if (latest.id !== input.baseVersionId) {
          throw new VersionConflictError(latest.id);
        }
        version = latest.version + 1;
      }

      const graph =
        input.kind === 'copy'
          ? await transaction.copySource({ ownerId: input.ownerId, id: input.sourceVersionId })
          : input.graph;
      if (!graph) throw new WorkflowUnavailableError();
      const operations = await transaction.findOperations(graph.nodes.map((node) => node.operationVersionId));
      validateGraph(graph, operations);
      return transaction.publish(input, version, graph);
    });
  }
}

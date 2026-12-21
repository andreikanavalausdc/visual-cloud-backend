import { z } from 'zod';

import { csvFileMetadata, imageFileMetadata } from '../../../../../../libs/shared/src/contracts/file-metadata.contract';
import { operationReference } from './operation.types';
import { jsonObject } from './operation.types';

export const workflowGraph = z.object({
  nodes: z
    .array(
      z.object({
        id: z.uuid(),
        operation_version_id: z.uuid(),
        title: z.string(),
        parameters: jsonObject,
        position_x: z.number(),
        position_y: z.number(),
      }),
    )
    .min(1)
    .max(30),
  edges: z.array(z.object({ source_node_id: z.uuid(), target_node_id: z.uuid() })),
});
export const workflowSnapshot = z.object({
  id: z.uuid(),
  name: z.string(),
  version: z.object({ id: z.uuid(), version: z.int().positive() }),
  graph: workflowGraph,
});
const uploadState = {
  state: z.literal('COMPLETE'),
  created_at: z.iso.datetime(),
  expires_at: z.iso.datetime().nullable(),
  availability: z.discriminatedUnion('can_download', [
    z.object({ can_download: z.literal(true), reason: z.null() }),
    z.object({ can_download: z.literal(false), reason: z.literal('DOWNLOAD_NOT_AVAILABLE') }),
  ]),
};
export const uploadSnapshot = z.discriminatedUnion('media_kind', [
  csvFileMetadata.extend(uploadState),
  imageFileMetadata.safeExtend(uploadState),
]);
export const publishedOperation = operationReference.extend({
  id: z.uuid(),
  input_kind: z.enum(['CSV', 'IMAGE']),
  output_kind: z.enum(['CSV', 'IMAGE']),
});
export type WorkflowSnapshot = z.infer<typeof workflowSnapshot>;
export type UploadSnapshot = z.infer<typeof uploadSnapshot>;

export interface PublishedWorkflow {
  snapshot: WorkflowSnapshot;
  operations: z.infer<typeof publishedOperation>[];
}

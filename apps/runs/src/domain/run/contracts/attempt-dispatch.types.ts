import { z } from 'zod';

import { stateMachineArn } from '../../../configs/schema.config';
import type { RuntimeEnvironment } from '../../selection/contracts/selection.types';
import { runtimeEnvironment } from '../../selection/contracts/selection.types';
import type { ClaimedAttempt } from './attempt.types';
import { claimedAttempt } from './attempt.types';
import { uploadSnapshot } from './source-snapshots';

export const localAttemptWindowSeconds = 60;
export const awsAttemptWindowSeconds = 600;

export const dispatchableAttempt = claimedAttempt.extend({
  cancellationEnabled: z.boolean(),
  cancelRequested: z.boolean(),
  stateMachineArn: stateMachineArn.nullable(),
  runtimeEnvironment: runtimeEnvironment.nullable(),
  deliveryDeadline: z.date(),
  imageInput: uploadSnapshot.nullable(),
});
export type DispatchableAttempt = z.infer<typeof dispatchableAttempt> & ClaimedAttempt;

export interface ClaimAwsAttemptInput {
  id: string;
  environment: RuntimeEnvironment;
}

export const attemptJobSource = claimedAttempt
  .pick({
    id: true,
    ownerId: true,
    inputUploadId: true,
    inputDelimiter: true,
    operation: true,
  })
  .extend({ cancellationEnabled: z.boolean().optional() });
export type AttemptJobSource = z.infer<typeof attemptJobSource>;
export type AwsAttemptClaim = AttemptJobSource | 'CANCELLED' | null;

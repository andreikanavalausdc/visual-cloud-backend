import { z } from 'zod';

import { stateMachineArn } from '../../../configs/schema.config';
import type { RuntimeEnvironment } from '../../selection/contracts/selection.types';
import { runtimeEnvironment } from '../../selection/contracts/selection.types';
import type { ClaimedAttempt } from './attempt.types';
import { claimedAttempt } from './attempt.types';

export const awsAttemptWindowSeconds = 600;

export const dispatchableAttempt = claimedAttempt.extend({
  stateMachineArn: stateMachineArn.nullable(),
  runtimeEnvironment: runtimeEnvironment.nullable(),
  awsDeadline: z.date(),
});
export type DispatchableAttempt = z.infer<typeof dispatchableAttempt> & ClaimedAttempt;

export interface ClaimAwsAttemptInput {
  id: string;
  environment: RuntimeEnvironment;
}

export const attemptJobSource = claimedAttempt.pick({
  id: true,
  ownerId: true,
  inputUploadId: true,
  inputDelimiter: true,
  operation: true,
});
export type AttemptJobSource = z.infer<typeof attemptJobSource>;

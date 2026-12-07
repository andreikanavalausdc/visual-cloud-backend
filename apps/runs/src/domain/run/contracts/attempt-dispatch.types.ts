import { z } from 'zod';

import { stateMachineArn } from '../../../configs/schema.config';
import { runtimeEnvironment } from '../../selection/contracts/selection.types';
import type { ClaimedAttempt } from './run.types';
import { claimedAttempt } from './run.types';

export const awsAttemptWindowSeconds = 600;

export const dispatchableAttempt = claimedAttempt.extend({
  stateMachineArn: stateMachineArn.nullable(),
  runtimeEnvironment: runtimeEnvironment.nullable(),
  awsDeadline: z.date(),
});
export type DispatchableAttempt = z.infer<typeof dispatchableAttempt> & ClaimedAttempt;

export const claimAwsAttempt = z.strictObject({
  environment: runtimeEnvironment,
});
export type ClaimAwsAttemptInput = { id: string } & z.infer<typeof claimAwsAttempt>;

export const attemptJobSource = claimedAttempt.pick({
  id: true,
  ownerId: true,
  inputUploadId: true,
  inputDelimiter: true,
  operation: true,
});
export type AttemptJobSource = z.infer<typeof attemptJobSource>;

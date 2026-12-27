import {
  DescribeExecutionCommand,
  ExecutionAlreadyExists,
  ExecutionDoesNotExist,
  SFNClient,
  StartExecutionCommand,
} from '@aws-sdk/client-sfn';
import type { OnModuleDestroy } from '@nestjs/common';
import { Injectable } from '@nestjs/common';

import type { runtimeEnvironment } from '../../../domain/selection/contracts/selection.types';

interface AwsExecutionParams {
  attemptId: string;
  stateMachineArn: string;
  environment: (typeof runtimeEnvironment.options)[number];
  deadline: number;
  observeOnly?: boolean;
}

type AwsExecutionResult = { status: 'PENDING' } | { status: 'SUCCEEDED'; output: string } | { status: 'FAILED' };

@Injectable()
export class StepFunctionsService implements OnModuleDestroy {
  private readonly clients = new Map<string, SFNClient>();

  onModuleDestroy(): void {
    this.clients.forEach((client) => client.destroy());
  }

  async getOrStartExecution(params: AwsExecutionParams): Promise<AwsExecutionResult> {
    const remaining = params.deadline - Date.now();
    if (remaining <= 0) {
      return { status: 'FAILED' };
    }
    const region = params.stateMachineArn.split(':')[3];
    if (!region) {
      throw new Error('Invalid attempt state machine ARN');
    }
    const client = this.clients.get(region) ?? new SFNClient({ region });
    this.clients.set(region, client);
    const executionArn = params.stateMachineArn.replace(':stateMachine:', ':execution:') + ':' + params.attemptId;
    const deadlineSignal = AbortSignal.timeout(remaining);
    const requestOptions = () => ({
      abortSignal: AbortSignal.any([deadlineSignal, AbortSignal.timeout(4500)]),
    });
    try {
      const execution = await client.send(new DescribeExecutionCommand({ executionArn }), requestOptions());
      if (execution.status === 'RUNNING') {
        return { status: 'PENDING' };
      }
      if (execution.status === 'SUCCEEDED' && execution.output !== undefined) {
        return { status: 'SUCCEEDED', output: execution.output };
      }
      return { status: 'FAILED' };
    } catch (error) {
      if (!(error instanceof ExecutionDoesNotExist)) {
        throw error;
      }
    }
    if (params.observeOnly) return { status: 'PENDING' };
    if (Date.now() >= params.deadline) {
      return { status: 'FAILED' };
    }
    try {
      await client.send(
        new StartExecutionCommand({
          stateMachineArn: params.stateMachineArn,
          name: params.attemptId,
          input: JSON.stringify({ attempt_id: params.attemptId, environment: params.environment }),
        }),
        requestOptions(),
      );
    } catch (error) {
      if (!(error instanceof ExecutionAlreadyExists)) {
        throw error;
      }
    }
    return { status: 'PENDING' };
  }
}

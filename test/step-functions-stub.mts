import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from 'node:http';

import { z } from 'zod';

const startRequest = z.object({ name: z.uuid(), input: z.string() });
const dispatch = z.strictObject({
  attempt_id: z.uuid(),
  environment: z.enum(['LAMBDA', 'WORKER', 'FARGATE']),
});
type Dispatch = z.infer<typeof dispatch>;
type Execute = (params: Dispatch) => Promise<void>;

interface Execution {
  status: 'RUNNING' | 'SUCCEEDED' | 'FAILED';
  output?: string;
  attempts: PromiseSettledResult<void>[];
  callbacks: number;
}

async function body(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    assert.ok(Buffer.isBuffer(chunk));
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function stepFunctionsStub(params: { arn: string; uploadOrigin: string; execute: Execute }) {
  const executionPrefix = params.arn.replace(':stateMachine:', ':execution:') + ':';
  const executions = new Map<string, Execution>();
  const starts: Dispatch[] = [];
  const descriptions: string[] = [];
  let inputReads = 0;
  let dropNextCallback = false;
  let failNextEnvironment = false;
  let outputReadsUnavailable = false;

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.url?.startsWith('/internal/v1/')) {
      const method = request.method;
      assert.ok(method === 'GET' || method === 'POST');
      if (outputReadsUnavailable && method === 'GET' && request.url.startsWith('/internal/v1/attempts/')) {
        response.writeHead(503).end();
        return;
      }
      inputReads += method === 'GET' ? 1 : 0;
      const upstream = await fetch(params.uploadOrigin + request.url, {
        method,
        headers: {
          Authorization: request.headers.authorization ?? '',
          'Content-Type': request.headers['content-type'] ?? '',
        },
        body: method === 'POST' ? await body(request) : undefined,
      });
      response
        .writeHead(upstream.status, { 'Content-Type': upstream.headers.get('content-type') ?? '' })
        .end(Buffer.from(await upstream.arrayBuffer()));
      return;
    }

    function reply(status: number, data: object): void {
      response.writeHead(status, { 'Content-Type': 'application/x-amz-json-1.0' }).end(JSON.stringify(data));
    }
    const payload: unknown = JSON.parse((await body(request)).toString());
    switch (request.headers['x-amz-target']) {
      case 'AWSStepFunctions.DescribeExecution': {
        const { executionArn } = z.object({ executionArn: z.string() }).parse(payload);
        const attemptId = executionArn.slice(executionPrefix.length);
        descriptions.push(attemptId);
        const execution = executions.get(attemptId);
        if (!execution) {
          reply(400, { __type: 'ExecutionDoesNotExist' });
        } else {
          reply(200, {
            executionArn,
            stateMachineArn: params.arn,
            status: execution.status,
            output: execution.output,
            startDate: Date.now() / 1000,
          });
        }
        break;
      }
      case 'AWSStepFunctions.StartExecution': {
        const { name, input } = startRequest.parse(payload);
        const job = dispatch.parse(JSON.parse(input));
        assert.equal(job.attempt_id, name);
        starts.push(job);
        const execution: Execution = {
          status: failNextEnvironment ? 'FAILED' : 'RUNNING',
          attempts: [],
          callbacks: 0,
        };
        assert.ok(!executions.has(name));
        executions.set(name, execution);
        failNextEnvironment = false;
        reply(200, { executionArn: executionPrefix + name, startDate: Date.now() / 1000 });
        if (execution.status === 'RUNNING') {
          const duplicate = dropNextCallback;
          execution.attempts = await Promise.allSettled([params.execute(job), params.execute(job)]);
          if (duplicate) {
            execution.attempts.push(...(await Promise.allSettled([params.execute(job)])));
          }
        }
        break;
      }
      case 'AWSStepFunctions.SendTaskHeartbeat':
        reply(200, {});
        break;
      case 'AWSStepFunctions.SendTaskSuccess': {
        const { taskToken, output } = z.object({ taskToken: z.uuid(), output: z.string() }).parse(payload);
        const execution = executions.get(taskToken);
        assert.ok(execution);
        execution.callbacks++;
        if (dropNextCallback) {
          dropNextCallback = false;
          reply(400, { __type: 'ValidationException' });
        } else {
          execution.status = 'SUCCEEDED';
          execution.output = output;
          reply(200, {});
        }
        break;
      }
      case 'AWSStepFunctions.SendTaskFailure': {
        const { taskToken } = z.object({ taskToken: z.uuid() }).parse(payload);
        const execution = executions.get(taskToken);
        assert.ok(execution);
        execution.status = 'FAILED';
        reply(200, {});
        break;
      }
      default:
        throw new Error('Unexpected mocked AWS request');
    }
  }

  return {
    server: createServer((request, response) => {
      handle(request, response).catch(() => {
        response.writeHead(500).end();
      });
    }),
    starts,
    descriptions,
    executions,
    inputReads: (): number => inputReads,
    loseCallback: (): void => {
      dropNextCallback = true;
    },
    failEnvironment: (): void => {
      failNextEnvironment = true;
    },
    failOutputReads: (): void => {
      outputReadsUnavailable = true;
    },
  };
}

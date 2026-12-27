import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';

import type { DataSource } from 'typeorm';

import config from '../apps/runs/src/configs/schema.config.js';
import type { CreateRunSnapshot } from '../apps/runs/src/domain/run/contracts/inputs/create-run.input.js';
import snapshots from '../apps/runs/src/domain/run/helpers/map-run-snapshot-to-rto.helper.js';
import measurements from '../apps/runs/src/domain/run/repositories/run-measurements.repository.js';
import runs from '../apps/runs/src/domain/run/repositories/runs.repository.js';
import execution from '../apps/runs/src/domain/run/services/run-execution.service.js';
import decisions from '../apps/runs/src/domain/selection/repositories/selection.repository.js';
import selection from '../apps/runs/src/domain/selection/services/selection.service.js';
import delivery from '../apps/runs/src/modules/run-clients/services/attempt-delivery.client.js';
import stepFunctions from '../apps/runs/src/modules/run-clients/services/step-functions.service.js';
import uploads from '../apps/runs/src/modules/run-clients/services/uploads.client.js';

export async function verifyAwsCancellation(
  t: TestContext,
  {
    source,
    ownerId,
    templateRunId,
    origin,
    awsToken,
  }: { source: DataSource; ownerId: string; templateRunId: string; origin: string; awsToken: string },
) {
  const arn = 'arn:aws:states:us-east-1:123456789012:stateMachine:cancel-test';
  const repository = new runs.RunsRepository(source, new measurements.RunMeasurementsRepository());
  const service = new execution.RunExecutionService(
    repository,
    new selection.SelectionService(source, new decisions.SelectionRepository(), { AWS_STATE_MACHINE_ARN: arn }),
  );
  const template = await repository.getSnapshot({ id: templateRunId, ownerId });
  assert.ok(template);
  const { workflow, input, workflowVersionId, inputUploadId, priority } = template.run;
  const steps = await source.query<CreateRunSnapshot['steps']>(
    'SELECT node_id AS "nodeId", operation FROM app.node_executions WHERE run_id=$1 ORDER BY position',
    [templateRunId],
  );

  for (const active of [false, true]) {
    await t.test(
      active ? 'AWS cancellation waits for the claimed runtime' : 'AWS cancellation blocks a late claim',
      async () => {
        const { run } = await service.start(
          { ownerId, workflowVersionId, inputUploadId, priority, requestKey: randomUUID() },
          { workflow, input, steps },
          arn,
          true,
        );
        const params = { ownerId, id: run.id };
        const attempt = await repository.claimAttempt();
        assert.ok(attempt?.runtimeEnvironment);
        assert.equal(attempt.runId, run.id);
        const { id, runtimeEnvironment: environment } = attempt;
        assert.equal(await repository.cancellationRequested(id, environment), null);
        if (active) {
          const claim = await repository.claimAwsAttempt({ id, environment });
          assert.ok(claim && claim !== 'CANCELLED' && claim.cancellationEnabled);
          assert.equal(await repository.cancellationRequested(id, environment), false);
          await assert.rejects(
            service.completeAttempt(attempt, { outcome: 'CANCELLED' }, null),
            /without a run cancellation/,
          );
        }

        const pending = await repository.requestCancellation(params);
        assert.equal(pending?.run.status, 'RUNNING');
        const lateClaim = await fetch(origin + '/internal/v1/attempts/' + id + '/claim', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + awsToken, 'Content-Type': 'application/json' },
          body: JSON.stringify({ environment }),
        });
        assert.equal(lateClaim.status, 204);
        assert.equal(lateClaim.headers.get('x-attempt-cancelled'), active ? null : 'true');
        assert.equal(
          await repository.claimAwsAttempt({ id, environment: environment === 'WORKER' ? 'LAMBDA' : 'WORKER' }),
          null,
        );
        assert.equal(await repository.cancellationRequested(id, environment), active ? true : null);
        assert.equal(await repository.cancellationRequested(id, 'LOCAL'), null);
        assert.equal(await repository.cancellationRequested(id, environment === 'WORKER' ? 'LAMBDA' : 'WORKER'), null);

        // Simulate recovery of a dispatched attempt after its delivery lease expires.
        await source.query('UPDATE app.run_outbox SET available_at=NOW() WHERE attempt_id=$1', [id]);
        const recovered = await repository.claimAttempt();
        if (active) {
          assert.ok(recovered?.cancelRequested);
          assert.equal(recovered.id, id);
          const token = randomBytes(32).toString('base64url');
          const settings = config.runsEnvironment.parse({
            DB_USERNAME: 'test',
            DB_PASSWORD: 'test',
            DB_DATABASE: 'test',
            APP_ORIGIN: 'http://localhost',
            LOCAL_EXECUTOR_TOKEN: token,
            UPLOADS_INTERNAL_TOKEN: token,
            AWS_EXECUTOR_TOKEN: token,
            AWS_STATE_MACHINE_ARN: arn,
          });
          const files = new uploads.UploadsClient(settings);
          files.readAttemptOutput = () => Promise.resolve(null);
          const machine = new stepFunctions.StepFunctionsService();
          machine.getOrStartExecution = ({ attemptId, observeOnly }) => {
            assert.equal(attemptId, id);
            assert.equal(observeOnly, true);
            const output = JSON.stringify({ contract_version: 1, attempt_id: id, outcome: 'CANCELLED' });
            return Promise.resolve({ status: 'SUCCEEDED', output });
          };
          const client = new delivery.AttemptDeliveryClient(settings, machine, files);
          const result = await client.executeAttempt(recovered);
          assert.deepEqual(result, { outcome: 'CANCELLED' });
          await service.completeAttempt(recovered, result, null);
        } else {
          assert.equal(recovered, null);
        }
        const terminal = await repository.getSnapshot(params);
        assert.ok(terminal);
        const snapshot = snapshots.mapRunSnapshotToRTO(terminal);
        assert.equal(snapshot.run.status, 'CANCELLED');
        assert.deepEqual(
          snapshot.nodes.map((node) => node.status),
          ['CANCELLED', 'SKIPPED', 'SKIPPED', 'SKIPPED'],
        );
        assert.deepEqual(snapshot.results, []);
        assert.deepEqual(snapshot.intermediate_files, []);
        assert.equal(await repository.cancellationRequested(id, environment), null);
        assert.equal(await repository.claimAwsAttempt({ id, environment }), active ? null : 'CANCELLED');
        assert.equal(await repository.claimAttempt(), null);
      },
    );
  }
}

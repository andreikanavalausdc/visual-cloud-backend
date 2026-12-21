import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import calibration from '../tools/runs/research/calibration-file.js';
import report from '../tools/runs/research/research-report.js';
import type { Trial } from '../tools/runs/research/research-store.js';
import store from '../tools/runs/research/research-store.js';
import type { Plan } from '../tools/runs/research/study-protocol.js';

export async function verifyCalibrationGate(directory: string, plan: Plan, trials: Map<string, Trial>) {
  await mkdir(join(directory, 'trials'), { recursive: true });
  await store.writeDocument(directory, 'calibration-phase.json', {
    startedAt: new Date().toISOString(),
    initialProfileId: plan.automaticTemplate.id,
    nextCohort: 30,
    nextCohortAt: null,
    finishedAt: new Date().toISOString(),
    completed: true,
    error: null,
  });
  const planSha = 'a'.repeat(64);
  await assert.rejects(calibration.freezeCalibration(directory, plan, planSha), /Missing comparable calibration trial/);
  const known = [...trials.values()];
  // Build a fully populated test archive from the stub observations. This only tests the gate.
  for (const cohort of plan.schedule.filter((row) => row.conditionId.startsWith('CALIBRATION'))) {
    const condition = plan.conditions.find((row) => row.id === cohort.conditionId);
    assert.ok(condition);
    const fixture = plan.fixtures.find((row) => row.id === condition.fixtureId);
    assert.ok(fixture && 'image' in fixture);
    const model = known.find((trial) => trial.conditionId.endsWith(condition.mode));
    assert.ok(model);
    for (const requestKey of cohort.requestKeys) {
      const trial = structuredClone(model);
      trial.requestKey = requestKey;
      trial.conditionId = cohort.conditionId;
      const evidence = trial.observations.at(-1);
      const runId = randomUUID();
      assert.ok(evidence?.snapshot);
      trial.acceptedRunId = runId;
      evidence.runId = runId;
      evidence.snapshot.run.id = runId;
      for (const node of evidence.nodes) {
        const attempt = node.attempts[0];
        assert.ok(attempt);
        const claim = evidence.deliveries.find((item) => item.attemptId === attempt.id);
        const artifact =
          node.operation.code === 'resize' ? evidence.snapshot.intermediate_files?.[0] : evidence.snapshot.results[0];
        assert.ok(claim && artifact);
        attempt.id = randomUUID();
        claim.attemptId = attempt.id;
        artifact.source_attempt_id = attempt.id;
        if (node.operation.code === 'resize') {
          attempt.input.id = fixture.uploadId;
          attempt.input.width = fixture.image.width;
          attempt.input.height = fixture.image.height;
          attempt.input.size_bytes = fixture.inputBytes[0] ?? 0;
        }
      }
      await store.writeTrial(directory, trial);
    }
  }
  const collected = await store.readTrials(directory, plan);
  const expected = report.calibrate(plan, collected);
  assert.equal(expected.profile.definition.observations.length, 9);
  const bad = [...collected.values()].filter((trial) =>
    ['CALIBRATION-SMALL-ISOLATED-WORKER_ONLY', 'CALIBRATION-SMALL-ISOLATED-LAMBDA_ONLY'].includes(trial.conditionId),
  );
  const worker = bad.find((item) => item.conditionId.endsWith('WORKER_ONLY'));
  const lambda = bad.find((item) => item.conditionId.endsWith('LAMBDA_ONLY'));
  assert.ok(worker && lambda);
  const selected = (trial: Trial) => {
    const node = trial.observations.at(-1)?.nodes.find((item) => item.operation.code === 'resize');
    const decision = node?.decisions.find((item) => item.id === node.attempts[0]?.selection_decision_id);
    const candidate = decision?.candidates.find((item) => item.id === decision.selected_candidate_id);
    assert.ok(candidate);
    return candidate;
  };
  const swappedWorker = structuredClone(worker);
  const swappedLambda = structuredClone(lambda);
  selected(swappedWorker).runtime_configuration = selected(lambda).runtime_configuration;
  selected(swappedLambda).runtime_configuration = selected(worker).runtime_configuration;
  await store.writeTrial(directory, swappedWorker);
  await store.writeTrial(directory, swappedLambda);
  const swapped = report.calibrate(plan, await store.readTrials(directory, plan));
  assert.equal(swapped.profile.definition.observations.length, 9);
  await assert.rejects(
    calibration.freezeCalibration(directory, plan, planSha),
    /does not match the scheduled condition/,
  );
  await store.writeTrial(directory, worker);
  await store.writeTrial(directory, lambda);

  await calibration.freezeCalibration(directory, plan, planSha);
  const frozen = await calibration.loadCalibration(directory, planSha, plan);
  assert.equal(frozen?.profile.definition.observations.length, 9);
  assert.equal(Object.values(frozen?.sources ?? {}).flat().length, 60);
  assert.equal(Object.keys(frozen?.sourceObservations ?? {}).length, 30);
  const [sampleTrial] = collected.values();
  assert.ok(sampleTrial);
  const pinned = sampleTrial.observations[0];
  const attempt = pinned?.nodes[0]?.attempts[0];
  assert.ok(pinned && attempt?.measurements);
  const later = structuredClone(pinned);
  later.verification = 'UNVERIFIED';
  sampleTrial.observations.push(later);
  await store.writeTrial(directory, sampleTrial);
  assert.deepEqual(await calibration.loadCalibration(directory, planSha, plan), frozen);

  const duration = attempt.measurements.processing_ms;
  attempt.measurements.processing_ms = 999_999;
  await store.writeTrial(directory, sampleTrial);
  await assert.rejects(calibration.loadCalibration(directory, planSha, plan), /source observation differs/);
  attempt.measurements.processing_ms = duration;
  await store.writeTrial(directory, sampleTrial);
  await writeFile(join(directory, 'calibration.sha256'), '0'.repeat(64));
  await assert.rejects(calibration.loadCalibration(directory, planSha, plan), /checksum mismatch/);
}

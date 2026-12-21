import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import type { EntityManager } from 'typeorm';
import { z } from 'zod';

import predictor from '../apps/runs/src/domain/selection/services/runtime-predictor.js';
import coverage from '../tools/runs/research/calibration-coverage.js';
import collectedImages from '../tools/runs/research/collect-image-evidence.js';
import forecastArchive from '../tools/runs/research/forecast-archive.js';
import images from '../tools/runs/research/image-protocol.js';
import type { ResearchClient } from '../tools/runs/research/research-client.js';
import researchClient from '../tools/runs/research/research-client.js';
import report from '../tools/runs/research/research-report.js';
import type { Trial } from '../tools/runs/research/research-store.js';
import store from '../tools/runs/research/research-store.js';
import study from '../tools/runs/research/study-protocol.js';
import research from '../tools/runs/study.js';
import { verifyCalibrationGate } from './calibration-gate.cases.mjs';

const researchClientForecast = z.object({ forecast: researchClient.forecastEvidence });

export async function verifyImageStudy(
  root: string,
  manager: EntityManager,
  client: ResearchClient,
  settings: { stateMachineArn: string; databaseName: string },
  deployment: string,
): Promise<void> {
  const directory = join(root, 'image-study');
  await research.prepare(directory, manager, client, settings, deployment, 'IMAGE');
  const complete = await store.readDocument(directory, 'plan.json', study.planDocument);
  assert.equal(complete.protocol, 'BE-12-IMAGE-v2');
  assert.equal(complete.conditions.filter((row) => row.split === 'EVALUATION' && !row.exclusion).length, 24);
  assert.equal(new Set(complete.fixtures.map((row) => row.inputSha256)).size, 4);
  for (const split of study.split.options) {
    const keys = complete.schedule
      .filter((item) => item.conditionId.startsWith(split))
      .flatMap((item) => item.requestKeys);
    assert.equal(new Set(keys).size, split === 'CALIBRATION' ? 30 : 240);
  }
  const trials = new Map<string, Trial>();
  for (const runtime of ['WORKER', 'LAMBDA', 'FARGATE']) {
    const cohort = complete.schedule.find(
      (row) => row.conditionId === 'CALIBRATION-SMALL-ISOLATED-' + runtime + '_ONLY',
    );
    assert.ok(cohort);
    const plan = { ...complete, schedule: [cohort] };
    const folder = join(directory, runtime);
    await mkdir(join(folder, 'trials'), { recursive: true });
    await research.runSplit({ directory: folder, manager, client, plan, automatic: null }, 'CALIBRATION');
    const recorded = await store.readTrials(folder, plan);
    assert.equal(recorded.size, 1);
    const [trial] = recorded.values();
    assert.ok(trial?.forecastId);
    const archived = await store.readDocument(
      join(folder, 'forecasts'),
      trial.forecastId + '.json',
      researchClientForecast,
    );
    assert.equal(archived.forecast.id, trial.forecastId);
    assert.ok(archived.forecast.alternatives.every((item) => Object.hasOwn(item, 'predicted_cost')));
    if (runtime === 'WORKER') {
      const audit = await forecastArchive.inspectForecastArchive(folder, complete, recorded, null);
      assert.equal(audit.complete, true);
      assert.equal(audit.forecasts[0]?.status, 'VERIFIED');
      const partial = join(directory, 'partial-archive');
      await mkdir(join(partial, 'forecasts'), { recursive: true });
      const missing = await forecastArchive.inspectForecastArchive(partial, complete, recorded, null);
      assert.equal(missing.complete, false);
      assert.equal(missing.forecasts[0]?.status, 'MISSING');
      assert.equal(missing.forecasts[0]?.evidence, null);
      await store.writeDocument(join(partial, 'forecasts'), trial.forecastId + '.json', {
        ...archived,
        priority: 'CHEAPEST',
        conditionId: trial.conditionId,
        requestKeys: [trial.requestKey],
      });
      const invalid = await forecastArchive.inspectForecastArchive(partial, complete, recorded, null);
      assert.equal(invalid.forecasts[0]?.status, 'INVALID');
      assert.equal(invalid.forecasts[0]?.evidence, null);

      const original = trial.observations.at(-1);
      const condition = complete.conditions.find((item) => item.id === trial.conditionId);
      const imageFixture = complete.fixtures.find((item) => item.id === condition?.fixtureId);
      assert.ok(original?.imageChecks && imageFixture && 'image' in imageFixture);
      const jpegId = original.snapshot?.results[0]?.upload.id;
      assert.ok(jpegId);
      const unavailable = structuredClone(original);
      await collectedImages.collectImageEvidence(unavailable, trial.observations, complete, imageFixture, {
        download: (id) => (id === jpegId ? Promise.reject(new Error('HTTP 410 Gone')) : client.download(id)),
      });
      assert.equal(unavailable.verification, 'PASSED');
      assert.deepEqual(unavailable.imageChecks, original.imageChecks);
      assert.equal(unavailable.outputSha256, original.outputSha256);
      assert.ok(unavailable.errors.some((error) => error.includes('HTTP 410')));
      const unverified = structuredClone(original);
      await collectedImages.collectImageEvidence(unverified, [], complete, imageFixture, {
        download: (id) => (id === jpegId ? Promise.reject(new Error('HTTP 410 Gone')) : client.download(id)),
      });
      assert.equal(unverified.verification, 'UNVERIFIED');

      const pngId = original.snapshot?.intermediate_files?.[0]?.upload.id;
      assert.ok(pngId);
      const partialVerification = structuredClone(original);
      await collectedImages.collectImageEvidence(partialVerification, [], complete, imageFixture, {
        download: (id) => (id === pngId ? Promise.reject(new Error('HTTP 503')) : client.download(id)),
      });
      assert.equal(partialVerification.verification, 'UNVERIFIED');
      assert.ok(partialVerification.imageChecks?.export.passed);
      const jpeg = await client.download(jpegId);
      // A COM segment changes the bytes while leaving pixels and JPEG profile intact.
      const annotated = Buffer.concat([
        jpeg.subarray(0, 2),
        Buffer.from([0xff, 0xfe, 0, 4, 0x68, 0x69]),
        jpeg.subarray(2),
      ]);
      const altered = structuredClone(original);
      await collectedImages.collectImageEvidence(altered, [partialVerification], complete, imageFixture, {
        download: (id) => (id === jpegId ? Promise.resolve(annotated) : client.download(id)),
      });
      assert.equal(altered.verification, 'MISMATCH');
      assert.notEqual(altered.outputSha256, partialVerification.outputSha256);
      assert.match(altered.imageChecks?.export.error ?? '', /previously verified artifact/);

      const group = complete.schedule.find((item) => item.conditionId === 'EVALUATION-SMALL-GROUPED-AUTO_BALANCED');
      const groupCondition = complete.conditions.find((item) => item.id === group?.conditionId);
      const groupFixture = complete.fixtures.find((item) => item.id === groupCondition?.fixtureId);
      assert.ok(group && groupCondition && groupFixture);
      const { id: policyId } = complete.automaticTemplate.definition.policy;
      const { id: costId } = complete.automaticTemplate.definition.costModel;
      const forecastId = randomUUID();
      const wholeGroup = {
        forecast: {
          ...archived.forecast,
          id: forecastId,
          input_upload_id: groupFixture.uploadId,
          policy_version_id: policyId,
          cost_model_id: costId,
        },
        priority: 'BALANCED',
        conditionId: group.conditionId,
        requestKeys: group.requestKeys,
      };
      const siblingTrials = new Map(
        group.requestKeys.map((requestKey) => [
          requestKey,
          { ...trial, conditionId: group.conditionId, requestKey, forecastId },
        ]),
      );
      await store.writeDocument(join(partial, 'forecasts'), forecastId + '.json', wholeGroup);
      const siblings = await forecastArchive.inspectForecastArchive(
        partial,
        complete,
        siblingTrials,
        complete.automaticTemplate,
      );
      assert.equal(siblings.complete, true);
      assert.equal(siblings.forecasts.length, 3);
      const [firstKey] = group.requestKeys;
      assert.ok(firstKey);
      const forkId = randomUUID();
      await store.writeDocument(join(partial, 'forecasts'), forkId + '.json', {
        ...wholeGroup,
        forecast: { ...wholeGroup.forecast, id: forkId },
        requestKeys: [firstKey],
      });
      const forked = siblingTrials.get(firstKey);
      assert.ok(forked);
      forked.forecastId = forkId;
      const conflicting = await forecastArchive.inspectForecastArchive(
        partial,
        complete,
        siblingTrials,
        complete.automaticTemplate,
      );
      assert.equal(conflicting.complete, false);
      assert.ok(
        conflicting.forecasts.every(
          (item) =>
            item.status === 'INVALID' && item.evidence === null && item.error?.includes('Conflicting forecast IDs'),
        ),
      );

      const mismatch = structuredClone(original);
      await collectedImages.collectImageEvidence(mismatch, trial.observations, complete, imageFixture, {
        download: (id) => (id === jpegId ? Promise.resolve(Buffer.from('invalid JPEG')) : client.download(id)),
      });
      assert.equal(mismatch.verification, 'MISMATCH');
      assert.notEqual(mismatch.outputSha256, original.outputSha256);
    }
    for (const [key, trial] of recorded) {
      const evidence = trial.observations.at(-1);
      assert.ok(evidence?.matchingConfiguration, JSON.stringify(evidence?.errors));
      assert.equal(evidence.verification, 'PASSED', JSON.stringify(evidence.imageChecks));
      assert.deepEqual(
        evidence.deliveries.map((item) => item.environment),
        [runtime, runtime],
      );
      trials.set(key, trial);
    }
  }
  await verifyCalibrationGate(join(directory, 'freeze-check'), complete, trials);
  const inconsistent = structuredClone(trials);
  for (const trial of inconsistent.values()) {
    const attempt = trial.observations.at(-1)?.nodes.find((node) => node.operation.code === 'resize')?.attempts[0];
    assert.ok(attempt?.output?.width);
    attempt.output.width++;
  }
  const rejected = report.calibrate(complete, inconsistent).profile.definition.observations;
  assert.equal(rejected.length, 3);
  assert.ok(rejected.every((sample) => sample.operation.code === 'export'));
  assert.throws(
    () => coverage.assertImageCalibration(complete, trials, report.calibrate(complete, trials)),
    /Missing comparable calibration trial/,
  );
  const automatic = report.calibrate(complete, trials).profile;
  assert.equal(automatic.definition.observations.length, 6);
  assert.ok(automatic.definition.observations.every((item) => item.imageKey && item.sampleCount === 1));
  assert.equal(study.planDocument.safeParse({ ...complete, protocol: study.protocolVersion }).success, false);
  const [operation] = images.imageOperations;
  assert.ok(operation);
  const { definition } = automatic;
  const measured = {
    ...definition,
    observations: definition.observations.map((sample) => ({
      ...sample,
      sampleCount: definition.policy.minimumSamples,
    })),
  };
  const small = complete.fixtures.find((item) => item.volume === 'SMALL');
  assert.ok(small && 'image' in small);
  for (const priority of ['FASTEST', 'CHEAPEST', 'BALANCED'] satisfies ('FASTEST' | 'CHEAPEST' | 'BALANCED')[]) {
    const params: Parameters<typeof predictor.predictRuntime>[0] = {
      definition: measured,
      priority,
      operation,
      inputBytes: small.inputBytes[0] ?? 0,
      image: small.image,
    };
    const prediction = predictor.predictRuntime(params);
    assert.equal(prediction.isFallback, false);
    assert.equal(prediction.selected?.evidenceLevel, 'MEASURED');
    assert.equal(predictor.predictRuntime({ ...params, inputBytes: 12345 }).isFallback, true);
    assert.equal(predictor.predictRuntime({ ...params, inputSizeKnown: false }).isFallback, true);
    assert.equal(predictor.predictRuntime({ ...params, image: { ...small.image, width: 1599 } }).isFallback, true);
    for (const [memoryMib, reason] of [
      [64, 'MEMORY_LIMIT_EXCEEDED'],
      [0, 'OPERATION_UNSUPPORTED'],
    ] satisfies [number, string][]) {
      const runtimes = definition.runtimes.map((runtime) =>
        memoryMib ? { ...runtime, memoryMib } : { ...runtime, image: undefined },
      );
      const blocked = predictor.predictRuntime({ ...params, definition: { ...measured, runtimes } });
      assert.equal(blocked.failureCode, 'NO_ELIGIBLE_RUNTIME');
      assert.ok(blocked.estimates.every((estimate) => estimate.exclusionReason === reason));
    }
  }
  const large = complete.schedule.find((row) => row.conditionId === 'EVALUATION-LARGE-ISOLATED-AUTO_BALANCED');
  assert.ok(large);
  const plan = { ...complete, schedule: [large] };
  await research.runSplit({ directory, manager, client, plan, automatic }, 'EVALUATION');
  const evaluated = await store.readTrials(directory, plan);
  const result = report.buildReport(plan, evaluated, automatic);
  assert.equal(result.evaluation.find((row) => row.id === large.conditionId)?.verifiedCorrect, 1);
  assert.equal(report.calibrate(plan, evaluated).profile.definition.observations.length, 0);
  assert.equal(result.imageEvaluation?.completeConditions, 0);
  assert.equal(result.imageEvaluation?.passingImageWorkloadsV2, 0);
}

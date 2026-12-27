import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { DataSource } from 'typeorm';

import settings from '../apps/runs/src/configs/schema.config.js';
import status from '../apps/runs/src/domain/run/contracts/run-status.types.js';
import mapper from '../apps/runs/src/domain/run/helpers/map-forecast-set-to-rto.helper.js';
import type {
  ForecastParams,
  ForecastSet,
  SelectionProfile,
} from '../apps/runs/src/domain/selection/contracts/selection.types.js';
import worker from '../apps/runs/src/domain/selection/helpers/adaptive-csv.helper.js';
import comparison from '../apps/runs/src/domain/selection/helpers/csv-comparison.helper.js';
import history from '../apps/runs/src/domain/selection/helpers/csv-history.helper.js';
import shape from '../apps/uploads/src/domain/upload/helpers/csv-shape.helper.js';

const { compareCsv } = comparison;
const { adaptiveCsv, predictWorker } = worker;
const { withCsvHistory } = history;
const { csvShape } = shape;

// The built-in profile uses equal time and price weights. Runtime selection runs separately.
const profile: SelectionProfile = {
  id: '35411811-306b-43d2-be26-cb97f2649a04',
  definition: {
    policy: {
      id: randomUUID(),
      version: 1,
      balancedTimeWeight: 0.5,
      minimumSamples: 5,
      referenceBytes: 1_048_576,
      referenceMs: 650,
      workflowOverheadMs: 150,
      operationFactors: { validate: 1, filter: 1.2, transform: 1.1, export: 1 },
      fallbackOrder: ['WORKER'],
    },
    costModel: {
      id: randomUUID(),
      version: 1,
      currency: 'USD',
      rateDate: '2026-01-01',
      accountingScope: 'Base',
      runOverheadNano: 0,
    },
    observations: [],
    runtimes: [],
  },
};

const bytes = 2_796_416;
const csv = { rows: 100_000, columns: 5, numericShare: 0.6 };
const keys = ['validate', 'filter_EQ', 'filter_GT', 'transform', 'export'];
const params: ForecastParams = {
  ownerId: randomUUID(),
  workflowVersionId: randomUUID(),
  input: {
    id: randomUUID(),
    media_kind: 'CSV',
    state: 'COMPLETE',
    original_name: 'orders.csv',
    size_bytes: bytes,
    decoded_pixels: null,
    validation: { state: 'PASSED', safe_message: null },
    availability: { can_download: true, reason: null },
    created_at: new Date().toISOString(),
    expires_at: null,
  },
  steps: [
    { nodeId: randomUUID(), operation: { version: 1, code: 'validate', parameters: {} } },
    { nodeId: randomUUID(), operation: { version: 1, code: 'filter', parameters: { operator: 'EQ' } } },
    { nodeId: randomUUID(), operation: { version: 1, code: 'filter', parameters: { operator: 'GT' } } },
    { nodeId: randomUUID(), operation: { version: 1, code: 'transform', parameters: {} } },
    { nodeId: randomUUID(), operation: { version: 1, code: 'export', parameters: {} } },
  ],
};

function baseline(): ForecastSet {
  const { costModel, policy } = profile.definition;
  return {
    id: randomUUID(),
    workflowVersionId: params.workflowVersionId,
    inputUploadId: params.input.id,
    policyVersionId: policy.id,
    costModelId: costModel.id,
    generatedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 600_000).toISOString(),
    currency: costModel.currency,
    rateDate: costModel.rateDate,
    accountingScope: costModel.accountingScope,
    alternatives: status.runPriority.options.map((priority) => ({
      priority,
      predictedMs: 2500,
      predictedCost: '0.000123456',
      launchAllowed: true,
      blockingReason: null,
      evidenceLevel: 'LIMITED',
      uncertaintyNote: null,
    })),
  };
}

function sample(ms: number) {
  return {
    same: true,
    exact: true,
    ms,
    initial: bytes,
    queue: 120,
    shape: csv,
    blocks: keys.map((key) => ({ key, bytes, out: bytes, duration: 350 })),
  };
}

await test('local CSV adaptation requires explicit opt-in and never applies to AWS', () => {
  const { usesAdaptiveCsv } = settings;
  assert.equal(usesAdaptiveCsv({}), false);
  assert.equal(usesAdaptiveCsv({ RUNS_ADAPTIVE_CSV: 'false' }), false);
  assert.equal(usesAdaptiveCsv({ RUNS_ADAPTIVE_CSV: 'true' }), true);
  assert.equal(
    usesAdaptiveCsv({
      RUNS_ADAPTIVE_CSV: 'true',
      AWS_STATE_MACHINE_ARN: 'arn:aws:states:eu-central-1:000000000000:stateMachine:example',
    }),
    false,
  );
});

await test('counts logical CSV records and samples numeric values in at most 128 rows', () => {
  assert.deepEqual(csvShape(Buffer.from('\uFEFF"a,b",b\r\n"say ""hi""\nnext",4\r\n\r\n"test",31')), {
    rows: 2,
    columns: 2,
    numericShare: 0.5,
  });
  assert.deepEqual(csvShape(Buffer.from('a,b\n')), { rows: 0, columns: 2, numericShare: 0 });
  assert.deepEqual(csvShape(Buffer.from('a,b\n' + '1,2\n'.repeat(128) + 'a,b\n')), {
    rows: 129,
    columns: 2,
    numericShare: 1,
  });
  assert.deepEqual(csvShape(Buffer.from('a,b\n' + 'x'.repeat(131072) + ',1\n')), {
    rows: 1,
    columns: 2,
    numericShare: 0,
  });
});

await test('CSV simulation reproduces price and duration anchors, interpolates, and never extrapolates', () => {
  const base = baseline();
  const simulate = (size_bytes: number) =>
    compareCsv(profile, { ...params, input: { ...params.input, size_bytes } }, base);
  const values = (size: number) => simulate(size).alternatives.map((a) => [a.predictedMs, a.predictedCost]);
  assert.deepEqual(values(372), Array(3).fill([5, '0.000000328']));
  assert.deepEqual(values(1_000_000), [
    [822, '0.000051932'],
    [822, '0.000051932'],
    [3285, '0.000022860'],
  ]);
  assert.deepEqual(values(bytes), [
    [4689, '0.000071902'],
    [2127, '0.000134317'],
    [6418, '0.000049458'],
  ]);
  assert.equal(simulate(371), base);
  assert.equal(simulate(bytes + 1), base);
  assert.equal(
    compareCsv(
      profile,
      {
        ...params,
        steps: [{ nodeId: randomUUID(), operation: { code: 'filter', version: 1, parameters: { operator: 'LT' } } }],
      },
      base,
    ),
    base,
  );
});

await test('images, blocked forecasts and unrelated profiles bypass CSV models without querying history', async () => {
  const manager = new DataSource({ type: 'postgres' }).manager;
  const base = baseline();
  const blocked = baseline();
  const first = blocked.alternatives[0];
  assert.ok(first);
  first.launchAllowed = false;
  first.blockingReason = 'NO_ELIGIBLE_RUNTIME';
  const image: ForecastParams = {
    ...params,
    input: { ...params.input, media_kind: 'IMAGE', image_format: 'PNG', width: 1, height: 1, decoded_pixels: 1 },
  };
  for (const [active, request, forecast] of [
    [profile, image, base],
    [profile, params, blocked],
    [{ ...profile, id: randomUUID() }, params, base],
  ] satisfies [SelectionProfile, ForecastParams, ForecastSet][]) {
    assert.equal(compareCsv(active, request, forecast), forecast);
    assert.equal(await withCsvHistory(manager, active, request, forecast), forecast);
    assert.equal(await adaptiveCsv(manager, active, { ...request, csvShape: csv }, forecast, forecast), forecast);
  }
  assert.equal(await adaptiveCsv(manager, profile, params, base, base), base);
});

await test('Worker model adapts to shape, peer durations and concurrent load before a first exact match', () => {
  const cold = predictWorker([], keys, bytes, csv, false);
  assert.equal(cold.ms, 3357);
  const peers = Array.from({ length: 4 }, () => ({ ...sample(3450), same: false, exact: false }));
  const estimate = predictWorker(peers, keys, bytes, csv, false);
  assert.equal(estimate.exact, 0);
  assert.notEqual(estimate.ms, cold.ms);
  assert.ok(estimate.ms > predictWorker(peers, keys, bytes, { ...csv, rows: 1000 }, false).ms);
  const slower = peers.map((p) => ({ ...p, blocks: p.blocks.map((b) => ({ ...b, duration: b.duration * 2 })) }));
  assert.ok(predictWorker(slower, keys, bytes, csv, false).ms > estimate.ms);
  assert.ok(predictWorker(peers, keys, bytes, csv, true).high > estimate.high);
});

await test('without shape, same-file medians prefer the selected priority and fall back to all observations', async (t) => {
  const manager = new DataSource({ type: 'postgres' }).manager;
  const rows: { priority: string; ms: number }[] = [];
  t.mock.method(manager, 'query', () => Promise.resolve(rows));
  const simulation = compareCsv(profile, params, baseline());
  assert.equal(await withCsvHistory(manager, profile, params, simulation), simulation);
  rows.push({ priority: 'FASTEST', ms: 3100 }, { priority: 'FASTEST', ms: 3201 }, { priority: 'CHEAPEST', ms: 9000 });
  const previous = await withCsvHistory(manager, profile, params, simulation);
  assert.deepEqual(
    previous.alternatives.map((a) => a.predictedMs),
    [3201, 3151, 9000],
  );
  assert.equal(await adaptiveCsv(manager, profile, params, previous, simulation), previous);
});

await test('seven exact matches adjust Worker time without changing prices or leaking calibration', async (t) => {
  const manager = new DataSource({ type: 'postgres' }).manager;
  const duplicate = randomUUID();
  const request = { ...params, csvShape: csv, matchingInputIds: [params.input.id, duplicate, duplicate] };
  const ids = [params.ownerId, params.workflowVersionId, [params.input.id, duplicate], profile.id];
  const queries = t.mock.method(manager, 'query', (sql: string, values: unknown[]) => {
    if (values.length === 1) {
      assert.deepEqual(values, [params.ownerId]);
      return Promise.resolve([{ busy: false }]);
    }
    assert.deepEqual(values, ids);
    if (/WITH\s+prior/i.test(sql)) {
      // The eighth, older match would move the median to 3,460 ms if included.
      return Promise.resolve([3449, 3470, 3200, 3450, 3230, 4000, 16000, 9900].map(sample));
    }
    return Promise.resolve([
      { priority: 'CHEAPEST', ms: 3304 },
      { priority: 'FASTEST', ms: 3450 },
      { priority: 'BALANCED', ms: 3746 },
    ]);
  });
  const simulation = compareCsv(profile, request, baseline());
  const previous = await withCsvHistory(manager, profile, request, simulation);
  assert.deepEqual(
    previous.alternatives.map((a) => a.predictedMs),
    [3746, 3450, 3304],
  );
  const final = await adaptiveCsv(manager, profile, request, previous, simulation);
  assert.equal(queries.mock.callCount(), 3);
  assert.ok(Object.hasOwn(final, 'workerCalibration'));
  const response = mapper.mapForecastSetToRTO(final);
  assert.deepEqual(
    response.alternatives.map((a) => [a.priority, a.predicted_ms, a.predicted_cost]),
    [
      ['BALANCED', 3450, '0.000071902'],
      ['FASTEST', 3450, '0.000134317'],
      ['CHEAPEST', 3450, '0.000049458'],
    ],
  );
  assert.equal(response.recommended_priority, 'CHEAPEST');
  assert.ok(
    response.alternatives.every(
      (a) => a.evidence_level === 'LIMITED' && a.uncertainty_note?.includes('Median of 7 matching runs'),
    ),
  );
  assert.ok(!JSON.stringify(response).includes('workerCalibration'));
  assert.ok(!JSON.stringify(response).includes(duplicate));
});

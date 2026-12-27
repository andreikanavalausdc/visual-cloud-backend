import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import contract from '../apps/runs/src/domain/run/contracts/openapi/selection.openapi.js';
import mapper from '../apps/runs/src/domain/run/helpers/map-forecast-set-to-rto.helper.js';
import type {
  ForecastAlternative,
  ForecastSet,
  RunPriority,
} from '../apps/runs/src/domain/selection/contracts/selection.types.js';
import recommendation from '../apps/runs/src/domain/selection/helpers/recommend-priority.helper.js';
import { assertResponse } from './openapi-response.mjs';

const now = Date.now();
function option(priority: RunPriority, predictedMs: number, predictedCost: string): ForecastAlternative {
  return {
    priority,
    predictedMs,
    predictedCost,
    evidenceLevel: 'MEASURED',
    launchAllowed: true,
    blockingReason: null,
    uncertaintyNote: null,
  };
}

function forecast(...alternatives: ForecastAlternative[]): ForecastSet {
  return {
    id: randomUUID(),
    workflowVersionId: randomUUID(),
    inputUploadId: randomUUID(),
    policyVersionId: randomUUID(),
    costModelId: randomUUID(),
    generatedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 600_000).toISOString(),
    currency: 'USD',
    rateDate: '2026-01-01',
    accountingScope: 'Modeled cost',
    alternatives,
  };
}

const balanced = option('BALANCED', 100, '0.100000000');
const fastest = option('FASTEST', 70, '0.200000000');
const cheapest = option('CHEAPEST', 180, '0.090000000');
const blocked: ForecastAlternative = {
  ...balanced,
  launchAllowed: false,
  blockingReason: 'NO_ELIGIBLE_RUNTIME',
  predictedMs: null,
  predictedCost: null,
  evidenceLevel: 'UNAVAILABLE',
};
const { recommendPriority } = recommendation;
const { mapForecastSetToRTO } = mapper;
const { forecastSetOpenApiSchema } = contract;

await test('compares the final Worker times and modeled costs without exposing internal calibration', () => {
  const adjusted = forecast(
    option('BALANCED', 3450, '0.000071902'),
    option('FASTEST', 3450, '0.000134317'),
    option('CHEAPEST', 3450, '0.000049458'),
  );
  for (const item of adjusted.alternatives) {
    item.evidenceLevel = 'LIMITED';
    item.uncertaintyNote = 'Local Worker estimate';
  }
  const input = { ...adjusted, workerCalibration: { ms: 3450 } };
  const copy = structuredClone(input);
  const response = mapForecastSetToRTO(input);
  assertResponse(forecastSetOpenApiSchema, response);
  assert.equal(response.recommended_priority, 'CHEAPEST');
  assert.equal(response.recommendation_reason, 'Lowest modeled cost at the same estimated time.');
  assert.equal(response.alternatives[0]?.uncertainty_note, 'Local Worker estimate');
  assert.deepEqual(
    response.alternatives.map((item) => item.priority),
    ['BALANCED', 'FASTEST', 'CHEAPEST'],
  );
  assert.ok(!Object.hasOwn(response, 'workerCalibration'));
  assert.deepEqual(input, copy);
});

await test('uses the quickest option at equal cost and ignores blocked alternatives', () => {
  const result = recommendPriority(
    forecast(blocked, fastest, { ...cheapest, predictedCost: fastest.predictedCost }),
    now,
  );
  assert.deepEqual(result, { priority: 'FASTEST', reason: 'Shortest estimated time at the same modeled cost.' });
  assert.equal(recommendPriority(forecast(blocked, { ...blocked, priority: 'FASTEST' }, cheapest), now), null);
});

await test('compares all fractional digits even above the safe integer range in nanounits', () => {
  const result = recommendPriority(
    forecast(
      option('BALANCED', 0, '9007199.254740992'),
      option('FASTEST', 1, '9007199.254740993'),
      option('CHEAPEST', 2, '10000000.000000000'),
    ),
    now,
  );
  assert.deepEqual(result, { priority: 'BALANCED', reason: 'Lowest modeled cost and shortest estimated time.' });
});

await test('does not break ties or decide a speed versus cost trade-off', () => {
  const mixed = forecast(balanced, fastest, cheapest);
  const response = mapForecastSetToRTO(mixed);
  assertResponse(forecastSetOpenApiSchema, response);
  assert.equal(response.recommended_priority, null);
  assert.equal(response.recommendation_reason, null);
  assert.equal(
    recommendPriority(
      forecast(balanced, { ...balanced, priority: 'FASTEST' }, option('CHEAPEST', 200, '0.200000000')),
      now,
    ),
    null,
  );
  assert.equal(
    recommendPriority(
      forecast(balanced, { ...balanced, priority: 'FASTEST' }, { ...balanced, priority: 'CHEAPEST' }),
      now,
    ),
    null,
  );
  assert.throws(() => assertResponse(forecastSetOpenApiSchema, { ...response, recommended_priority: 'FASTEST' }));
  assert.throws(() => assertResponse(forecastSetOpenApiSchema, { ...response, recommendation_reason: 'Unpaired' }));
});

await test('incomplete estimates never make another option win by default', () => {
  const best = option('FASTEST', 1, '0.000000000');
  assert.equal(recommendPriority(forecast(balanced, best, cheapest), now)?.priority, 'FASTEST');
  for (const incomplete of [
    { ...balanced, predictedCost: null },
    { ...balanced, predictedMs: null },
    { ...balanced, evidenceLevel: 'UNAVAILABLE' },
  ] satisfies ForecastAlternative[]) {
    assert.equal(recommendPriority(forecast(incomplete, best, cheapest), now), null);
  }
  assert.equal(recommendPriority(forecast(balanced, best), now), null);
  assert.equal(recommendPriority(forecast(balanced, best, balanced), now), null);
});

await test('only recommends within the forecast lifetime and uses the new model after a change', () => {
  const first = forecast(balanced, option('FASTEST', 1, '0.000000000'), cheapest);
  assert.equal(recommendPriority(first, now - 1), null);
  assert.equal(recommendPriority(first, now)?.priority, 'FASTEST');
  assert.equal(recommendPriority(first, Date.parse(first.expiresAt)), null);
  const updated = {
    ...first,
    id: randomUUID(),
    costModelId: randomUUID(),
    alternatives: [balanced, fastest, cheapest],
  };
  assert.equal(recommendPriority(updated, now), null);
});

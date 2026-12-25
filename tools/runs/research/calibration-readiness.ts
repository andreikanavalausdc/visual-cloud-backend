import { operation } from '../../../apps/runs/src/domain/run/contracts/operation.types';
import type { SelectionProfile } from '../../../apps/runs/src/domain/selection/contracts/selection.types';
import { predictRuntime } from '../../../apps/runs/src/domain/selection/services/runtime-predictor';
import type { Plan } from './study-protocol';

export function imageCalibrationReadiness(plan: Plan, profile: SelectionProfile) {
  const first = operation.parse(plan.operations[0]);
  return plan.fixtures.flatMap((fixture) => {
    if (fixture.split !== 'EVALUATION' || !('image' in fixture)) return [];
    const result = predictRuntime({
      definition: profile.definition,
      operation: first,
      inputBytes: fixture.inputBytes[0] ?? 0,
      image: fixture.image,
      priority: 'BALANCED',
    });
    return [
      {
        fixture: fixture.id,
        resize: result.failureCode ?? (result.isFallback ? 'FALLBACK' : 'MEASURED'),
        candidates: result.estimates.map((item) => ({
          environment: item.runtimeConfiguration.environment,
          eligible: item.eligible,
          evidence: item.evidenceLevel,
          sampleCount: item.sampleCount,
        })),
        export: 'Checked against the actual intermediate PNG at dispatch',
      },
    ];
  });
}

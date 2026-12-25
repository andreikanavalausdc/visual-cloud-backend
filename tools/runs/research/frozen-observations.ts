import { isDeepStrictEqual } from 'node:util';

import { assertImageCalibration } from './calibration-coverage';
import { calibrate } from './research-report';
import type { Trial } from './research-store';
import type { Plan } from './study-protocol';
import { sha256 } from './study-protocol';

type Calibration = ReturnType<typeof calibrate>;
type ObservationReferences = Record<string, { index: number; sha256: string }>;

export function pinCalibrationObservations(
  trials: Map<string, Trial>,
  calibration: Calibration,
): ObservationReferences {
  const keys = new Set(Object.values(calibration.sources).flatMap((group) => group.map((source) => source.requestKey)));
  const references: ObservationReferences = {};
  for (const key of keys) {
    const trial = trials.get(key);
    const observation = trial?.observations.at(-1);
    if (!trial || !observation) throw new Error('Missing calibration observation for ' + key);
    references[key] = { index: trial.observations.length - 1, sha256: sha256(JSON.stringify(observation)) };
  }
  return references;
}

function groups({ profile, sources }: Calibration) {
  return profile.definition.observations
    .map(({ id, ...sample }) => ({
      ...sample,
      sources: [...(sources[id] ?? [])].sort((a, b) => a.attemptId.localeCompare(b.attemptId)),
    }))
    .sort((a, b) => {
      const key = (item: typeof a) => [item.configurationId, item.operation.code, item.imageKey].join('/');
      return key(a).localeCompare(key(b));
    });
}

export function verifyFrozenObservations(
  plan: Plan,
  trials: Map<string, Trial>,
  calibration: Calibration & { sourceObservations?: ObservationReferences },
): void {
  const { sourceObservations } = calibration;
  if (!sourceObservations || Object.keys(sourceObservations).length !== 30) {
    throw new Error('Frozen image calibration requires 30 pinned source observations');
  }
  const pinned = new Map<string, Trial>();
  for (const [key, reference] of Object.entries(sourceObservations)) {
    const trial = trials.get(key);
    const observation = trial?.observations[reference.index];
    if (!trial || !observation || sha256(JSON.stringify(observation)) !== reference.sha256) {
      throw new Error('Frozen calibration source observation differs for ' + key);
    }
    pinned.set(key, { ...trial, observations: [observation] });
  }
  assertImageCalibration(plan, pinned, calibration);
  const recomputed = calibrate(plan, pinned);
  const expected = { ...recomputed.profile, definition: { ...recomputed.profile.definition, observations: [] } };
  const actual = { ...calibration.profile, definition: { ...calibration.profile.definition, observations: [] } };
  if (!isDeepStrictEqual(expected, actual) || !isDeepStrictEqual(groups(recomputed), groups(calibration))) {
    throw new Error('Frozen calibration groups or metrics differ from pinned observations');
  }
}

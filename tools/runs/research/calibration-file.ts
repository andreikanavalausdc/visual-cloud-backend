import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { assertImageCalibration } from './calibration-coverage';
import { imageCalibrationReadiness } from './calibration-readiness';
import { pinCalibrationObservations, verifyFrozenObservations } from './frozen-observations';
import { calibrate } from './research-report';
import { frozenCalibration, optionalDocument, readDocument, readTrials, writeDocument } from './research-store';
import { phase, phaseFile } from './run-study-phase';
import type { Plan } from './study-protocol';
import { imageProtocolVersion, sha256 } from './study-protocol';

export async function loadCalibration(directory: string, planSha256: string | null, plan?: Plan) {
  const calibration = await optionalDocument(directory, 'calibration.json', frozenCalibration);
  if (calibration && calibration.planSha256 !== planSha256) {
    throw new Error('Calibration does not match the frozen plan');
  }
  if (calibration && plan?.protocol === imageProtocolVersion) {
    const expected = (await readFile(join(directory, 'calibration.sha256'), 'utf8')).trim();
    if (expected !== sha256(await readFile(join(directory, 'calibration.json'))))
      throw new Error('Frozen calibration checksum mismatch');
    verifyFrozenObservations(plan, await readTrials(directory, plan), calibration);
  }
  return calibration;
}

export async function freezeCalibration(directory: string, plan: Plan, planSha256: string): Promise<void> {
  if (
    (await loadCalibration(directory, planSha256)) ||
    !(await readDocument(directory, phaseFile('CALIBRATION'), phase)).completed
  ) {
    throw new Error('Freezing requires a completed calibration phase and can be performed once');
  }
  const trials = await readTrials(directory, plan);
  const result = calibrate(plan, trials);
  const image = plan.protocol === imageProtocolVersion;
  if (image) assertImageCalibration(plan, trials, result);
  await writeDocument(directory, 'calibration.json', {
    ...result,
    frozenAt: new Date().toISOString(),
    planSha256,
    ...(image ? { sourceObservations: pinCalibrationObservations(trials, result) } : {}),
  });
  if (plan.protocol === imageProtocolVersion) {
    const checksum = sha256(await readFile(join(directory, 'calibration.json')));
    await writeFile(join(directory, 'calibration.sha256'), checksum + '\n', { flag: 'wx' });
    const readiness = imageCalibrationReadiness(plan, result.profile);
    await writeDocument(directory, 'calibration-readiness.json', { readiness });
    for (const entry of readiness) console.log(entry.fixture + ' Resize: ' + entry.resize);
  }
}

import { matchesExecutionRoute } from './attempt-evidence';
import { matchesImageLineage } from './image-lineage';
import type { Trial } from './research-store';
import type { Plan } from './study-protocol';
import { modeDefinition } from './study-protocol';

export function assertImageCalibration(
  plan: Plan,
  trials: Map<string, Trial>,
  calibration: {
    profile: Plan['automaticTemplate'];
    sources: Record<string, { requestKey: string; runId: string; attemptId: string }[]>;
  },
): void {
  const conditions = plan.conditions.filter((row) => row.split === 'CALIBRATION');
  const scheduled = plan.schedule.flatMap((cohort) => {
    const condition = conditions.find((item) => item.id === cohort.conditionId);
    return condition ? cohort.requestKeys.map((key) => ({ key, condition })) : [];
  });
  const keys = scheduled.map((item) => item.key);
  if (
    conditions.length !== 6 ||
    conditions.some((row) => row.exclusion) ||
    keys.length !== 30 ||
    new Set(keys).size !== 30
  ) {
    throw new Error('Image evaluation requires the six calibration conditions and 30 scheduled trials');
  }
  const sources = new Map(keys.map((key) => [key, new Set<string>()]));
  const attempts = new Set<string>();
  const runs = new Set<string>();
  const configurationByKey = new Map<string, string>();
  for (const { key, condition } of scheduled) {
    const trial = trials.get(key);
    const evidence = trial?.observations.at(-1);
    if (
      !evidence?.runId ||
      evidence.verification !== 'PASSED' ||
      !evidence.matchingConfiguration ||
      evidence.snapshot?.run.status !== 'SUCCEEDED' ||
      runs.has(evidence.runId)
    ) {
      throw new Error('Missing comparable calibration trial ' + key);
    }
    const { fixed } = modeDefinition[condition.mode];
    const profile = fixed && plan.fixedProfiles[`${fixed}_ONLY`];
    const runtime = profile ? profile.definition.runtimes[0] : undefined;
    const fixture = plan.fixtures.find((item) => item.id === condition.fixtureId);
    const input = evidence.nodes.find((node) => node.operation.code === 'resize')?.attempts[0]?.input;
    if (
      trial?.requestKey !== key ||
      trial.conditionId !== condition.id ||
      (trial.acceptedRunId !== null && trial.acceptedRunId !== evidence.runId) ||
      evidence.snapshot.run.id !== evidence.runId ||
      !profile ||
      profile.definition.runtimes.length !== 1 ||
      !runtime ||
      runtime.environment !== fixed ||
      evidence.snapshot.run.policy_version_id !== profile.definition.policy.id ||
      evidence.nodes.length !== plan.operations.length ||
      evidence.deliveries.length !== plan.operations.length ||
      !matchesExecutionRoute(evidence, profile, condition.mode) ||
      !fixture ||
      fixture.split !== 'CALIBRATION' ||
      fixture.volume !== condition.volume ||
      !('image' in fixture) ||
      !matchesImageLineage(evidence.snapshot, evidence.nodes, plan, fixture.uploadId) ||
      input?.width !== fixture.image.width ||
      input?.height !== fixture.image.height ||
      input?.image_format !== fixture.image.image_format ||
      input?.size_bytes !== fixture.inputBytes[0]
    ) {
      throw new Error('Calibration trial does not match the scheduled condition and execution evidence: ' + key);
    }
    configurationByKey.set(key, runtime.id);
    runs.add(evidence.runId);
  }
  const samples = calibration.profile.definition.observations;
  const runtimes = plan.automaticTemplate.definition.runtimes;
  const minimum = plan.automaticTemplate.definition.policy.minimumSamples;
  if (
    samples.length !== 9 ||
    Object.keys(calibration.sources).length !== 9 ||
    runtimes.some(
      (runtime) =>
        samples.filter((sample) => sample.configurationId === runtime.id && sample.operation.code === 'resize')
          .length !== 2 ||
        samples.filter((sample) => sample.configurationId === runtime.id && sample.operation.code === 'export')
          .length !== 1,
    )
  ) {
    throw new Error('Expected two Resize groups and one Export group per runtime configuration');
  }
  for (const sample of samples) {
    const group = calibration.sources[sample.id];
    const expected = sample.operation.code === 'resize' ? 5 : 10;
    if (!sample.imageKey || group?.length !== expected || sample.sampleCount !== expected || expected < minimum) {
      throw new Error(
        'Insufficient calibration measurements for ' + sample.configurationId + ' ' + sample.operation.code,
      );
    }
    for (const entry of group) {
      const evidence = trials.get(entry.requestKey)?.observations.at(-1);
      const kinds = sources.get(entry.requestKey);
      if (
        !kinds ||
        configurationByKey.get(entry.requestKey) !== sample.configurationId ||
        kinds.has(sample.operation.code) ||
        attempts.has(entry.attemptId) ||
        evidence?.runId !== entry.runId ||
        !evidence.nodes.some(
          (node) =>
            node.operation.code === sample.operation.code &&
            node.attempts.some(
              (attempt) => attempt.id === entry.attemptId && attempt.measurements?.processing_ms != null,
            ),
        )
      ) {
        throw new Error('Calibration provenance does not match trial ' + entry.requestKey);
      }
      kinds.add(sample.operation.code);
      attempts.add(entry.attemptId);
    }
  }
  if (attempts.size !== 60 || [...sources.values()].some((kinds) => kinds.size !== 2)) {
    throw new Error('Expected 60 calibration attempts with verified measurements');
  }
}

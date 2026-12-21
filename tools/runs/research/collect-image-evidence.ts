import { matchesImageLineage } from './image-lineage';
import type { ImageDefinition } from './image-protocol';
import { verifyImages } from './image-protocol';
import type { ResearchClient } from './research-client';
import type { Observation } from './research-store';
import type { Plan } from './study-protocol';

type Checks = NonNullable<Observation['imageChecks']>;

export function retainImageCheck(
  current: Checks['resize'],
  previous: Checks['resize'] | undefined,
  verified: Checks['resize'] | undefined,
) {
  if (current.sha256 === null) return previous?.sha256 ? previous : current;
  if (verified?.sha256 && current.sha256 !== verified.sha256) {
    return { ...current, passed: false, error: 'Downloaded bytes differ from the previously verified artifact' };
  }
  return current;
}

export async function collectImageEvidence(
  result: Observation,
  history: Observation[],
  plan: Plan,
  fixture: ImageDefinition & { uploadId: string },
  client: Pick<ResearchClient, 'download'>,
): Promise<void> {
  const snapshot = result.snapshot;
  if (!snapshot) throw new Error('Image verification requires a run snapshot');
  result.matchingConfiguration &&= matchesImageLineage(snapshot, result.nodes, plan, fixture.uploadId);

  const intermediate = snapshot.intermediate_files?.[0];
  const output = snapshot.results[0];
  const compatible = result.matchingConfiguration
    ? [...history]
        .reverse()
        .filter(
          (item) =>
            item.matchingConfiguration &&
            item.snapshot?.run.id === snapshot.run.id &&
            item.snapshot.intermediate_files?.[0]?.upload.id === intermediate?.upload.id &&
            item.snapshot.intermediate_files?.[0]?.source_attempt_id === intermediate?.source_attempt_id &&
            item.snapshot.results[0]?.upload.id === output?.upload.id &&
            item.snapshot.results[0]?.source_attempt_id === output?.source_attempt_id &&
            matchesImageLineage(item.snapshot, item.nodes, plan, fixture.uploadId),
        )
    : [];
  async function download(id: string | undefined) {
    if (!id) return { error: 'Expected artifact reference is missing' };
    try {
      return { bytes: await client.download(id) };
    } catch (error) {
      return { error: error instanceof Error ? error.message : 'Image download failed' };
    }
  }

  const [png, jpeg] = await Promise.all([download(intermediate?.upload.id), download(output?.upload.id)]);
  const fresh = await verifyImages(fixture, png, jpeg);
  const checks = { ...fresh };
  for (const stage of ['resize', 'export'] satisfies (keyof Checks)[]) {
    const current = fresh[stage];
    const previous = compatible.find((item) => item.imageChecks?.[stage].sha256)?.imageChecks?.[stage];
    const verified = compatible.find((item) => item.imageChecks?.[stage].passed)?.imageChecks?.[stage];
    const check = retainImageCheck(current, previous, verified);
    checks[stage] = check;
    if (current.sha256 === null) {
      const suffix = check === current ? '' : ' (kept previous verification)';
      result.errors.push(stage + ': ' + (current.error ?? 'Artifact unavailable') + suffix);
    } else if (!check.passed) {
      result.errors.push(stage + ': ' + (check.error ?? 'Artifact failed verification'));
    }
  }

  result.imageChecks = checks;
  result.outputSha256 = checks.export.sha256;
  const artifacts = Object.values(checks);
  if (!result.matchingConfiguration || artifacts.some((check) => check.sha256 !== null && !check.passed)) {
    result.verification = 'MISMATCH';
    if (!result.matchingConfiguration)
      result.errors.push('Frozen graph, artifact lineage or configuration did not match');
  } else result.verification = artifacts.every((check) => check.passed) ? 'PASSED' : 'UNVERIFIED';
}

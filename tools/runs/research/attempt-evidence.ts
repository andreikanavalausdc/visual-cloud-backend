import type { SelectionProfile } from '../../../apps/runs/src/domain/selection/contracts/selection.types';
import type { Observation } from './research-store';
import type { Mode } from './study-protocol';
import { modeDefinition } from './study-protocol';

export function matchesExecutionRoute(
  evidence: Pick<Observation, 'nodes' | 'deliveries'>,
  profile: SelectionProfile,
  mode: Mode,
): boolean {
  const claimed = new Map(evidence.deliveries.map((item) => [item.attemptId, item]));
  if (claimed.size !== evidence.deliveries.length) return false;
  const { fixed } = modeDefinition[mode];
  const { runtimes, policy } = profile.definition;
  return evidence.nodes.every((node) => {
    const attempt = node.attempts[0];
    const decision = node.decisions.find((item) => item.id === attempt?.selection_decision_id);
    const selected = decision?.candidates.find(
      (item) => item.id === decision.selected_candidate_id,
    )?.runtime_configuration;
    const delivery = attempt && claimed.get(attempt.id);
    return (
      decision?.policy_version.id === policy.id &&
      selected !== undefined &&
      runtimes.some(({ id, environment }) => selected.id === id && selected.environment === environment) &&
      delivery?.claimedAt != null &&
      delivery.environment === selected.environment &&
      (fixed === null || delivery.environment === fixed)
    );
  });
}

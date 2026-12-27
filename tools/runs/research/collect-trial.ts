import { setTimeout } from 'node:timers/promises';

import type { EntityManager } from 'typeorm';

import type { SelectionProfile } from '../../../apps/runs/src/domain/selection/contracts/selection.types';
import { matchesExecutionRoute } from './attempt-evidence';
import { collectImageEvidence } from './collect-image-evidence';
import type { ResearchClient, RunEvidence } from './research-client';
import type { Observation, Trial } from './research-store';
import { findRun, readDeliveries } from './research-store';
import type { Condition, Fixture, Plan } from './study-protocol';
import { modeDefinition, sha256 } from './study-protocol';

interface CollectTrialParams {
  plan: Plan;
  condition: Condition;
  fixture: Fixture;
  profile: SelectionProfile;
  manager: EntityManager;
  client: ResearchClient;
  trial: Trial;
  wait: boolean;
}

export function isTerminal(snapshot: RunEvidence | null): boolean {
  return (
    snapshot?.run.status === 'SUCCEEDED' || snapshot?.run.status === 'FAILED' || snapshot?.run.status === 'CANCELLED'
  );
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Unexpected research error';
}

export async function collectTrial(params: CollectTrialParams, errors: string[] = []): Promise<Observation> {
  const { plan, condition, fixture, profile, manager, client, trial } = params;
  const previous = trial.observations.at(-1);
  const result: Observation = {
    collectedAt: new Date().toISOString(),
    runId: previous?.runId ?? trial.acceptedRunId,
    snapshot: previous?.snapshot ?? null,
    nodes: previous?.nodes ?? [],
    deliveries: previous?.deliveries ?? [],
    matchingConfiguration: previous?.matchingConfiguration ?? false,
    verification: previous?.verification ?? 'UNVERIFIED',
    imageChecks: previous?.imageChecks,
    outputSha256: previous?.outputSha256 ?? null,
    errors,
  };
  const deadline = Date.now() + (params.wait ? plan.timing.terminalTimeoutMs : 0);
  const { priority } = modeDefinition[condition.mode];
  try {
    const stored = await findRun(manager, plan, trial.requestKey);
    if (!stored) {
      errors.push('Runs database has no accepted run for this request key');
      return result;
    }
    result.runId = stored.id;
    const matchingRun =
      (trial.acceptedRunId ?? previous?.runId ?? stored.id) === stored.id &&
      stored.selectionProfileId === profile.id &&
      stored.stateMachineArn === plan.stateMachineArn &&
      stored.inputUploadId === fixture.uploadId &&
      stored.priority === priority;
    if (!matchingRun) {
      result.matchingConfiguration = false;
      errors.push('Run does not match the frozen profile, deployment, input or priority');
    }
    let snapshot = await client.snapshot(stored.id);
    while (!isTerminal(snapshot) && Date.now() < deadline) {
      await setTimeout(1_000);
      snapshot = await client.snapshot(stored.id);
    }
    if (params.wait && !isTerminal(snapshot)) {
      errors.push('Run did not reach a terminal state within the protocol deadline');
    }

    const { policy, costModel } = profile.definition;
    const model = snapshot.measurements?.cost_model;
    const matchingCost = model
      ? model.id === costModel.id && model.version === costModel.version && model.currency === costModel.currency
      : snapshot.measurements?.modeled_cost == null;
    const matchingSnapshot =
      snapshot.run.id === stored.id && snapshot.run.policy_version_id === policy.id && matchingCost;
    if (!matchingSnapshot) {
      result.matchingConfiguration = false;
      errors.push('Run snapshot does not match the expected run, policy or cost model');
    }

    // Keep the last complete observation if collecting the new one is interrupted.
    const deliveries = await readDeliveries(manager, stored.id);
    result.snapshot = snapshot;
    result.deliveries = deliveries;
    const nodes = await Promise.allSettled(result.snapshot.nodes.map(({ node_id }) => client.node(stored.id, node_id)));
    const nodeEvidence = new Map(result.nodes.map((node) => [node.node_id, node]));
    for (const node of nodes) {
      if (node.status === 'fulfilled') {
        nodeEvidence.set(node.value.node_id, node.value);
      } else {
        errors.push(errorMessage(node.reason));
      }
    }
    result.nodes = [...nodeEvidence.values()];
    if (result.snapshot.run.status === 'SUCCEEDED') {
      result.matchingConfiguration =
        matchingRun &&
        matchingSnapshot &&
        result.nodes.length === plan.operations.length &&
        matchesExecutionRoute(result, profile, condition.mode);
      if ('image' in fixture) {
        await collectImageEvidence(result, trial.observations, plan, fixture, client);
        return result;
      }
      if (!result.matchingConfiguration) {
        errors.push('Selection, claim or cost-model evidence does not establish a comparable run');
      }
      const [output] = result.snapshot.results;
      if (result.snapshot.results.length !== 1 || !output) {
        result.verification = 'MISMATCH';
        errors.push('Successful workflow did not expose exactly one output');
      } else if (previous?.snapshot?.results[0]?.upload.id !== output.upload.id || !previous.outputSha256) {
        result.verification = 'UNVERIFIED';
        result.outputSha256 = null;
        result.imageChecks = undefined;
        const bytes = await client.download(output.upload.id);
        result.verification = sha256(bytes) === fixture.expectedSha256 ? 'PASSED' : 'MISMATCH';
        result.outputSha256 = sha256(bytes);
        if (result.verification === 'MISMATCH') errors.push('Output differs from the frozen reference');
      }
    } else {
      result.matchingConfiguration = matchingRun && matchingSnapshot;
    }
  } catch (error) {
    errors.push(errorMessage(error));
  } finally {
    result.collectedAt = new Date().toISOString();
  }
  return result;
}

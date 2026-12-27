import { randomUUID } from 'node:crypto';

import type { SelectionProfile } from '../../../apps/runs/src/domain/selection/contracts/selection.types';
import { formatCost } from '../../../apps/runs/src/domain/selection/helpers/format-cost.helper';
import {
  imageSampleKey,
  matchesImageOutput,
} from '../../../apps/runs/src/domain/selection/helpers/image-workload.helper';
import type { ForecastArchiveAudit } from './forecast-archive';
import { imageEvaluation } from './image-evaluation';
import type { Observation, Trial } from './research-store';
import type { Cohort, Condition, Plan } from './study-protocol';
import { imageProtocolVersion } from './study-protocol';

function median(values: number[]): number | null {
  const ordered = [...values].sort((left, right) => left - right);
  const middle = Math.floor(ordered.length / 2);
  const upper = ordered[middle];
  const lower = ordered[middle - 1];
  return upper === undefined ? null : ordered.length % 2 === 0 && lower !== undefined ? (lower + upper) / 2 : upper;
}

function meanCost(costs: string[]): string | null {
  if (costs.length === 0) {
    return null;
  }
  const sum = costs.reduce((total, cost) => total + BigInt(cost.replace('.', '')), 0n);
  const count = BigInt(costs.length);
  return formatCost((sum + count / 2n) / count);
}

function isComparable(observation: Observation): boolean {
  return (
    observation.snapshot?.run.status === 'SUCCEEDED' &&
    observation.verification === 'PASSED' &&
    observation.matchingConfiguration
  );
}

function plannedKeys(plan: Plan, conditionId: string): string[] {
  return plan.schedule.filter((item) => item.conditionId === conditionId).flatMap((item) => item.requestKeys);
}

function acceptedRunId(trial: Trial | undefined): string | null {
  return trial?.acceptedRunId ?? trial?.observations.at(-1)?.runId ?? null;
}

function incompleteGroups(cohorts: Cohort[], trials: Map<string, Trial>) {
  return cohorts.flatMap(({ requestKeys }, index) => {
    if (!requestKeys.some((key) => trials.has(key))) {
      return [];
    }
    const missingSubmissions = requestKeys.flatMap((requestKey) => {
      const trial = trials.get(requestKey);
      if (acceptedRunId(trial)) {
        return [];
      }
      return [
        {
          requestKey,
          reason: trial?.stoppedSubmission ?? (trial ? 'ACCEPTANCE_UNCONFIRMED' : 'NOT_RECORDED'),
          errors: [...new Set(trial?.observations.flatMap(({ errors }) => errors))],
          evidence: trial ? 'trials/' + requestKey + '.json' : null,
        },
      ];
    });
    return missingSubmissions.length === 0
      ? []
      : [
          {
            groupNumber: index + 1,
            requestKeys,
            acceptedRuns: requestKeys.length - missingSubmissions.length,
            missingSubmissions,
          },
        ];
  });
}

function summarize(plan: Plan, condition: Condition, trials: Map<string, Trial>) {
  const cohorts = plan.schedule.filter(({ conditionId }) => conditionId === condition.id);
  const keys = cohorts.flatMap(({ requestKeys }) => requestKeys);
  const incomplete = condition.arrival === 'GROUPED' ? incompleteGroups(cohorts, trials) : [];
  const excludedKeys = new Set(incomplete.flatMap(({ requestKeys }) => requestKeys));
  const attempted = keys.flatMap((key) => {
    const trial = trials.get(key);
    return trial ? [trial] : [];
  });
  const observations = attempted.flatMap((trial) => trial.observations.slice(-1));
  const comparable = attempted
    .filter(({ requestKey }) => !excludedKeys.has(requestKey))
    .flatMap((trial) => trial.observations.slice(-1))
    .filter(isComparable);
  const times = comparable.flatMap(({ snapshot }) => snapshot?.measurements?.end_to_end_ms ?? []);
  const costs = comparable.flatMap(({ snapshot }) => snapshot?.measurements?.modeled_cost ?? []);
  const succeeded = observations.filter(({ snapshot }) => snapshot?.run.status === 'SUCCEEDED').length;
  const failed = observations.filter(({ snapshot }) => snapshot?.run.status === 'FAILED').length;
  const cancelled = observations.filter(({ snapshot }) => snapshot?.run.status === 'CANCELLED').length;
  return {
    ...condition,
    availability: condition.exclusion ? 'INELIGIBLE' : attempted.length ? 'STARTED' : 'NOT_STARTED',
    plannedTrials: keys.length,
    trialsTotal: attempted.length,
    succeeded,
    failed,
    cancelled,
    unfinished: attempted.length - succeeded - failed - cancelled,
    withoutRun: attempted.filter((trial) => acceptedRunId(trial) === null).length,
    interruptedGroupSubmissions: attempted.filter(({ stoppedSubmission }) => stoppedSubmission === 'INTERRUPTED_GROUP')
      .length,
    incompleteGroups: incomplete,
    verifiedCorrect: observations.filter(({ verification }) => verification === 'PASSED').length,
    mismatched: observations.filter(({ verification }) => verification === 'MISMATCH').length,
    unverified: attempted.length - observations.filter(({ verification }) => verification !== 'UNVERIFIED').length,
    comparable: comparable.length,
    missingTime:
      attempted.length - observations.filter(({ snapshot }) => snapshot?.measurements?.end_to_end_ms != null).length,
    missingCost:
      attempted.length - observations.filter(({ snapshot }) => snapshot?.measurements?.modeled_cost != null).length,
    timeSampleCount: times.length,
    costSampleCount: costs.length,
    medianEndToEndMs: median(times),
    meanModeledCost: meanCost(costs),
    fallbackRuns: observations.filter(
      (observation) =>
        isComparable(observation) &&
        observation.nodes.some(({ decisions }) => decisions.some(({ is_fallback }) => is_fallback)),
    ).length,
    trials: attempted.map((trial) => ({
      requestKey: trial.requestKey,
      runId: acceptedRunId(trial),
      evidence: 'trials/' + trial.requestKey + '.json',
    })),
  };
}

export function buildReport(
  plan: Plan,
  trials: Map<string, Trial>,
  automaticProfile: SelectionProfile | null,
  forecastArchive?: ForecastArchiveAudit,
) {
  const costModel = plan.automaticTemplate.definition.costModel;
  const evaluation = plan.conditions
    .filter((item) => item.split === 'EVALUATION')
    .map((item) => summarize(plan, item, trials));
  const calibration = plan.conditions
    .filter((item) => item.split === 'CALIBRATION')
    .map((item) => summarize(plan, item, trials));
  return {
    planId: plan.id,
    protocol: plan.protocol,
    deployment: plan.deployment,
    workflowVersionId: plan.workflowVersionId,
    fixtures: plan.fixtures,
    costModel,
    automaticPolicy: automaticProfile?.definition.policy ?? null,
    runtimeConfigurations: plan.automaticTemplate.definition.runtimes,
    coverage: {
      planned: evaluation.length,
      excluded: evaluation.filter(({ exclusion }) => exclusion !== null).length,
      withTrialRecords: evaluation.filter(({ trialsTotal }) => trialsTotal > 0).length,
      notStarted: evaluation.filter(({ availability }) => availability === 'NOT_STARTED').length,
      withTerminalOutcomes: evaluation.filter(({ succeeded, failed, cancelled }) => succeeded + failed + cancelled > 0)
        .length,
    },
    evaluation,
    calibration,
    ...(plan.protocol === imageProtocolVersion
      ? { imageEvaluation: imageEvaluation(plan, trials), forecastArchive }
      : {}),
  };
}

type Report = ReturnType<typeof buildReport>;

export function renderReport(report: Report): string {
  const { coverage } = report;
  const sections = [
    report.protocol === 'BE-11-CSV-v1' ? '# BE-11 CSV runtime comparison' : '# BE-12 image runtime comparison',
    '',
    `Plan ${report.planId} · ${report.protocol} · ${report.deployment.dataOrigin}`,
    '',
    `Evaluation conditions: ${coverage.planned} planned, ${coverage.withTerminalOutcomes} with terminal outcomes, ${coverage.excluded} excluded, ${coverage.notStarted} pending.`,
    '',
    `Modeled cost in ${report.costModel.currency}, model version ${report.costModel.version}. ${report.costModel.accountingScope}`,
    '',
    'Duration is measured from acceptance to completion. The median and mean use correctly verified runs with the frozen configuration. For grouped arrivals, every planned submission in the group must have been accepted by Runs. Each metric shows its own sample count. See the [plan](plan.json) and [trial links and counters](report.json).',
  ];
  if (report.forecastArchive) {
    const missing = report.forecastArchive.forecasts.filter((row) => row.status !== 'VERIFIED');
    sections.push(
      '',
      '## Archived forecasts',
      '',
      missing.length
        ? 'Incomplete forecast archive. ' + missing.length + ' referenced forecasts are missing or invalid.'
        : 'All ' + report.forecastArchive.forecasts.length + ' forecast references were verified.',
      ...missing.map((row) => '- ' + row.requestKey + ' — ' + row.error),
    );
  }
  if (report.imageEvaluation) {
    const summary = report.imageEvaluation;
    sections.push(
      '',
      '## Completeness and time / cost thresholds',
      '',
      summary.scope,
      '',
      summary.completeConditions +
        ' of 24 image conditions have all required measurements. ' +
        summary.passingImageWorkloadsV2 +
        ' of 4 image workloads pass both v2 thresholds. The combined BA denominator is 8 workloads.',
      '',
      '| Size | Arrival | Time ratio | v2 cost ratio | Both at most 1.20 |',
      '| --- | --- | ---: | ---: | --- |',
      ...summary.workloads.map(
        ({ volume, arrival, comparison }) =>
          '| ' +
          [
            volume,
            arrival,
            comparison?.timeRatio.toFixed(5) ?? '—',
            comparison?.costRatio.toFixed(5) ?? '—',
            comparison ? (comparison.withinThresholdsV2 ? 'Yes' : 'No') : 'Incomplete or unavailable',
          ].join(' | ') +
          ' |',
      ),
      '',
      'The JSON report includes minimum and maximum observations, sample counts and automatic fallback counts.',
    );
  }
  for (const [title, rows] of [
    ['Evaluation', report.evaluation],
    ['Calibration', report.calibration],
  ] satisfies [string, Report['evaluation']][]) {
    sections.push(
      '',
      '## ' + title,
      '',
      '| Volume | Arrival | Mode | Trials / planned | Correct | Failed | Cancelled | Unfinished | Median ms (n) | Mean cost (n) | Fallback runs | Status |',
      '| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |',
      ...rows.map(
        (row) =>
          `| ${row.volume} | ${row.arrival} | ${row.mode} | ${row.trialsTotal} / ${row.plannedTrials} | ${row.verifiedCorrect} | ${row.failed} | ${row.cancelled} | ${row.unfinished} | ${row.medianEndToEndMs ?? '—'} (${row.timeSampleCount}) | ${row.meanModeledCost ?? '—'} (${row.costSampleCount}) | ${row.fallbackRuns} | ${row.exclusion ?? row.availability} |`,
      ),
    );
  }
  const exclusions = report.evaluation.flatMap((row) =>
    row.incompleteGroups.map(({ groupNumber, requestKeys, acceptedRuns, missingSubmissions }) => {
      const reasons = missingSubmissions.map(({ reason, evidence }) => {
        const label = reason.replaceAll('_', ' ').toLowerCase();
        return evidence ? `[${label}](${evidence})` : label;
      });
      return `- ${row.volume} / ${row.mode}, group ${groupNumber}. Runs accepted ${acceptedRuns} of ${requestKeys.length} planned submissions. Reasons for missing submissions include ${reasons.join(', ')}.`;
    }),
  );
  if (exclusions.length > 0) {
    sections.push('', '## Incomplete grouped arrivals', '', ...exclusions);
  }
  return sections.join('\n') + '\n';
}

export function calibrate(
  plan: Plan,
  trials: Map<string, Trial>,
): {
  profile: SelectionProfile;
  sources: Record<string, { runId: string; attemptId: string; requestKey: string }[]>;
} {
  type Sample = SelectionProfile['definition']['observations'][number];
  type Source = { runId: string; attemptId: string; requestKey: string };
  const groups = new Map<
    string,
    {
      fields: Pick<Sample, 'configurationId' | 'operation' | 'imageKey' | 'minBytes' | 'maxBytes'>;
      durations: { processingMs: number; endToEndMs: number; source: Source }[];
    }
  >();
  for (const condition of plan.conditions.filter(({ split }) => split === 'CALIBRATION')) {
    for (const requestKey of plannedKeys(plan, condition.id)) {
      const evidence = trials.get(requestKey)?.observations.at(-1);
      if (!evidence?.runId || !isComparable(evidence)) {
        continue;
      }
      for (const node of evidence.nodes) {
        for (const attempt of node.attempts) {
          const { finished_at: finishedAt, measurements, input } = attempt;
          const processingMs = measurements?.processing_ms;
          const decision = node.decisions.find(({ id }) => id === attempt.selection_decision_id);
          const selected = decision?.candidates.find(({ id }) => id === decision.selected_candidate_id);
          if (attempt.status !== 'SUCCEEDED' || !selected || !finishedAt || processingMs == null) {
            continue;
          }
          const endToEndMs = Date.parse(finishedAt) - Date.parse(attempt.queued_at);
          if (endToEndMs < processingMs) {
            continue;
          }
          const { code, version } = node.operation;
          const configurationId = selected.runtime_configuration.id;
          const bytes = input.size_bytes;
          let imageKey: string | undefined;
          if (node.operation.input_kind === 'IMAGE') {
            const { width, height, image_format } = input;
            if (!width || !height || !image_format) continue;
            const source = { width, height, image_format };
            if (!attempt.output || !matchesImageOutput(source, node.operation, attempt.output)) continue;
            imageKey = imageSampleKey(source, node.operation);
          }
          const key = [configurationId, node.operation.input_kind ?? 'CSV', code, version, imageKey ?? bytes].join('/');
          const group = groups.get(key) ?? {
            fields: {
              configurationId,
              operation: { code, version, ...(imageKey ? { input_kind: node.operation.input_kind } : {}) },
              imageKey,
              minBytes: bytes,
              maxBytes: bytes,
            },
            durations: [],
          };
          group.fields.minBytes = Math.min(group.fields.minBytes, bytes);
          group.fields.maxBytes = Math.max(group.fields.maxBytes, bytes);
          group.durations.push({
            processingMs,
            endToEndMs,
            source: { runId: evidence.runId, attemptId: attempt.id, requestKey },
          });
          groups.set(key, group);
        }
      }
    }
  }
  const observations: Sample[] = [];
  const sources: Record<string, Source[]> = {};
  for (const { fields, durations } of groups.values()) {
    const id = randomUUID();
    observations.push({
      id,
      ...fields,
      sampleCount: durations.length,
      medianProcessingMs: Math.max(1, Math.ceil(median(durations.map(({ processingMs }) => processingMs)) ?? 0)),
      medianEndToEndMs: Math.max(1, Math.ceil(median(durations.map(({ endToEndMs }) => endToEndMs)) ?? 0)),
    });
    sources[id] = durations.map(({ source }) => source);
  }
  return {
    profile: { ...plan.automaticTemplate, definition: { ...plan.automaticTemplate.definition, observations } },
    sources,
  };
}

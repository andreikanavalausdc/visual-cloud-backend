import type { ForecastParams, ForecastSet, SelectionProfile } from '../contracts/selection.types';
import { benchmarks } from './csv-benchmarks';
import { formatCost } from './format-cost.helper';

type Key = keyof typeof benchmarks;
type Option = (typeof benchmarks.validate)[number]['options'][number];
type Priority = ForecastSet['alternatives'][number]['priority'];

export const simulationCostModelId = 'dc8af535-8d15-47bf-8693-9c1007f493bf';

// Calibrated against the local profile from the image-execution migration only.
export function supportsCsvEstimate(profile: SelectionProfile, params: ForecastParams, model: ForecastSet): boolean {
  return (
    profile.id === '35411811-306b-43d2-be26-cb97f2649a04' &&
    params.input.media_kind === 'CSV' &&
    params.steps.length > 0 &&
    model.alternatives.every((a) => a.launchAllowed)
  );
}

function interpolate(key: Key, size: number) {
  const anchors = benchmarks[key];
  const i = anchors.findIndex((row) => row.bytes >= size);
  if (i < 0) return null;
  const hi = anchors[i];
  const lo = anchors[Math.max(0, i - 1)];
  if (!hi || !lo || size < lo.bytes) return null;
  const ratio = hi === lo ? 0 : (size - lo.bytes) / (hi.bytes - lo.bytes);
  const mix = (a: number, b: number) => (size === hi.bytes ? b : a + ratio * (b - a));
  const options = hi.options.map((o, j) => {
    const p = lo.options[j];
    if (!p || p.runtime !== o.runtime) throw new Error('CSV benchmark order mismatch');
    return { runtime: o.runtime, ms: mix(p.ms, o.ms), nano: mix(p.nano, o.nano) };
  });
  return { out: Math.round(mix(lo.out, hi.out)), options };
}

// Same relative time and cost scoring as the selector. No change to dispatch.
function pick(options: Option[], priority: Priority, weight: number): Option {
  const fastest = Math.min(...options.map((x) => x.ms));
  const cheapest = Math.min(...options.map((x) => x.nano));
  const score = (x: Option) =>
    priority === 'FASTEST'
      ? x.ms
      : priority === 'CHEAPEST'
        ? x.nano
        : (weight * x.ms) / fastest + ((1 - weight) * x.nano) / cheapest;
  const [winner] = [...options].sort((a, b) => score(a) - score(b) || a.ms - b.ms || a.nano - b.nano);
  if (!winner) throw new Error('Empty CSV benchmark');
  return winner;
}

export function compareCsv(profile: SelectionProfile, params: ForecastParams, base: ForecastSet): ForecastSet {
  if (!supportsCsvEstimate(profile, params, base)) return base;
  let bytes = params.input.size_bytes;
  const blocks: Option[][] = [];
  for (const { operation: op } of params.steps) {
    if (op.input_kind === 'IMAGE' || op.version !== 1) return base;
    let key: Key;
    if (op.code === 'filter') {
      if (op.parameters.operator === 'EQ') key = 'filter_EQ';
      else if (op.parameters.operator === 'GT') key = 'filter_GT';
      else return base;
    } else key = op.code;
    const block = interpolate(key, bytes);
    if (!block) return base; // Never extrapolate, or add synthetic rates to measured data.
    blocks.push(block.options);
    bytes = block.out;
  }
  return {
    ...base,
    policyVersionId: '4a94b4a7-719d-43e9-907b-897c95ed41e2',
    costModelId: simulationCostModelId,
    rateDate: '2026-12-26',
    accountingScope:
      'CSV simulation · Actual runs use the local Worker. EC2 cost assumes 20 benchmark runs/min ' +
      '(21.1% busy). Compute only, before tax.',
    alternatives: base.alternatives.map((a): ForecastSet['alternatives'][number] => {
      const path = blocks.map((options) => pick(options, a.priority, profile.definition.policy.balancedTimeWeight));
      const names: Record<string, string> = { WORKER: 'Worker', LAMBDA: 'Lambda', FARGATE: 'Fargate' };
      const groups: { name: string; count: number }[] = [];
      for (const option of path) {
        const name = names[option.runtime] ?? option.runtime;
        const last = groups.at(-1);
        if (last && last.name === name) last.count++;
        else groups.push({ name, count: 1 });
      }
      const route = groups.map((g) => g.name + (g.count > 1 ? ' ×' + g.count : '')).join(' → ');
      return {
        ...a,
        predictedMs: Math.round(path.reduce((s, o) => s + o.ms, 0)),
        predictedCost: formatCost(BigInt(Math.round(path.reduce((s, o) => s + o.nano, 0)))),
        evidenceLevel: 'LIMITED',
        uncertaintyNote:
          'Simulated path · ' +
          route +
          '. Five samples per point. Estimated file sizes. Excludes retries and orchestration.',
      };
    }),
  };
}

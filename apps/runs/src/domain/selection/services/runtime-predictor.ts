import type { Operation } from '../../run/contracts/run.types';
import type {
  DecisionCandidate,
  ForecastAlternative,
  RunPriority,
  SelectionProfile,
} from '../contracts/selection.types';

type Definition = SelectionProfile['definition'];
type Runtime = Definition['runtimes'][number];

interface PredictRuntimeParams {
  definition: Definition;
  operation: Operation;
  inputBytes: number;
  priority: RunPriority;
}

type Estimate = Omit<DecisionCandidate, 'id' | 'predictedCost'> & {
  costNano: bigint | null;
};
type RankedEstimate = Estimate & { predictedMs: number; costNano: bigint };

export interface RuntimePrediction {
  estimates: Estimate[];
  selected: RankedEstimate | null;
  isFallback: boolean;
  explanation: string;
  failureCode: ForecastAlternative['blockingReason'];
}

function isRankable(estimate: Estimate): estimate is RankedEstimate {
  return estimate.eligible && estimate.predictedMs !== null && estimate.costNano !== null;
}

function supportsOperation(runtime: Runtime, operation: Operation): boolean {
  return runtime.operations.some((item) => item.code === operation.code && item.version === operation.version);
}

function modeledMsPerByte(definition: Definition, runtime: Runtime, operation: Operation): number {
  const { policy } = definition;
  return (
    (policy.referenceMs / policy.referenceBytes) * policy.operationFactors[operation.code] * runtime.processingFactor
  );
}

export function formatCost(nano: bigint): string {
  const scale = 1_000_000_000n;
  return (nano / scale).toString() + '.' + (nano % scale).toString().padStart(9, '0');
}

function estimateRuntime(definition: Definition, runtime: Runtime, operation: Operation, inputBytes: number): Estimate {
  const { policy } = definition;
  const runtimeConfiguration: DecisionCandidate['runtimeConfiguration'] = {
    id: runtime.id,
    version: runtime.version,
    environment: runtime.environment,
    region: runtime.region,
    executionModel: runtime.executionModel,
    cpuUnits: runtime.cpuUnits,
    memoryMib: runtime.memoryMib,
  };
  const matching = definition.observations
    .filter(
      (sample) =>
        sample.configurationId === runtime.id &&
        sample.operation.code === operation.code &&
        sample.operation.version === operation.version &&
        sample.minBytes <= inputBytes &&
        inputBytes <= sample.maxBytes,
    )
    .sort((left, right) => right.sampleCount - left.sampleCount || left.id.localeCompare(right.id))[0];
  const measured = matching !== undefined && matching.sampleCount >= policy.minimumSamples;
  const modeledMs = inputBytes * modeledMsPerByte(definition, runtime, operation);
  const processingMs = measured ? matching.medianProcessingMs : Math.max(1, Math.ceil(modeledMs));
  const predictedMs = measured ? matching.medianEndToEndMs : processingMs + runtime.overheadMs;
  let exclusionReason: DecisionCandidate['exclusionReason'] = null;
  if (!supportsOperation(runtime, operation)) {
    exclusionReason = 'OPERATION_UNSUPPORTED';
  } else if (inputBytes > runtime.maxInputBytes) {
    exclusionReason = 'INPUT_TOO_LARGE';
  } else if (processingMs > runtime.timeoutMs) {
    exclusionReason = 'TIMEOUT_EXCEEDED';
  }

  if (exclusionReason !== null || !Number.isSafeInteger(predictedMs)) {
    return {
      runtimeConfiguration,
      eligible: exclusionReason === null,
      exclusionReason,
      predictedMs: null,
      costNano: null,
      evidenceLevel: 'UNAVAILABLE',
      uncertaintyNote: null,
      observationId: matching?.id ?? null,
      sampleCount: matching?.sampleCount ?? 0,
    };
  }
  const allocatedNano =
    BigInt(processingMs) *
    (BigInt(runtime.cpuUnits ?? 0) * BigInt(runtime.cpuSecondNano) +
      BigInt(runtime.memoryMib) * BigInt(runtime.memoryGibSecondNano));
  const denominator = 1_024_000n;
  const costNano = (allocatedNano + denominator / 2n) / denominator + BigInt(runtime.requestNano);
  return {
    runtimeConfiguration,
    eligible: true,
    exclusionReason: null,
    predictedMs,
    costNano,
    evidenceLevel: measured ? 'MEASURED' : 'LIMITED',
    uncertaintyNote: measured ? null : 'Insufficient comparable observations. Duration and cost are approximate.',
    observationId: matching?.id ?? null,
    sampleCount: matching?.sampleCount ?? 0,
  };
}

function compareCost(left: RankedEstimate, right: RankedEstimate): number {
  return left.costNano < right.costNano ? -1 : Number(left.costNano > right.costNano);
}

export function predictRuntime(params: PredictRuntimeParams): RuntimePrediction {
  const { definition, operation, inputBytes, priority } = params;
  const estimates = definition.runtimes.map((runtime) => estimateRuntime(definition, runtime, operation, inputBytes));
  const eligible = estimates.filter((estimate) => estimate.eligible);
  const ranked = eligible.filter(isRankable);
  const complete =
    ranked.length === eligible.length && ranked.every((estimate) => estimate.evidenceLevel === 'MEASURED');
  if (!complete) {
    for (const environment of definition.policy.fallbackOrder) {
      const options = ranked.filter((estimate) => estimate.runtimeConfiguration.environment === environment);
      const selected = options.sort((left, right) =>
        left.runtimeConfiguration.id.localeCompare(right.runtimeConfiguration.id),
      )[0];
      if (selected) {
        return {
          estimates,
          selected,
          isFallback: true,
          explanation: 'Comparable observations are incomplete. Used the configured fallback order.',
          failureCode: null,
        };
      }
    }
  } else if (ranked.length > 0) {
    const timeBase = Math.min(...ranked.map((estimate) => estimate.predictedMs));
    const positiveCosts = ranked.map((estimate) => Number(estimate.costNano)).filter((cost) => cost > 0);
    const costScale = positiveCosts.length > 0 ? Math.min(...positiveCosts) : 1;
    const timeWeight = definition.policy.balancedTimeWeight;
    const score = (estimate: RankedEstimate): number =>
      timeWeight * (estimate.predictedMs / timeBase) + (1 - timeWeight) * (Number(estimate.costNano) / costScale);
    const selected = ranked.sort((left, right) => {
      const time = left.predictedMs - right.predictedMs;
      const cost = compareCost(left, right);
      const order =
        priority === 'FASTEST'
          ? time || cost
          : priority === 'CHEAPEST'
            ? cost || time
            : score(left) - score(right) || time || cost;
      return order || left.runtimeConfiguration.id.localeCompare(right.runtimeConfiguration.id);
    })[0];
    if (selected) {
      return {
        estimates,
        selected,
        isFallback: false,
        explanation: 'Ranked comparable observations using the ' + priority + ' workflow priority.',
        failureCode: null,
      };
    }
  }

  return {
    estimates,
    selected: null,
    isFallback: false,
    explanation:
      eligible.length === 0 ? 'No runtime supports this block input.' : 'No eligible fallback has a forecast.',
    failureCode: eligible.length === 0 ? 'NO_ELIGIBLE_RUNTIME' : 'FORECAST_UNAVAILABLE',
  };
}

export function predictRuntimeAtAlternativeSize(params: PredictRuntimeParams): RuntimePrediction | null {
  const { definition, operation, inputBytes } = params;
  const runtimes = definition.runtimes.filter((runtime) => supportsOperation(runtime, operation));
  if (runtimes.length === 0) {
    return null;
  }

  const candidateSizes = new Set([1]);
  for (const runtime of runtimes) {
    const timeoutBytes = Math.floor(runtime.timeoutMs / modeledMsPerByte(definition, runtime, operation));
    for (const limit of [runtime.maxInputBytes, Math.min(runtime.maxInputBytes, timeoutBytes)]) {
      candidateSizes.add(limit);
      candidateSizes.add(limit + 1);
    }
  }
  for (const sample of definition.observations) {
    if (
      sample.operation.code === operation.code &&
      sample.operation.version === operation.version &&
      runtimes.some((runtime) => runtime.id === sample.configurationId)
    ) {
      candidateSizes.add(sample.minBytes);
      candidateSizes.add(sample.maxBytes);
      candidateSizes.add(sample.maxBytes + 1);
    }
  }
  const maxInputBytes = Math.max(...runtimes.map((runtime) => runtime.maxInputBytes));
  const sizes = [...candidateSizes]
    .filter((size) => size > 0 && size <= maxInputBytes && size !== inputBytes)
    .sort((left, right) => Math.abs(left - inputBytes) - Math.abs(right - inputBytes) || left - right);
  for (const size of sizes) {
    const prediction = predictRuntime({ ...params, inputBytes: size });
    if (prediction.selected) {
      return prediction;
    }
  }
  return null;
}

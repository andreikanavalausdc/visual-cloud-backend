import { maxJpegSide } from '../../../../../../libs/shared/src/contracts/image.contract';
import type { Operation } from '../../run/contracts/operation.types';
import { computeCostNano } from '../../run/helpers/calculate-runtime-cost.helper';
import type {
  DecisionCandidate,
  ForecastAlternative,
  RunPriority,
  SelectionProfile,
} from '../contracts/selection.types';
import { estimateWorkerCapacity } from '../helpers/estimate-worker-capacity.helper';
import type { ImageInput } from '../helpers/image-workload.helper';
import { imageOutput, imageSampleKey } from '../helpers/image-workload.helper';

type Definition = SelectionProfile['definition'];
type Runtime = Definition['runtimes'][number];

interface PredictRuntimeParams {
  definition: Definition;
  operation: Operation;
  inputBytes: number;
  inputSizeKnown?: boolean;
  image?: ImageInput;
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
  return runtime.operations.some(
    (item) =>
      (item.input_kind ?? 'CSV') === (operation.input_kind ?? 'CSV') &&
      item.code === operation.code &&
      item.version === operation.version,
  );
}

function modeledMsPerByte(definition: Definition, runtime: Runtime, operation: Operation): number {
  if (operation.input_kind === 'IMAGE') throw new Error('Expected a CSV operation');
  const { policy } = definition;
  return (
    (policy.referenceMs / policy.referenceBytes) * policy.operationFactors[operation.code] * runtime.processingFactor
  );
}

// Related inputs can compress differently. Keep estimates from much larger or
// smaller compressed workloads out of the measured cohort.
function withinImageSampleSize(bytes: number, sample: { minBytes: number; maxBytes: number }): boolean {
  const byteTolerance = 1.25;
  return sample.minBytes / byteTolerance <= bytes && bytes <= sample.maxBytes * byteTolerance;
}

function estimateRuntime(params: PredictRuntimeParams, runtime: Runtime): Estimate {
  const { definition, operation, inputBytes, image } = params;
  const imageKey = image && operation.input_kind === 'IMAGE' ? imageSampleKey(image, operation) : undefined;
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
  const matching = (imageKey && params.inputSizeKnown === false ? [] : definition.observations)
    .filter(
      (sample) =>
        sample.configurationId === runtime.id &&
        (sample.operation.input_kind ?? 'CSV') === (operation.input_kind ?? 'CSV') &&
        sample.operation.code === operation.code &&
        sample.operation.version === operation.version &&
        (imageKey
          ? sample.imageKey === imageKey && withinImageSampleSize(inputBytes, sample)
          : sample.minBytes <= inputBytes && inputBytes <= sample.maxBytes),
    )
    .sort((left, right) => right.sampleCount - left.sampleCount || left.id.localeCompare(right.id))[0];
  const measured = matching !== undefined && matching.sampleCount >= policy.minimumSamples;
  const model = policy.imageModel;
  let modeledMs = 0;
  let imageExclusion: DecisionCandidate['exclusionReason'] = null;
  if (operation.input_kind === 'IMAGE') {
    const limits = runtime.image;
    if (!image || !model || !limits) imageExclusion = 'OPERATION_UNSUPPORTED';
    else {
      const output = imageOutput(image, operation);
      const pixels = image.width * image.height;
      if (!limits.formats.includes(image.image_format) || !limits.formats.includes(output.image_format))
        imageExclusion = 'IMAGE_FORMAT_UNSUPPORTED';
      else if (output.image_format === 'JPEG' && (output.width > maxJpegSide || output.height > maxJpegSide))
        imageExclusion = 'IMAGE_DIMENSION_LIMIT_EXCEEDED';
      else if (pixels > limits.maxPixels) imageExclusion = 'IMAGE_PIXEL_LIMIT_EXCEEDED';
      else if (pixels * limits.bytesPerPixel > (runtime.memoryMib - limits.reserveMib) * 1024 * 1024)
        imageExclusion = 'MEMORY_LIMIT_EXCEEDED';
      modeledMs =
        (model.baseMs +
          (pixels * model.inputMsPerMP + output.width * output.height * model.outputMsPerMP) / 1_000_000) *
        runtime.processingFactor;
    }
  } else modeledMs = inputBytes * modeledMsPerByte(definition, runtime, operation);
  const processingMs = measured ? matching.medianProcessingMs : Math.max(1, Math.ceil(modeledMs));
  const predictedMs = measured ? matching.medianEndToEndMs : processingMs + runtime.overheadMs;
  let exclusionReason: DecisionCandidate['exclusionReason'] = null;
  if (!supportsOperation(runtime, operation)) {
    exclusionReason = 'OPERATION_UNSUPPORTED';
  } else if (inputBytes > runtime.maxInputBytes) {
    exclusionReason = 'INPUT_TOO_LARGE';
  } else if (imageExclusion) {
    exclusionReason = imageExclusion;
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
  const activeCostNano = computeCostNano(runtime, processingMs);
  const capacity =
    runtime.environment === 'WORKER' && policy.workerCapacity
      ? estimateWorkerCapacity(policy.workerCapacity, runtime, processingMs, activeCostNano)
      : null;
  const missingLoad = capacity !== null && !capacity.evidence.load?.busyWorkerMs;
  const uncertaintyNote = [
    measured ? null : 'Insufficient comparable observations. Duration and cost are approximate.',
    missingLoad ? 'No positive Worker load evidence. The estimate charges a paid window to this block.' : null,
  ]
    .filter((note) => note !== null)
    .join(' ');
  return {
    runtimeConfiguration,
    eligible: true,
    exclusionReason: null,
    predictedMs,
    costNano: (capacity?.costNano ?? activeCostNano) + BigInt(runtime.requestNano),
    ...(capacity ? { workerCapacity: capacity.evidence } : {}),
    evidenceLevel: measured && !missingLoad ? 'MEASURED' : 'LIMITED',
    uncertaintyNote: uncertaintyNote || null,
    observationId: matching?.id ?? null,
    sampleCount: matching?.sampleCount ?? 0,
  };
}

function compareCost(left: RankedEstimate, right: RankedEstimate): number {
  return left.costNano < right.costNano ? -1 : Number(left.costNano > right.costNano);
}

export function predictRuntime(params: PredictRuntimeParams): RuntimePrediction {
  const { definition, priority } = params;
  const estimates = definition.runtimes.map((runtime) => estimateRuntime(params, runtime));
  const eligible = estimates.filter((estimate) => estimate.eligible);
  const ranked = eligible.filter(isRankable);
  const costAware = priority !== 'FASTEST';
  const capacityAware = definition.policy.workerCapacity !== undefined;
  const missingLoad =
    costAware && ranked.some(({ workerCapacity }) => workerCapacity && !workerCapacity.load?.busyWorkerMs);
  const complete =
    ranked.length === eligible.length &&
    ranked.every((estimate) => estimate.sampleCount >= definition.policy.minimumSamples) &&
    !missingLoad;
  if (!complete) {
    const { fallbackOrder } = definition.policy;
    const fallback =
      capacityAware && costAware
        ? [
            ...fallbackOrder.filter((environment) => environment !== 'WORKER'),
            ...fallbackOrder.filter((environment) => environment === 'WORKER'),
          ]
        : fallbackOrder;
    for (const environment of fallback) {
      const options = ranked.filter((estimate) => estimate.runtimeConfiguration.environment === environment);
      const selected = options.sort((left, right) =>
        left.runtimeConfiguration.id.localeCompare(right.runtimeConfiguration.id),
      )[0];
      if (selected) {
        return {
          estimates,
          selected,
          isFallback: true,
          explanation: missingLoad
            ? 'Positive Worker load evidence is missing. Used the cost-aware fallback, preferring other runtimes.'
            : capacityAware && costAware
              ? 'Comparable observations are incomplete. Used the cost-aware fallback, preferring other runtimes.'
              : 'Comparable observations are incomplete. Used the configured fallback order.',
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
    explanation: estimates.some((item) => item.exclusionReason === 'IMAGE_DIMENSION_LIMIT_EXCEEDED')
      ? 'Resize the image to at most ' + maxJpegSide + ' pixels per side before JPEG export.'
      : eligible.length === 0
        ? 'No runtime supports this block input.'
        : 'No eligible fallback has a forecast.',
    failureCode: eligible.length === 0 ? 'NO_ELIGIBLE_RUNTIME' : 'FORECAST_UNAVAILABLE',
  };
}

export function predictRuntimeAtAlternativeSize(params: PredictRuntimeParams): RuntimePrediction | null {
  const { definition, operation, inputBytes } = params;
  if (operation.input_kind === 'IMAGE') return null;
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
      sample.operation.input_kind !== 'IMAGE' &&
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

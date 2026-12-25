import { maxFileBytes } from '../../../../../../libs/shared/src/contracts/file-metadata.contract';
import type {
  ForecastAlternative,
  ForecastParams,
  RunPriority,
  RuntimeEnvironment,
  SelectionProfile,
} from '../contracts/selection.types';
import { predictRuntime, predictRuntimeAtAlternativeSize } from '../services/runtime-predictor';
import { computePaidWorkerCostNano } from './estimate-worker-capacity.helper';
import { formatCost } from './format-cost.helper';
import type { ImageInput } from './image-workload.helper';
import { imageOutput } from './image-workload.helper';

interface WorkflowForecast {
  forecast: ForecastAlternative;
  environments: RuntimeEnvironment[];
  workerProcessingMs: number;
  workerSamplesSufficient: boolean;
  workerCapacityCost: string | null;
}

export function forecastWorkflow(
  definition: SelectionProfile['definition'],
  params: Pick<ForecastParams, 'input' | 'steps'>,
  priority: RunPriority,
): WorkflowForecast {
  let predictedMs = definition.policy.workflowOverheadMs;
  let costNano = BigInt(definition.costModel.runOverheadNano);
  const capacity = definition.policy.workerCapacity;
  const expectedRuns = capacity?.expectedRunsPerWindow;
  const worker =
    expectedRuns === undefined ? undefined : definition.runtimes.find(({ environment }) => environment === 'WORKER');
  const environments: RuntimeEnvironment[] = [];
  let workerProcessingMs = 0;
  let workerSamplesSufficient = true;
  let limited = false;
  const fallbackNotes = new Set<string>();
  let inputSizeKnown = true;
  let downstreamSizeEstimated = false;
  let conditionalSizeEstimate = false;
  let image: ImageInput | undefined = params.input.media_kind === 'IMAGE' ? params.input : undefined;
  for (const step of params.steps) {
    const predictionParams = {
      definition,
      operation: step.operation,
      image,
      inputBytes: image && !inputSizeKnown ? maxFileBytes : params.input.size_bytes,
      inputSizeKnown,
      priority,
    };
    downstreamSizeEstimated ||= !inputSizeKnown;
    let prediction = predictRuntime(predictionParams);
    if (!inputSizeKnown && !prediction.selected) {
      const alternative = image
        ? predictRuntime({ ...predictionParams, inputBytes: 1 })
        : predictRuntimeAtAlternativeSize(predictionParams);
      if (alternative?.selected) {
        prediction = alternative;
        conditionalSizeEstimate = true;
      }
    }
    if (!prediction.selected) {
      return {
        forecast: {
          priority,
          predictedMs: null,
          predictedCost: null,
          evidenceLevel: 'UNAVAILABLE',
          uncertaintyNote: prediction.explanation,
          launchAllowed: false,
          blockingReason: prediction.failureCode,
        },
        environments,
        workerProcessingMs,
        workerSamplesSufficient: false,
        workerCapacityCost: null,
      };
    }
    const selected = prediction.selected;
    const environment = selected.runtimeConfiguration.environment;
    environments.push(environment);
    if (environment === 'WORKER') {
      workerProcessingMs += selected.workerCapacity?.processingMs ?? 0;
      workerSamplesSufficient &&= selected.sampleCount >= definition.policy.minimumSamples;
    }
    predictedMs += selected.predictedMs;
    costNano += worker && environment === 'WORKER' ? BigInt(worker.requestNano) : selected.costNano;
    limited ||= prediction.isFallback || selected.evidenceLevel === 'LIMITED';
    if (definition.policy.workerCapacity) {
      if (prediction.isFallback) fallbackNotes.add(prediction.explanation);
      if (prediction.selected.uncertaintyNote) fallbackNotes.add(prediction.selected.uncertaintyNote);
    }
    // Validate v1 returns the original bytes. Other operations can change the size.
    inputSizeKnown &&= step.operation.code === 'validate';
    if (image && step.operation.input_kind === 'IMAGE') image = imageOutput(image, step.operation);
  }
  const notes = [
    limited && !definition.policy.workerCapacity
      ? 'Insufficient comparable observations. The estimate uses the configured fallback.'
      : null,
    ...fallbackNotes,
    downstreamSizeEstimated
      ? image
        ? 'Encoded intermediate sizes are unknown. Eligibility is checked against the actual input before dispatch.'
        : 'Output sizes are estimated for later blocks. Eligibility is checked against the actual input before dispatch.'
      : null,
    conditionalSizeEstimate ? 'A later block estimate assumes an input size within runtime limits.' : null,
  ].filter((note) => note !== null);
  let workerCapacityCost: string | null = null;
  if (capacity && expectedRuns !== undefined && worker) {
    const runs = BigInt(expectedRuns);
    const busy = BigInt(workerProcessingMs) * runs;
    const provisioned = BigInt(capacity.provisionedWorkerMs);
    const paidNano = computePaidWorkerCostNano(capacity, worker, busy > provisioned ? busy : provisioned);
    // Every run using this dedicated window shares its paid reservation, including Lambda-only runs.
    const perRunNano = (paidNano + runs - 1n) / runs;
    costNano += perRunNano;
    workerCapacityCost = formatCost(perRunNano);
  }
  return {
    forecast: {
      priority,
      predictedMs,
      predictedCost: formatCost(costNano),
      evidenceLevel: limited || downstreamSizeEstimated ? 'LIMITED' : 'MEASURED',
      uncertaintyNote: notes.join(' ') || null,
      launchAllowed: true,
      blockingReason: null,
    },
    environments,
    workerProcessingMs,
    workerSamplesSufficient,
    workerCapacityCost,
  };
}

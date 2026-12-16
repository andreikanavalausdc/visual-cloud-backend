import type { z } from 'zod';

import type { costModelVersion } from '../../selection/contracts/cost-model.types';
import type { AttemptMeasurementsRTO, CostModelRTO, RunMeasurementsRTO } from '../contracts/rto/run-measurements.rto';
import type { AttemptMeasurements, RunMeasurements } from '../contracts/run-measurements.types';

export function mapCostModelVersionToRTO(model: z.infer<typeof costModelVersion>): CostModelRTO {
  return {
    id: model.id,
    version: model.version,
    currency: model.currency,
    rate_date: model.rateDate,
    accounting_scope: model.accountingScope,
  };
}

export function mapAttemptMeasurementsToRTO(measurement: AttemptMeasurements): AttemptMeasurementsRTO {
  return {
    processing_ms: measurement.processingMs,
    actual_cpu_seconds: measurement.actualCpuSeconds,
    peak_memory_bytes: measurement.peakMemoryBytes,
    billed_ms: measurement.billedMs,
    modeled_cost: measurement.modeledCost,
    cost_model: measurement.costModel && mapCostModelVersionToRTO(measurement.costModel),
    unavailable_reason: measurement.unavailableReason,
    recorded_at: measurement.recordedAt,
  };
}

export function mapRunMeasurementsToRTO(measurement: RunMeasurements): RunMeasurementsRTO {
  return {
    end_to_end_ms: measurement.endToEndMs,
    modeled_cost: measurement.modeledCost,
    cost_model: measurement.costModel && mapCostModelVersionToRTO(measurement.costModel),
    allocated_idle_cost: measurement.allocatedIdleCost,
    observation_window_start: measurement.observationWindowStart,
    observation_window_end: measurement.observationWindowEnd,
    unavailable_reason: measurement.unavailableReason,
    recorded_at: measurement.recordedAt,
  };
}

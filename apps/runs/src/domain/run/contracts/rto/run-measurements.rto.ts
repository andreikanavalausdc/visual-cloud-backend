export interface CostModelRTO {
  id: string;
  version: number;
  currency: string;
  rate_date: string;
  accounting_scope: string;
}

export interface AttemptMeasurementsRTO {
  processing_ms: number | null;
  actual_cpu_seconds: number | null;
  peak_memory_bytes: number | null;
  billed_ms: number | null;
  modeled_cost: string | null;
  cost_model: CostModelRTO | null;
  unavailable_reason: string | null;
  recorded_at: string;
}

export interface RunMeasurementsRTO {
  end_to_end_ms: number | null;
  modeled_cost: string | null;
  cost_model: CostModelRTO | null;
  allocated_idle_cost: string | null;
  observation_window_start: string | null;
  observation_window_end: string | null;
  unavailable_reason: string | null;
  recorded_at: string;
}

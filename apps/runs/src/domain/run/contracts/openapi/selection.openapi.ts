import type { SchemaObject } from '@nestjs/swagger';

import { nullSchema as nullOnly, objectSchema } from '../../../../../../../libs/bootstrap/src/openapi-schema';
import { uploadOpenApiSchema } from '../../../../../../../libs/bootstrap/src/upload.openapi';
import {
  evidence,
  exclusionReason,
  forecastBlockReason,
  predictedCostPattern,
  runtimeEnvironment,
} from '../../../selection/contracts/selection.types';
import { operationReference } from '../operation.types';
import type { ForecastSetRTO } from '../rto/forecast.rto';
import type { AttemptMeasurementsRTO, RunMeasurementsRTO } from '../rto/run-measurements.rto';
import type { RunNodeRTO } from '../rto/run-node.rto';
import { runNode } from '../run-node.types';
import { nodeStatus, runPriority } from '../run-status.types';

const uuid: SchemaObject = { type: 'string', format: 'uuid' };
const timestamp: SchemaObject = { type: 'string', format: 'date-time' };
const date: SchemaObject = { type: 'string', format: 'date' };
const positiveInt: SchemaObject = { type: 'integer', minimum: 1 };
const nonnegativeInt: SchemaObject = { type: 'integer', minimum: 0 };
const currency: SchemaObject = { type: 'string', pattern: '^[A-Z]{3}$' };
const nullableText: SchemaObject = { type: 'string', nullable: true };
const nullableCost: SchemaObject = { type: 'string', pattern: predictedCostPattern.source, nullable: true };
const evidenceLevel: SchemaObject = { type: 'string', enum: evidence.options };
const alternative = objectSchema({
  priority: { type: 'string', enum: runPriority.options },
  predicted_ms: { ...nonnegativeInt, nullable: true },
  predicted_cost: nullableCost,
  evidence_level: evidenceLevel,
  uncertainty_note: nullableText,
  launch_allowed: { type: 'boolean' },
  blocking_reason: { type: 'string', nullable: true, enum: [...forecastBlockReason.options, null] },
} satisfies Record<keyof ForecastSetRTO['alternatives'][number], SchemaObject>);

const forecastSetSchema = objectSchema({
  id: uuid,
  workflow_version_id: uuid,
  input_upload_id: uuid,
  policy_version_id: uuid,
  cost_model_id: uuid,
  generated_at: timestamp,
  expires_at: timestamp,
  currency,
  rate_date: date,
  accounting_scope: { type: 'string' },
  recommended_priority: {
    type: 'string',
    nullable: true,
    enum: [...runPriority.options, null],
    description: 'Advisory only. Never override a user choice.',
  },
  recommendation_reason: {
    type: 'string',
    nullable: true,
    minLength: 1,
    description: 'Short English explanation for display. Do not parse it as a decision code.',
  },
  alternatives: {
    type: 'array',
    items: alternative,
    minItems: runPriority.options.length,
    maxItems: runPriority.options.length,
  },
} satisfies Record<keyof ForecastSetRTO, SchemaObject>);

const noRecommendation: SchemaObject = { type: 'string', nullable: true, enum: [null] };
export const forecastSetOpenApiSchema: SchemaObject = {
  ...forecastSetSchema,
  oneOf: [
    {
      type: 'object',
      properties: {
        recommended_priority: { type: 'string', enum: runPriority.options },
        recommendation_reason: { type: 'string', minLength: 1 },
      },
    },
    {
      type: 'object',
      properties: { recommended_priority: noRecommendation, recommendation_reason: noRecommendation },
    },
  ],
};

const costModel = objectSchema({
  id: uuid,
  version: positiveInt,
  currency,
  rate_date: date,
  accounting_scope: { type: 'string' },
});

const attemptMeasurements = objectSchema({
  processing_ms: { ...nonnegativeInt, nullable: true },
  actual_cpu_seconds: { type: 'number', minimum: 0, nullable: true },
  peak_memory_bytes: { ...nonnegativeInt, nullable: true },
  billed_ms: { ...nonnegativeInt, nullable: true },
  modeled_cost: nullableCost,
  cost_model: { ...costModel, nullable: true },
  unavailable_reason: nullableText,
  recorded_at: timestamp,
} satisfies Record<keyof AttemptMeasurementsRTO, SchemaObject>);

type Candidate = RunNodeRTO['decisions'][number]['candidates'][number];
const candidate = objectSchema({
  id: uuid,
  runtime_configuration: objectSchema({
    id: uuid,
    environment: { type: 'string', enum: runtimeEnvironment.options },
    version: positiveInt,
    region: { type: 'string' },
    execution_model: { type: 'string' },
    cpu_units: { ...positiveInt, nullable: true },
    memory_mib: positiveInt,
  }),
  eligible: { type: 'boolean' },
  exclusion_reason: { type: 'string', nullable: true, enum: [...exclusionReason.options, null] },
  predicted_ms: { ...positiveInt, nullable: true },
  predicted_cost: nullableCost,
  cost_model: costModel,
  evidence_level: evidenceLevel,
  uncertainty_note: nullableText,
  observation_id: { ...uuid, nullable: true },
  sample_count: nonnegativeInt,
} satisfies Record<keyof Omit<Candidate, 'worker_capacity'>, SchemaObject>);
const workerCapacity = objectSchema({
  window_ms: positiveInt,
  provisioned_worker_ms: positiveInt,
  load: {
    ...objectSchema({
      source_id: { type: 'string' },
      provisioned_worker_ms: positiveInt,
      busy_worker_ms: nonnegativeInt,
    }),
    nullable: true,
  },
  utilization: { type: 'number', minimum: 0, maximum: 1, nullable: true },
  idle_fraction: { type: 'number', minimum: 0, maximum: 1, nullable: true },
  processing_ms: positiveInt,
  allocated_worker_ms: { type: 'string', pattern: '^\\d+$' },
  idle_cost: { type: 'string', pattern: predictedCostPattern.source },
} satisfies Record<keyof NonNullable<Candidate['worker_capacity']>, SchemaObject>);

const decision = objectSchema({
  id: uuid,
  execution_id: uuid,
  attempt: positiveInt,
  input_upload_id: uuid,
  policy_version: objectSchema({ id: uuid, version: positiveInt }),
  selected_candidate_id: { ...uuid, nullable: true },
  is_fallback: { type: 'boolean' },
  explanation: { type: 'string' },
  created_at: timestamp,
  sealed_at: timestamp,
  candidates: {
    type: 'array',
    items: { ...candidate, properties: { ...candidate.properties, worker_capacity: workerCapacity } },
  },
} satisfies Record<keyof RunNodeRTO['decisions'][number], SchemaObject>);

const upload = uploadOpenApiSchema(true);
export const runMeasurementsOpenApiSchema = objectSchema({
  end_to_end_ms: { ...nonnegativeInt, nullable: true },
  modeled_cost: nullableCost,
  cost_model: { ...costModel, nullable: true },
  allocated_idle_cost: nullableCost,
  observation_window_start: { ...timestamp, nullable: true },
  observation_window_end: { ...timestamp, nullable: true },
  unavailable_reason: nullableText,
  recorded_at: timestamp,
} satisfies Record<keyof RunMeasurementsRTO, SchemaObject>);

const attempt = objectSchema({
  id: uuid,
  selection_decision_id: { ...uuid, nullable: true },
  attempt_number: positiveInt,
  status: { type: 'string', enum: runNode.shape.attempt.unwrap().shape.status.options },
  queued_at: timestamp,
  started_at: { ...timestamp, nullable: true },
  finished_at: { ...timestamp, nullable: true },
  error_code: nullableText,
  safe_error_message: nullableText,
  input: upload,
  output: { oneOf: [...upload.oneOf, nullOnly] },
  measurements: { ...attemptMeasurements, nullable: true },
} satisfies Record<keyof RunNodeRTO['attempts'][number], SchemaObject>);

export const runNodeOpenApiSchema = objectSchema({
  run_id: uuid,
  execution_id: uuid,
  node_id: uuid,
  operation: objectSchema({
    input_kind: { type: 'string', enum: ['CSV', 'IMAGE'] },
    output_kind: { type: 'string', enum: ['CSV', 'IMAGE'] },
    code: { type: 'string', enum: operationReference.shape.code.options },
    version: { type: 'integer', enum: [operationReference.shape.version.value] },
    parameters: { type: 'object', additionalProperties: true },
  }),
  status: { type: 'string', enum: nodeStatus.options },
  status_reason: nullableText,
  decisions: { type: 'array', items: decision },
  attempts: { type: 'array', items: attempt },
} satisfies Record<keyof RunNodeRTO, SchemaObject>);

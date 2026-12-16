import type { SchemaObject } from '@nestjs/swagger';

import {
  evidence,
  exclusionReason,
  forecastBlockReason,
  predictedCostPattern,
  runtimeEnvironment,
} from '../../../selection/contracts/selection.types';
import { operation } from '../operation.types';
import type { ForecastSetRTO } from '../rto/forecast.rto';
import type { AttemptMeasurementsRTO } from '../rto/run-measurements.rto';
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
const nullOnly: SchemaObject = { type: 'object', nullable: true, enum: [null] };

function objectSchema(properties: Record<string, SchemaObject>): SchemaObject {
  return { type: 'object', additionalProperties: false, required: Object.keys(properties), properties };
}

const alternative = objectSchema({
  priority: { type: 'string', enum: runPriority.options },
  predicted_ms: { ...nonnegativeInt, nullable: true },
  predicted_cost: nullableCost,
  evidence_level: evidenceLevel,
  uncertainty_note: nullableText,
  launch_allowed: { type: 'boolean' },
  blocking_reason: { type: 'string', nullable: true, enum: [...forecastBlockReason.options, null] },
} satisfies Record<keyof ForecastSetRTO['alternatives'][number], SchemaObject>);

export const forecastSetOpenApiSchema = objectSchema({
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
  alternatives: {
    type: 'array',
    items: alternative,
    minItems: runPriority.options.length,
    maxItems: runPriority.options.length,
  },
} satisfies Record<keyof ForecastSetRTO, SchemaObject>);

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
} satisfies Record<keyof RunNodeRTO['decisions'][number]['candidates'][number], SchemaObject>);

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
  candidates: { type: 'array', items: candidate },
} satisfies Record<keyof RunNodeRTO['decisions'][number], SchemaObject>);

const upload = objectSchema({
  id: uuid,
  original_name: { type: 'string' },
  media_kind: { type: 'string', enum: ['CSV'] },
  size_bytes: positiveInt,
  decoded_pixels: nullOnly,
  state: { type: 'string', enum: ['COMPLETE', 'EXPIRED'] },
  created_at: timestamp,
  expires_at: { ...timestamp, nullable: true },
  availability: objectSchema({
    can_download: { type: 'boolean' },
    reason: { type: 'string', nullable: true, enum: ['UPLOAD_EXPIRED', null] },
  }),
  validation: objectSchema({
    state: { type: 'string', enum: ['PASSED'] },
    safe_message: nullOnly,
  }),
} satisfies Record<keyof RunNodeRTO['attempts'][number]['input'], SchemaObject>);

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
  output: { ...upload, nullable: true },
  measurements: { ...attemptMeasurements, nullable: true },
} satisfies Record<keyof RunNodeRTO['attempts'][number], SchemaObject>);

export const runNodeOpenApiSchema = objectSchema({
  run_id: uuid,
  execution_id: uuid,
  node_id: uuid,
  operation: objectSchema({
    code: { type: 'string', enum: operation.shape.code.options },
    version: { type: 'integer', enum: [operation.shape.version.value] },
    parameters: { type: 'object', additionalProperties: true },
  }),
  status: { type: 'string', enum: nodeStatus.options },
  status_reason: nullableText,
  decisions: { type: 'array', items: decision },
  attempts: { type: 'array', items: attempt },
} satisfies Record<keyof RunNodeRTO, SchemaObject>);

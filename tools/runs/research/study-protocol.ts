import { createHash, randomUUID } from 'node:crypto';

import { z } from 'zod';

import type { Operation } from '../../../apps/runs/src/domain/run/contracts/operation.types';
import type { runPriority } from '../../../apps/runs/src/domain/run/contracts/run-status.types';
import type { SelectionProfile } from '../../../apps/runs/src/domain/selection/contracts/selection.types';
import {
  runtimeEnvironment,
  selectionProfile,
} from '../../../apps/runs/src/domain/selection/contracts/selection.types';
import { predictRuntime } from '../../../apps/runs/src/domain/selection/services/runtime-predictor';

export const protocolVersion = 'BE-11-CSV-v1';
export const imageProtocolVersion = 'BE-12-IMAGE-v2';
export const isolatedGapMs = 30_000;
export const terminalTimeoutMs = 30 * 60_000;
const volumes = z.enum(['SMALL', 'LARGE']);
const arrivals = z.enum(['ISOLATED', 'GROUPED']);
export const split = z.enum(['CALIBRATION', 'EVALUATION']);
export type Split = z.infer<typeof split>;

const fixedModes = z.enum(['WORKER_ONLY', 'LAMBDA_ONLY', 'FARGATE_ONLY']);
const modes = z.enum([...fixedModes.options, 'AUTO_BALANCED', 'AUTO_FASTEST', 'AUTO_CHEAPEST']);
export type Mode = z.infer<typeof modes>;
export const modeDefinition: Record<
  Mode,
  { fixed: z.infer<typeof runtimeEnvironment> | null; priority: z.infer<typeof runPriority> }
> = {
  WORKER_ONLY: { fixed: 'WORKER', priority: 'BALANCED' },
  LAMBDA_ONLY: { fixed: 'LAMBDA', priority: 'BALANCED' },
  FARGATE_ONLY: { fixed: 'FARGATE', priority: 'BALANCED' },
  AUTO_BALANCED: { fixed: null, priority: 'BALANCED' },
  AUTO_FASTEST: { fixed: null, priority: 'FASTEST' },
  AUTO_CHEAPEST: { fixed: null, priority: 'CHEAPEST' },
};

export const deployment = z.strictObject({
  dataOrigin: z.enum(['OBSERVED', 'SYNTHETIC']),
  backendRevision: z.string().regex(/^[a-f0-9]{40}$/),
  executorsRevision: z.string().regex(/^[a-f0-9]{40}$/),
  deploymentRevision: z.string().min(1),
  protocol: z.enum([protocolVersion, imageProtocolVersion]).optional(),
  imageRelease: z
    .strictObject({
      platform: z.literal('linux/amd64'),
      lambdaZipSha256: z.string().regex(/^[a-f0-9]{64}$/),
      executorImageDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
      stateMachineSha256: z.string().regex(/^[a-f0-9]{64}$/),
      stateMachineArn: z.string().regex(/^arn:aws:states:[a-z0-9-]+:[0-9]{12}:stateMachine:[A-Za-z0-9_-]+$/),
    })
    .optional(),
});

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const baseFixture = z.object({
  id: z.string(),
  split,
  volume: volumes,
});
const checksums = { inputSha256: digest, expectedSha256: digest };
const csvFixture = baseFixture.extend({
  rows: z.int().positive(),
  retainedRows: z.int().positive(),
  ...checksums,
  inputBytes: z.int().positive().array().length(4),
  uploadId: z.uuid(),
});
export type CsvFixture = z.infer<typeof csvFixture>;
const imageFixture = baseFixture.extend({
  ...checksums,
  uploadId: z.uuid(),
  inputBytes: z.int().positive().array().length(1),
  image: z.object({
    width: z.int().positive(),
    height: z.int().positive(),
    image_format: z.literal('PNG'),
    targetWidth: z.literal(800),
    targetHeight: z.literal(600),
    maxPngMae: z.number().positive(),
    maxPngTileMae: z.number().positive(),
    maxJpegMae: z.number().positive(),
    maxJpegTileMae: z.number().positive(),
    jpegTables: z.string().array().nonempty(),
    sharpVersion: z.string(),
    vipsVersion: z.string(),
  }),
});
const fixture = z.union([csvFixture, imageFixture]);
export type Fixture = z.infer<typeof fixture>;

const condition = z.object({
  id: z.string(),
  split,
  volume: volumes,
  arrival: arrivals,
  mode: modes,
  fixtureId: z.string(),
  exclusion: z.string().nullable(),
});
export type Condition = z.infer<typeof condition>;

const cohort = z.object({
  conditionId: z.string(),
  requestKeys: z.uuid().array().nonempty(),
});
export type Cohort = z.infer<typeof cohort>;

export const planDocument = z
  .object({
    id: z.uuid(),
    protocol: z.enum([protocolVersion, imageProtocolVersion]),
    preparedAt: z.iso.datetime(),
    deployment,
    stateMachineArn: z.string(),
    databaseName: z.string(),
    ownerId: z.uuid(),
    workflowVersionId: z.uuid(),
    operations: z
      .object({
        id: z.uuid(),
        input_kind: z.enum(['IMAGE', 'CSV']).optional(),
        output_kind: z.enum(['IMAGE', 'CSV']).optional(),
        code: z.string(),
        version: z.literal(1),
        parameters: z.record(z.string(), z.json()),
      })
      .array(),
    fixtures: fixture.array().length(4),
    conditions: condition.array().length(30),
    schedule: cohort.array(),
    automaticTemplate: selectionProfile,
    fixedProfiles: z.record(fixedModes, selectionProfile),
    timing: z.object({ isolatedGapMs: z.literal(isolatedGapMs), terminalTimeoutMs: z.literal(terminalTimeoutMs) }),
  })
  .refine((plan) => {
    const images = plan.protocol === imageProtocolVersion;
    return (
      (plan.deployment.protocol === undefined || plan.deployment.protocol === plan.protocol) &&
      (!plan.deployment.imageRelease || (images && plan.deployment.protocol === imageProtocolVersion)) &&
      plan.fixtures.every((item) => 'image' in item === images) &&
      plan.operations.every(
        (item) =>
          (item.input_kind ?? 'CSV') === (images ? 'IMAGE' : 'CSV') &&
          (item.output_kind ?? 'CSV') === (images ? 'IMAGE' : 'CSV'),
      )
    );
  }, 'Study protocol, operation and fixture kinds must match');
export type Plan = z.infer<typeof planDocument>;

export function sha256(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

export function buildProfiles(baseline: SelectionProfile): Pick<Plan, 'fixedProfiles' | 'automaticTemplate'> {
  if (
    baseline.definition.runtimes.length !== runtimeEnvironment.options.length ||
    runtimeEnvironment.options.some(
      (environment) => !baseline.definition.runtimes.some((item) => item.environment === environment),
    )
  ) {
    throw new Error('The active baseline must contain one configuration for each of Worker, Lambda and Fargate');
  }
  const automaticTemplate = {
    id: randomUUID(),
    definition: {
      ...baseline.definition,
      observations: [],
      policy: { ...baseline.definition.policy, id: randomUUID(), version: baseline.definition.policy.version + 1 },
    },
  };
  function fixed(mode: z.infer<typeof fixedModes>): SelectionProfile {
    const environment = modeDefinition[mode].fixed;
    return {
      id: randomUUID(),
      definition: {
        ...automaticTemplate.definition,
        policy: {
          ...automaticTemplate.definition.policy,
          id: randomUUID(),
          fallbackOrder: environment ? [environment] : [],
        },
        runtimes: automaticTemplate.definition.runtimes.filter((runtime) => runtime.environment === environment),
      },
    };
  }
  return {
    automaticTemplate,
    fixedProfiles: {
      WORKER_ONLY: fixed('WORKER_ONLY'),
      LAMBDA_ONLY: fixed('LAMBDA_ONLY'),
      FARGATE_ONLY: fixed('FARGATE_ONLY'),
    },
  };
}

export function buildSchedule(
  fixtures: Fixture[],
  operations: Operation[],
  profiles: Pick<Plan, 'fixedProfiles' | 'automaticTemplate'>,
): Pick<Plan, 'conditions' | 'schedule'> {
  const conditions: Condition[] = [];
  for (const fixture of fixtures) {
    const { id, split: dataset, volume, inputBytes } = fixture;
    for (const arrival of dataset === 'CALIBRATION'
      ? (['ISOLATED'] satisfies Condition['arrival'][])
      : arrivals.options) {
      for (const mode of dataset === 'CALIBRATION' ? fixedModes.options : modes.options) {
        const { priority } = modeDefinition[mode];
        const fixed = fixedModes.safeParse(mode);
        const profile = fixed.success ? profiles.fixedProfiles[fixed.data] : profiles.automaticTemplate;
        const blockers = operations.flatMap((operation, index) => {
          const image =
            'image' in fixture
              ? index === 0
                ? fixture.image
                : {
                    width: fixture.image.targetWidth,
                    height: fixture.image.targetHeight,
                    image_format: fixture.image.image_format,
                  }
              : undefined;
          // The compressed intermediate length is only known after execution.
          const bytes = inputBytes[index] ?? (image ? 10485760 : undefined);
          if (bytes === undefined) {
            throw new Error('Missing fixture size for operation ' + operation.code);
          }
          const prediction = predictRuntime({
            definition: profile.definition,
            operation,
            inputBytes: bytes,
            image,
            priority,
          });
          const blocked = fixed.success
            ? prediction.failureCode === 'NO_ELIGIBLE_RUNTIME'
            : prediction.estimates.every(
                ({ exclusionReason }) => exclusionReason !== null && exclusionReason !== 'TIMEOUT_EXCEEDED',
              );
          return blocked
            ? [
                operation.code +
                  ': ' +
                  prediction.estimates
                    .map(
                      ({ runtimeConfiguration, exclusionReason }) =>
                        runtimeConfiguration.environment + ' ' + exclusionReason,
                    )
                    .join(', '),
              ]
            : [];
        });
        conditions.push({
          id: [dataset, volume, arrival, mode].join('-'),
          split: dataset,
          volume,
          arrival,
          mode,
          fixtureId: id,
          exclusion: blockers.length > 0 ? blockers.join('; ') : null,
        });
      }
    }
  }
  const schedule: Cohort[] = [];
  for (const dataset of split.options) {
    const active = conditions.filter((item) => item.split === dataset && !item.exclusion);
    const rounds = 5;
    for (let round = 0; round < rounds; round++) {
      // Rotate the frozen order so each mode occupies a different position in successive rounds.
      const shift = (round * (dataset === 'CALIBRATION' ? 1 : 5)) % active.length;
      const ordered = [...active.slice(shift), ...active.slice(0, shift)];
      for (const item of ordered) {
        schedule.push({
          conditionId: item.id,
          requestKeys: Array.from({ length: item.arrival === 'GROUPED' ? 3 : 1 }, () => randomUUID()),
        });
      }
    }
  }
  return { conditions, schedule };
}

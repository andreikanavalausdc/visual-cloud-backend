import assert from 'node:assert/strict';
import { test } from 'node:test';

import sharp from 'sharp';

import accounting from '../tools/runs/research/image-accounting.js';
import evaluation from '../tools/runs/research/image-evaluation.js';
import protocol from '../tools/runs/research/image-protocol.js';
import validation from '../tools/runs/research/image-validation.js';

await test('pilot accepts the expected pipeline and rejects distinct image substitutions', async () => {
  for (const size of ['SMALL', 'LARGE'] satisfies ('SMALL' | 'LARGE')[]) {
    const { input, expected } = await protocol.buildPilotImage(size);
    const fixture = await protocol.buildImageFixture('CALIBRATION', size);
    const ref = {
      width: 800,
      height: 600,
      expected,
      jpegTables: fixture.definition.image.jpegTables,
      maxMae: 0.6,
      maxTileMae: 7,
    };
    const normal = await sharp(input).resize(800, 600, { fit: 'fill', kernel: 'lanczos3' }).png().toBuffer();
    const nearest = await sharp(input).resize(800, 600, { fit: 'fill', kernel: 'nearest' }).png().toBuffer();
    const shifted = await sharp(normal)
      .extract({ left: 0, top: 0, width: 799, height: 600 })
      .extend({ left: 1, right: 0, top: 0, bottom: 0, extendWith: 'copy' })
      .png()
      .toBuffer();
    const alpha = await sharp(normal).ensureAlpha(0).png().toBuffer();
    const jpeg85 = await sharp(normal).jpeg({ quality: 85, chromaSubsampling: '4:4:4' }).toBuffer();
    const jpeg40 = await sharp(normal).jpeg({ quality: 40, chromaSubsampling: '4:4:4' }).toBuffer();
    const jpeg420 = await sharp(normal).jpeg({ quality: 85, chromaSubsampling: '4:2:0' }).toBuffer();
    const shiftedJpeg = await sharp(shifted).jpeg({ quality: 85, chromaSubsampling: '4:4:4' }).toBuffer();
    assert.equal((await validation.inspectArtifact({ bytes: normal }, 'PNG', ref)).passed, true);
    for (const bytes of [nearest, shifted, alpha, jpeg85, Buffer.from('bad')]) {
      const checked = await validation.inspectArtifact({ bytes }, 'PNG', ref);
      assert.equal(checked.passed, false);
      assert.ok(checked.sha256);
      assert.equal(checked.sizeBytes, bytes.length);
    }
    const jpegRef = { ...ref, maxMae: 1.6, maxTileMae: 10 };
    assert.equal((await validation.inspectArtifact({ bytes: jpeg85 }, 'JPEG', jpegRef)).passed, true);
    for (const bytes of [jpeg40, jpeg420, shiftedJpeg]) {
      assert.equal((await validation.inspectArtifact({ bytes }, 'JPEG', jpegRef)).passed, false);
    }
    const missing = await validation.inspectArtifact({ error: 'download failed' }, 'PNG', ref);
    assert.equal(missing.passed, false);
    assert.equal(missing.error, 'download failed');
  }
});

await test('v2 thresholds use distinct baselines and compare before rounding', () => {
  const fixed = [
    { timeTwice: 200, costNano: 900n, samples: 5 },
    { timeTwice: 400, costNano: 500n, samples: 5 },
  ];
  assert.equal(
    evaluation.compareThresholds({ timeTwice: 240, costNano: 600n, samples: 5 }, fixed)?.withinThresholdsV2,
    true,
  );
  assert.equal(
    evaluation.compareThresholds({ timeTwice: 240, costNano: 601n, samples: 5 }, fixed)?.withinThresholdsV2,
    false,
  );
  assert.equal(
    evaluation.compareThresholds({ timeTwice: 241, costNano: 600n, samples: 5 }, fixed)?.withinThresholdsV2,
    false,
  );
});

await test('Worker sensitivity conserves nanodollars and rejects an incomplete observation window', () => {
  const input = {
    start: '2027-01-01T10:00:00.000Z',
    end: '2027-01-01T10:15:00.000Z',
    mode: 'WORKER_ONLY',
    windowSource: 'test-window.json',
    idleCostNano: '100',
    runs: [
      { id: 'ee731f17-251a-4c7f-aa9c-9c2ce9720ded', v2CostNano: '20', v2IdleNano: '10' },
      { id: 'fe731f17-251a-4c7f-aa9c-9c2ce9720ded', v2CostNano: '180', v2IdleNano: '90' },
    ],
  };
  const compared = accounting.compareWorkerAllocations(input);
  assert.deepEqual(
    compared.runs.map((run) => run.equalAllocationCostNano),
    ['60', '140'],
  );
  assert.throws(
    () => accounting.compareWorkerAllocations({ ...input, runs: input.runs.slice(0, 1) }),
    /do not reconcile/,
  );
});

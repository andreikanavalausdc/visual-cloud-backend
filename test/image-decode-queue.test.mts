import assert from 'node:assert/strict';
import { test } from 'node:test';

import gate from '../apps/uploads/src/domain/upload/helpers/image-decode-queue.helper.js';

await test('serializes five image decodes, rejects overflow and releases failed slots', async () => {
  let begin = () => {};
  const ready = new Promise<void>((resolve) => {
    begin = resolve;
  });
  let unblock = () => {};
  const first = new Promise<void>((resolve) => {
    unblock = resolve;
  });
  const order: number[] = [];
  const results = Array.from({ length: 5 }, (_, i) =>
    gate.decodeImage(async () => {
      order.push(i);
      if (i === 0) {
        begin();
        await first;
        throw new Error('test decode failure');
      }
      return i;
    }),
  );
  const settlement = Promise.allSettled(results);
  await ready;
  await assert.rejects(
    gate.decodeImage(() => Promise.resolve(42)),
    { code: 'SERVICE_UNAVAILABLE' },
  );
  assert.deepEqual(order, [0]);
  unblock();
  const outcomes = await settlement;
  assert.equal(outcomes[0]?.status, 'rejected');
  assert.ok(outcomes.slice(1).every((item) => item.status === 'fulfilled'));
  assert.deepEqual(order, [0, 1, 2, 3, 4]);
  assert.equal(await gate.decodeImage(() => Promise.resolve(42)), 42);
});

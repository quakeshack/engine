import assert from 'node:assert/strict';
import { describe, mock, test } from 'node:test';

import { DelayLine } from '../../source/engine/network/DelayLine.ts';

/**
 * Runs a test with `setTimeout` and `Date` mocked from time 0 and `Math.random` answering the
 * given values in turn, and puts all of them back afterward.
 * @param randomValues What `Math.random` returns, one per call.
 * @param callback The test.
 */
function withMockedTime(randomValues: number[], callback: () => void): void {
  const originalRandom = Math.random;
  const values = [...randomValues];
  Math.random = () => values.shift() ?? 0.5;
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });

  try {
    callback();
  } finally {
    mock.timers.reset();
    Math.random = originalRandom;
  }
}

void describe('DelayLine.schedule', () => {
  void test('jitter varies the latency but never lets a later callback overtake an earlier one', () => {
    // 100 ms ± 50: the first draws the top of the spread (150 ms), the second the bottom (50 ms).
    withMockedTime([1, 0], () => {
      const line = new DelayLine();
      const order: string[] = [];

      line.schedule(100, 100, () => { order.push('first'); });
      line.schedule(100, 100, () => { order.push('second'); });

      mock.timers.tick(50);
      assert.deepEqual(order, []);

      mock.timers.tick(100);
      assert.deepEqual(order, ['first', 'second']);
    });
  });

  void test('a callback due later than the one ahead of it waits for its own time', () => {
    withMockedTime([], () => {
      const line = new DelayLine();
      const order: string[] = [];

      line.schedule(100, 0, () => { order.push('first'); });
      line.schedule(300, 0, () => { order.push('second'); });

      mock.timers.tick(100);
      assert.deepEqual(order, ['first']);
      assert.equal(line.isEmpty, false);

      mock.timers.tick(200);
      assert.deepEqual(order, ['first', 'second']);
      assert.equal(line.isEmpty, true);
    });
  });

  void test('a callback scheduled while the line releases runs once, at its own time', () => {
    withMockedTime([], () => {
      const line = new DelayLine();
      const order: string[] = [];

      line.schedule(100, 0, () => {
        order.push('first');
        line.schedule(100, 0, () => { order.push('second'); });
      });

      mock.timers.tick(100);
      assert.deepEqual(order, ['first']);

      mock.timers.tick(100);
      mock.timers.tick(1000);
      assert.deepEqual(order, ['first', 'second']);
    });
  });
});

void describe('DelayLine.clear', () => {
  void test('drops every waiting callback', () => {
    withMockedTime([], () => {
      const line = new DelayLine();
      const order: string[] = [];

      line.schedule(100, 0, () => { order.push('first'); });
      line.schedule(200, 0, () => { order.push('second'); });
      line.clear();

      mock.timers.tick(1000);
      assert.deepEqual(order, []);
      assert.equal(line.isEmpty, true);
    });
  });
});

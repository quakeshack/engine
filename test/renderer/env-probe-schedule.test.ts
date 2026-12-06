import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import EnvProbeSchedule, { ENV_PROBE_SETTLE_TIME } from '../../source/engine/client/renderer/lighting/EnvProbeSchedule.ts';
import EnvProbeVariantCache from '../../source/engine/client/renderer/lighting/EnvProbeVariantCache.ts';

/**
 * The mean of a style string, like `LightStyles.BakedValue`, kept here so the schedule is tested alone.
 * @param style A style string.
 * @returns The rounded mean.
 */
function meanOf(style: string): number {
  if (style.length === 0) {
    return 12;
  }

  return Math.round([...style].reduce((sum, letter) => sum + letter.charCodeAt(0) - 97, 0) / style.length);
}

/**
 *
 */
/**
 * @param slots Style slots.
 * @returns The mask with their bits set.
 */
function maskOf(...slots: number[]): Uint32Array {
  const mask = new Uint32Array(2);

  for (const slot of slots) {
    mask[slot >> 5] |= 1 << (slot & 31);
  }

  return mask;
}

/**
 *
 */
/**
 * @param overrides Strings by slot.
 * @returns 64 style strings.
 */
function stylesWith(overrides: Record<number, string>): string[] {
  return Array.from({ length: 64 }, (_value, slot) => overrides[slot] ?? '');
}

const byIndex = (probe: number): number => probe;

void describe('EnvProbeSchedule', () => {
  void test('starts with every probe dirty and due, nearest priority first', () => {
    const schedule = new EnvProbeSchedule([maskOf(), maskOf()], meanOf);

    assert.equal(schedule.next(0, (probe) => 10 - probe), 1);
    assert.equal(schedule.next(0, byIndex), 0);
  });

  void test('a changed string dirties only the probes that see the style, after the settle time', () => {
    const schedule = new EnvProbeSchedule([maskOf(32), maskOf(1), maskOf(33)], meanOf);

    schedule.noteLightstyles(stylesWith({ 32: 'm' }), 0);
    schedule.markAll();
    for (const probe of [0, 1, 2]) {
      schedule.finished(probe, schedule.signatureOf(probe));
    }

    assert.equal(schedule.next(1, byIndex), null);

    const changed = schedule.noteLightstyles(stylesWith({ 32: 'a' }), 1);

    assert.deepEqual([...changed], [0], 'only the probe with bit 32 changed (second word)');
    assert.equal(schedule.next(1 + ENV_PROBE_SETTLE_TIME - 0.01, byIndex), null, 'waits for the style to settle');
    assert.equal(schedule.next(1 + ENV_PROBE_SETTLE_TIME, byIndex), 0);
  });

  void test('a flickering string that keeps its value, and a new string with the same mean, dirty nothing', () => {
    const schedule = new EnvProbeSchedule([maskOf(5)], meanOf);

    schedule.noteLightstyles(stylesWith({ 5: 'mmamammmmammamamaaamamma' }), 0);
    schedule.finished(0, schedule.signatureOf(0));

    assert.deepEqual([...schedule.noteLightstyles(stylesWith({ 5: 'mmamammmmammamamaaamamma' }), 5)], []);
    // the same letters in another order have the same mean
    assert.deepEqual([...schedule.noteLightstyles(stylesWith({ 5: [...'mmamammmmammamamaaamamma'].reverse().join('') }), 6)], []);
    assert.equal(schedule.next(100, byIndex), null);
  });

  void test('a style that changes again keeps the probe waiting, and changing back leaves a different signature to look up', () => {
    const schedule = new EnvProbeSchedule([maskOf(7)], meanOf);

    schedule.noteLightstyles(stylesWith({ 7: 'a' }), 0);
    const off = schedule.signatureOf(0);

    schedule.finished(0, off);
    schedule.noteLightstyles(stylesWith({ 7: 'm' }), 1);
    const on = schedule.signatureOf(0);

    assert.notEqual(on, off);
    schedule.noteLightstyles(stylesWith({ 7: 'z' }), 1.2);
    assert.equal(schedule.next(1.3, byIndex), null, 'the second change moved the due time');
    assert.equal(schedule.next(1.2 + ENV_PROBE_SETTLE_TIME, byIndex), 0);
  });

  void test('a style that changes while the probe is baked leaves it dirty', () => {
    const schedule = new EnvProbeSchedule([maskOf(3)], meanOf);

    schedule.noteLightstyles(stylesWith({ 3: 'a' }), 0);
    const baking = schedule.signatureOf(0);

    schedule.noteLightstyles(stylesWith({ 3: 'm' }), 1);
    schedule.finished(0, baking);

    assert.equal(schedule.isDirty(0), true);
    assert.equal(schedule.next(2, byIndex), 0);

    schedule.finished(0, schedule.signatureOf(0));
    assert.equal(schedule.isDirty(0), false);
  });

  void test('clean says a kept bake is shown, so nothing is baked', () => {
    const schedule = new EnvProbeSchedule([maskOf(3)], meanOf);

    schedule.noteLightstyles(stylesWith({ 3: 'a' }), 0);
    schedule.finished(0, schedule.signatureOf(0));
    schedule.noteLightstyles(stylesWith({ 3: 'm' }), 1);
    schedule.clean(0);

    assert.equal(schedule.next(10, byIndex), null);
  });

  void test('markAll makes probes due at once, even right after a style change', () => {
    const schedule = new EnvProbeSchedule([maskOf(3)], meanOf);

    schedule.noteLightstyles(stylesWith({ 3: 'a' }), 0);
    schedule.finished(0, schedule.signatureOf(0));
    schedule.noteLightstyles(stylesWith({ 3: 'm' }), 5);
    schedule.markAll();

    assert.equal(schedule.next(5, byIndex), 0);
  });

  void test('takes the dirty probe with the lowest priority value', () => {
    const schedule = new EnvProbeSchedule([maskOf(), maskOf(), maskOf()], meanOf);

    schedule.finished(1, schedule.signatureOf(1));

    assert.equal(schedule.next(0, (probe) => [5, 1, 3][probe]), 2, 'the baked probe 1 is not a candidate');
  });
});

void describe('EnvProbeVariantCache', () => {
  void test('finds a stored bake by probe and signature', () => {
    const cache = new EnvProbeVariantCache<string>();

    cache.store(0, 'on', 'A');
    cache.store(1, 'on', 'B');

    assert.equal(cache.find(0, 'on'), 'A');
    assert.equal(cache.find(0, 'off'), null);
    assert.equal(cache.find(2, 'on'), null);
  });

  void test('below the limit a new bake gets a new value', () => {
    const cache = new EnvProbeVariantCache<string>();

    cache.store(0, 'a', 'A');

    assert.deepEqual(cache.spare(0, 'A', 2), { reuse: null, discard: [] });
  });

  void test('at the limit the least recently used bake that is not shown is handed back', () => {
    const cache = new EnvProbeVariantCache<string>();

    cache.store(0, 'a', 'A');
    cache.store(0, 'b', 'B');
    cache.store(0, 'c', 'C');
    cache.find(0, 'a');

    assert.deepEqual(cache.spare(0, 'A', 3), { reuse: 'B', discard: [] });
    assert.equal(cache.find(0, 'b'), null, 'handed back, to be stored again after its new bake');
    assert.equal(cache.count, 2);
  });

  void test('the bake that is shown is rewritten in place when it is the only one', () => {
    const cache = new EnvProbeVariantCache<string>();

    cache.store(0, 'a', 'A');

    assert.deepEqual(cache.spare(0, 'A', 1), { reuse: 'A', discard: [] });
  });

  void test('a lowered limit discards the surplus and keeps the shown bake', () => {
    const cache = new EnvProbeVariantCache<string>();

    cache.store(0, 'a', 'A');
    cache.store(0, 'b', 'B');
    cache.store(0, 'c', 'C');

    const spare = cache.spare(0, 'B', 1);

    assert.equal(spare.reuse, 'A');
    assert.deepEqual(spare.discard, ['C']);
    assert.deepEqual([...cache.values()], ['B']);
  });

  void test('storing a state twice hands back the value it replaced, not the same one', () => {
    const cache = new EnvProbeVariantCache<string>();

    assert.equal(cache.store(0, 'a', 'A'), null);
    assert.equal(cache.store(0, 'a', 'A'), null);
    assert.equal(cache.store(0, 'a', 'B'), 'A');
    assert.equal(cache.count, 1);
  });

  void test('invalidate keeps the values but nothing is found any more', () => {
    const cache = new EnvProbeVariantCache<string>();

    cache.store(0, 'a', 'A');
    cache.invalidate();

    assert.equal(cache.find(0, 'a'), null);
    assert.deepEqual([...cache.values()], ['A']);
    assert.equal(cache.spare(0, null, 1).reuse, 'A');
  });
});

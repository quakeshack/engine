import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import EnvProbeVariantCache from '../../source/engine/client/renderer/lighting/EnvProbeVariantCache.ts';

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
    assert.deepEqual([...cache.values()].sort(), ['A', 'C']);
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
    assert.deepEqual([...cache.values()], ['B']);
  });

  void test('invalidate keeps the values but nothing is found any more', () => {
    const cache = new EnvProbeVariantCache<string>();

    cache.store(0, 'a', 'A');
    cache.invalidate();

    assert.equal(cache.find(0, 'a'), null);
    assert.deepEqual([...cache.values()], ['A']);
    assert.equal(cache.spare(0, null, 1).reuse, 'A');
  });

  void test('below the limit stale bakes are handed back too, the shown one to be baked over in place', () => {
    // the bug this pins: after r_envprobe_rebake or an r_envprobe_emissive change only a probe at its limit got a stale
    // bake back, every other one made a new bake and kept a copy of the stale layer that nothing could find again
    const cache = new EnvProbeVariantCache<string>();

    cache.store(0, 'a', 'A');
    cache.store(0, 'b', 'B');
    cache.invalidate();
    cache.store(0, 'c', 'C');

    assert.deepEqual(cache.spare(0, 'B', 4), { reuse: 'B', discard: ['A'] });
    assert.deepEqual([...cache.values()], ['C']);
  });

  void test('a stale bake is not worth a copy: contains finds only what can be found again', () => {
    const cache = new EnvProbeVariantCache<string>();

    cache.store(0, 'a', 'A');
    cache.invalidate();

    assert.equal(cache.contains(0, 'A'), false);
    cache.store(0, 'a', 'B');
    assert.equal(cache.contains(0, 'B'), true);
    assert.equal(cache.find(0, 'a'), 'B');
  });
});

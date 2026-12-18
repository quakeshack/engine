import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import Vector from '../../source/shared/Vector.ts';
import { ENTITY_PROBE_LIFT, ENTITY_PROBE_MOVE, EnvProbeEntityChoices } from '../../source/engine/client/renderer/lighting/EnvProbeEntityChoices.ts';
import type { EnvProbeAnchor } from '../../source/engine/client/renderer/lighting/EnvProbePlacement.ts';
import { createWorld, type Room } from '../support/envProbeWorld.ts';

const HALL: Room = { mins: [0, 0, 0], maxs: [1024, 256, 128] };

/** A probe near each end of the hall: probe 0 at x 40, probe 1 at x 980. */
const HALL_PROBES: EnvProbeAnchor[] = [{ origin: new Vector(40, 128, 64), leaf: 1 }, { origin: new Vector(980, 128, 64), leaf: 1 }];

/**
 * @returns The fallback a test leaf gets: 7 for leaf 1, the room of these worlds, else none.
 */
function fallbackOfLeaf(leaf: number): number {
  return leaf === 1 ? 7 : -1;
}

void describe('EnvProbeEntityChoices.of', () => {
  void test('chooses again once the entity has moved, nearest first', () => {
    const choices = new EnvProbeEntityChoices(createWorld([HALL]), HALL_PROBES, fallbackOfLeaf);
    const entity = {};

    assert.deepEqual([...choices.of(entity, new Vector(100, 128, 64)).list.slice(0, 2)], [0, 1]);
    assert.deepEqual([...choices.of(entity, new Vector(900, 128, 64)).list.slice(0, 2)], [1, 0]);
  });

  void test('traces nothing while the entity stays within the move distance', () => {
    const world = createWorld([HALL]);
    let traces = 0;
    const counted = { ...world, traceFraction: (start: Vector, end: Vector): number => { traces++; return world.traceFraction(start, end); } };
    const choices = new EnvProbeEntityChoices(counted, HALL_PROBES, fallbackOfLeaf);
    const entity = {};
    const first = choices.of(entity, new Vector(100, 128, 64));
    const traced = traces;
    const again = choices.of(entity, new Vector(100 + ENTITY_PROBE_MOVE - 1, 128, 64));

    assert.ok(traced > 0);
    assert.equal(traces, traced);
    assert.equal(again, first);
  });

  void test('lifts a lighting point in a solid leaf, an item lying on the floor', () => {
    // z 0 is the floor plane, which this world counts as rock: no probe would see the point
    const choices = new EnvProbeEntityChoices(createWorld([HALL]), HALL_PROBES, fallbackOfLeaf);
    const probes = choices.of({}, new Vector(100, 128, 0));

    assert.equal(probes.point[2], ENTITY_PROBE_LIFT);
    assert.equal(probes.list[0], 0);
    assert.equal(probes.fallback, -1);
  });

  void test('falls back to the leaf\'s probe when no probe sees the point', () => {
    const west: Room = { mins: [0, 0, 0], maxs: [256, 256, 128] };
    const east: Room = { mins: [300, 0, 0], maxs: [556, 256, 128] };
    const choices = new EnvProbeEntityChoices(createWorld([west, east], [[0, 1]]), [{ origin: new Vector(400, 128, 64), leaf: 2 }], fallbackOfLeaf);
    const probes = choices.of({}, new Vector(100, 128, 64));

    assert.deepEqual([...probes.list], [-1, -1, -1, -1, -1, -1, -1, -1]);
    assert.deepEqual([...probes.weights], [0, 0, 0, 0]);
    assert.equal(probes.fallback, 7);
  });
});

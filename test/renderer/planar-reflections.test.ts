import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import PlanarReflections, { MAX_PLANAR_REFLECTIONS, type PlanarCandidate } from '../../source/engine/client/renderer/scene/PlanarReflections.ts';
import type { ScreenRect } from '../../source/engine/client/renderer/scene/Camera.ts';
import type { WorldSurfaceBatch } from '../../source/engine/common/model/BSP.ts';
import { Plane } from '../../source/engine/common/model/BaseModel.ts';
import Vector from '../../source/shared/Vector.ts';
import { assertNear } from '../support/assertions.ts';

/** A batch with what the candidates are gathered from: its plane, and in the test its rectangle and reflectance. */
interface TestBatch extends WorldSurfaceBatch {
  readonly rect: ScreenRect;
  readonly reflectance: number;
}

/**
 * Builds a liquid batch.
 * @param plane The plane it lies on, `null` for glass.
 * @param rect The rectangle of the screen it covers.
 * @param reflectance Its F0, 0 when it does not reflect.
 * @returns The batch.
 */
function createBatch(plane: Plane | null, rect: ScreenRect, reflectance: number = 0.02): TestBatch {
  return { texture: 0, firstVertex: 0, vertexCount: 3, mins: new Vector(), maxs: new Vector(), plane, leafs: [1], rect, reflectance };
}

/**
 * Gathers the candidates of test batches.
 * @param batches The batches.
 * @param eye Where the eye is.
 * @returns The candidates.
 */
function gather(batches: TestBatch[], eye: Vector): PlanarCandidate[] {
  return PlanarReflections.GatherCandidates(
    batches,
    eye,
    (batch) => (batch as TestBatch).reflectance,
    (batch, out) => Object.assign(out, (batch as TestBatch).rect),
  );
}

/**
 * Builds a candidate to select from.
 * @param area Its share of the screen.
 * @param reflectance Its F0.
 * @returns The candidate.
 */
function createCandidate(area: number, reflectance: number): PlanarCandidate {
  return { plane: new Plane(new Vector(0.0, 0.0, 1.0), 0.0), area, reflectance, batches: [] };
}

void describe('PlanarReflections.GatherCandidates', () => {
  const water = new Plane(new Vector(0.0, 0.0, 1.0), 0.0);
  const quarter = { x0: 0.0, y0: 0.0, x1: 0.5, y1: 0.5 };

  void test('renders no mirror for a plane the eye is behind or on', () => {
    // from under the water the plane faces away, and on it the mirrored eye is the eye: the liquid keeps its probe
    assert.deepEqual(gather([createBatch(water, quarter)], new Vector(0.0, 0.0, -32.0)), []);
    assert.deepEqual(gather([createBatch(water, quarter)], new Vector(0.0, 0.0, 0.5)), []);
    assert.equal(gather([createBatch(water, quarter)], new Vector(0.0, 0.0, 32.0)).length, 1);
  });

  void test('joins the batches of one plane into one mirror covering all of them, as strong as the strongest', () => {
    // two pools at one height share a plane and one render
    const [candidate] = gather([
      createBatch(water, { x0: 0.0, y0: 0.0, x1: 0.2, y1: 0.2 }, 0.02),
      createBatch(water, { x0: 0.5, y0: 0.4, x1: 0.7, y1: 0.6 }, 0.05),
    ], new Vector(0.0, 0.0, 32.0));

    assert.equal(candidate.plane, water);
    assert.equal(candidate.batches.length, 2);
    assertNear(candidate.area, 0.7 * 0.6);
    assert.equal(candidate.reflectance, 0.05);
  });

  void test('leaves out what has no plane or does not reflect, also from the area of its plane', () => {
    const lower = new Plane(new Vector(0.0, 0.0, 1.0), -64.0);
    const candidates = gather([
      createBatch(null, { x0: 0.0, y0: 0.0, x1: 1.0, y1: 1.0 }),
      createBatch(water, { x0: 0.0, y0: 0.0, x1: 1.0, y1: 1.0 }, 0.0),
      createBatch(water, quarter),
      createBatch(lower, quarter),
    ], new Vector(0.0, 0.0, 32.0));

    assert.deepEqual(candidates.map((candidate) => candidate.plane), [water, lower]);
    assertNear(candidates[0].area, 0.25);
  });
});

void describe('PlanarReflections.SelectPlanes', () => {
  void test('spends the budget on the planes with the most screen area times reflectance', () => {
    // a small strong mirror outranks a large faint one, and a plane off-screen gets nothing however strong it is
    const faint = createCandidate(0.5, 0.02);
    const strong = createCandidate(0.1, 0.2);
    const offscreen = createCandidate(0.0, 1.0);

    assert.deepEqual(PlanarReflections.SelectPlanes([faint, strong, offscreen], 1), [strong]);
    assert.deepEqual(PlanarReflections.SelectPlanes([faint, strong, offscreen], MAX_PLANAR_REFLECTIONS), [strong, faint]);
    assert.deepEqual(PlanarReflections.SelectPlanes([faint, strong], 0), []);
  });
});

void describe('PlanarReflections.Budget', () => {
  void test('takes whole planes from r_planar_reflections, at most the targets it keeps, and none for nonsense', () => {
    assert.deepEqual(
      [1.7, -1, 99, Number.NaN, Number.POSITIVE_INFINITY].map((value) => PlanarReflections.Budget(value)),
      [1, 0, MAX_PLANAR_REFLECTIONS, 0, 0],
    );
  });
});

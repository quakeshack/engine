import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import PlanarReflections, { MAX_PLANAR_REFLECTIONS, type PlanarCandidate, type PlanarSurface } from '../../source/engine/client/renderer/scene/PlanarReflections.ts';
import type { ScreenRect } from '../../source/engine/client/renderer/scene/Camera.ts';
import { Plane } from '../../source/engine/common/model/BaseModel.ts';
import Vector from '../../source/shared/Vector.ts';
import { assertNear } from '../support/assertions.ts';

/**
 * Builds a surface that may reflect the picture of its plane.
 * @param plane The plane it lies on.
 * @param rect The rectangle of the screen it covers.
 * @param reflectance Its F0, 0 when it does not reflect.
 * @param leafs The leafs it lies in.
 * @param mins The box of its faces, low corner.
 * @param maxs The box of its faces, high corner.
 * @returns The surface.
 */
function createSurface(plane: Plane, rect: ScreenRect, reflectance: number = 0.02, leafs: number[] = [1], mins: Vector = new Vector(), maxs: Vector = new Vector()): PlanarSurface {
  return { plane, rect, reflectance, leafs, mins, maxs };
}

/**
 * Builds a candidate to select from.
 * @param area Its share of the screen.
 * @param reflectance Its F0.
 * @param plane The plane it lies on.
 * @returns The candidate.
 */
function createCandidate(area: number, reflectance: number, plane: Plane = new Plane(new Vector(0.0, 0.0, 1.0), 0.0)): PlanarCandidate {
  return { plane, area, reflectance, leafs: [], boxes: [] };
}

void describe('PlanarReflections.GatherCandidates', () => {
  const water = new Plane(new Vector(0.0, 0.0, 1.0), 0.0);
  const quarter = { x0: 0.0, y0: 0.0, x1: 0.5, y1: 0.5 };
  const above = new Vector(0.0, 0.0, 32.0);

  void test('renders no mirror for a plane the eye is behind or on', () => {
    // from under the water the plane faces away, and on it the mirrored eye is the eye: the surface keeps its probe
    assert.deepEqual(PlanarReflections.GatherCandidates([createSurface(water, quarter)], new Vector(0.0, 0.0, -32.0)), []);
    assert.deepEqual(PlanarReflections.GatherCandidates([createSurface(water, quarter)], new Vector(0.0, 0.0, 0.5)), []);
    assert.equal(PlanarReflections.GatherCandidates([createSurface(water, quarter)], above).length, 1);
  });

  void test('joins the surfaces of one plane into one mirror covering all of them, as strong as the strongest', () => {
    // two pools at one height share a plane and one render, which sees what the leafs of both see; the occlusion
    // query of the plane draws the box of each pool, so it is hidden only when both are
    const first = new Vector(0.0, 0.0, 0.0);
    const second = new Vector(512.0, 0.0, 0.0);
    const [candidate] = PlanarReflections.GatherCandidates([
      createSurface(water, { x0: 0.0, y0: 0.0, x1: 0.2, y1: 0.2 }, 0.02, [3, 4], first, first),
      createSurface(water, { x0: 0.5, y0: 0.4, x1: 0.7, y1: 0.6 }, 0.05, [4, 7], second, second),
    ], above);

    assert.equal(candidate.plane, water);
    assert.deepEqual(candidate.leafs, [3, 4, 7]);
    assertNear(candidate.area, 0.7 * 0.6);
    assert.equal(candidate.reflectance, 0.05);
    assert.deepEqual(candidate.boxes, [{ mins: first, maxs: first }, { mins: second, maxs: second }]);
  });

  void test('leaves out what does not reflect, also from the area of its plane', () => {
    const lower = new Plane(new Vector(0.0, 0.0, 1.0), -64.0);
    const candidates = PlanarReflections.GatherCandidates([
      createSurface(water, { x0: 0.0, y0: 0.0, x1: 1.0, y1: 1.0 }, 0.0),
      createSurface(water, quarter),
      createSurface(lower, quarter),
    ], above);

    assert.deepEqual(candidates.map((candidate) => candidate.plane), [water, lower]);
    assertNear(candidates[0].area, 0.25);
  });

  void test('joins a brush entity\'s plane to the world\'s by its equation, not to the other side or a plane nearby', () => {
    // a pane moved with its entity is a new plane object every frame, a little off: it must share the world's picture
    const wall = new Plane(new Vector(1.0, 0.0, 0.0), 128.0);
    const moved = new Plane(new Vector(0.99999, 0.00447, 0.0), 128.01);
    const otherSide = new Plane(new Vector(-1.0, 0.0, 0.0), -128.0);
    const inFront = new Plane(new Vector(1.0, 0.0, 0.0), 129.0);
    const candidates = PlanarReflections.GatherCandidates([
      createSurface(wall, quarter, 0.6, [2]),
      createSurface(moved, quarter, 0.6, [5]),
      createSurface(inFront, quarter, 0.6, [6]),
    ], new Vector(256.0, 0.0, 0.0));

    assert.deepEqual(candidates.map((candidate) => [candidate.plane, candidate.leafs]), [[wall, [2, 5]], [inFront, [6]]]);
    assert.equal(PlanarReflections.SamePlane(wall, otherSide), false);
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

  void test('gives the budget to the strongest plane in view, not to a stronger one the opaque scene hides', () => {
    // water behind a wall is in the frustum and the PVS: it took the only picture from the pane in view
    const hiddenWater = createCandidate(0.6, 0.02, new Plane(new Vector(0.0, 0.0, 1.0), -64.0));
    const pane = createCandidate(0.1, 0.04, new Plane(new Vector(1.0, 0.0, 0.0), 128.0));
    const isHidden = (plane: Plane): boolean => plane === hiddenWater.plane;

    assert.deepEqual(PlanarReflections.SelectPlanes([hiddenWater, pane], 1), [hiddenWater]);
    assert.deepEqual(PlanarReflections.SelectPlanes([hiddenWater, pane], 1, isHidden), [pane]);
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

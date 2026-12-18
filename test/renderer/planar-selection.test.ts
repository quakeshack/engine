import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import PlanarSelection, { MAX_PLANAR_REFLECTIONS, PLANAR_FADE_SECONDS, PLANAR_HOLD_ADVANTAGE, type PlanarCandidate, type PlanarFade, type PlanarSurface } from '../../source/engine/client/renderer/scene/PlanarSelection.ts';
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
 * @param farthest How far from the eye its farthest surface reaches.
 * @returns The candidate.
 */
function createCandidate(area: number, reflectance: number, plane: Plane = new Plane(new Vector(0.0, 0.0, 1.0), 0.0), farthest: number = 0.0): PlanarCandidate {
  return { plane, farthest, area, reflectance, leafs: [], boxes: [] };
}

/**
 * The fades as plane, weight and whether the budget chose it, for comparing.
 * @param fades The fades.
 * @returns One row each, in order.
 */
function fadeRows(fades: readonly PlanarFade[]): [Plane, number, boolean][] {
  return fades.map((fade) => [fade.candidate.plane, Math.round(fade.weight * 1000) / 1000, fade.chosen]);
}

/**
 * Says no plane is hidden or held.
 * @returns False.
 */
function noPlane(): boolean {
  return false;
}

void describe('PlanarSelection.GatherCandidates', () => {
  const water = new Plane(new Vector(0.0, 0.0, 1.0), 0.0);
  const quarter = { x0: 0.0, y0: 0.0, x1: 0.5, y1: 0.5 };
  const above = new Vector(0.0, 0.0, 32.0);

  void test('renders no mirror for a plane the eye is behind or on', () => {
    // from under the water the plane faces away, and on it the mirrored eye is the eye: the surface keeps its probe
    assert.deepEqual(PlanarSelection.GatherCandidates([createSurface(water, quarter)], new Vector(0.0, 0.0, -32.0), Infinity), []);
    assert.deepEqual(PlanarSelection.GatherCandidates([createSurface(water, quarter)], new Vector(0.0, 0.0, 0.5), Infinity), []);
    assert.equal(PlanarSelection.GatherCandidates([createSurface(water, quarter)], above, Infinity).length, 1);
  });

  void test('joins the surfaces of one plane into one mirror covering all of them, as strong as the strongest', () => {
    // two pools at one height share a plane and one render, which sees what the leafs of both see; the occlusion
    // query of the plane draws the box of each pool, so it is hidden only when both are
    const first = new Vector(0.0, 0.0, 0.0);
    const second = new Vector(512.0, 0.0, 0.0);
    const [candidate] = PlanarSelection.GatherCandidates([
      createSurface(water, { x0: 0.0, y0: 0.0, x1: 0.2, y1: 0.2 }, 0.02, [3, 4], first, first),
      createSurface(water, { x0: 0.5, y0: 0.4, x1: 0.7, y1: 0.6 }, 0.05, [4, 7], second, second),
    ], above, Infinity);

    assert.equal(candidate.plane, water);
    assert.deepEqual(candidate.leafs, [3, 4, 7]);
    assertNear(candidate.area, 0.7 * 0.6);
    assert.equal(candidate.reflectance, 0.05);
    assert.deepEqual(candidate.boxes, [{ mins: first, maxs: first }, { mins: second, maxs: second }]);
  });

  void test('leaves out what does not reflect, also from the area of its plane', () => {
    const lower = new Plane(new Vector(0.0, 0.0, 1.0), -64.0);
    const candidates = PlanarSelection.GatherCandidates([
      createSurface(water, { x0: 0.0, y0: 0.0, x1: 1.0, y1: 1.0 }, 0.0),
      createSurface(water, quarter),
      createSurface(lower, quarter),
    ], above, Infinity);

    assert.deepEqual(candidates.map((candidate) => candidate.plane), [water, lower]);
    assertNear(candidates[0].area, 0.25);
  });

  void test('joins a brush entity\'s plane to the world\'s by its equation, not to the other side or a plane nearby', () => {
    // a pane moved with its entity is a new plane object every frame, a little off: it must share the world's picture
    const wall = new Plane(new Vector(1.0, 0.0, 0.0), 128.0);
    const moved = new Plane(new Vector(0.99999, 0.00447, 0.0), 128.01);
    const otherSide = new Plane(new Vector(-1.0, 0.0, 0.0), -128.0);
    const inFront = new Plane(new Vector(1.0, 0.0, 0.0), 129.0);
    const candidates = PlanarSelection.GatherCandidates([
      createSurface(wall, quarter, 0.6, [2]),
      createSurface(moved, quarter, 0.6, [5]),
      createSurface(inFront, quarter, 0.6, [6]),
    ], new Vector(256.0, 0.0, 0.0), Infinity);

    assert.deepEqual(candidates.map((candidate) => [candidate.plane, candidate.leafs]), [[wall, [2, 5]], [inFront, [6]]]);
    assert.equal(PlanarSelection.SamePlane(wall, otherSide), false);
  });

  void test('leaves out the surfaces beyond the distance and a plane all of whose surfaces are, but not how far the plane reaches', () => {
    // a pool next to the eye and one 1100 units away on its plane: the far one reflects its probe and must neither
    // widen the plane's area nor add leafs to its mirrored view; a lower plane far away gets no picture at all
    const lower = new Plane(new Vector(0.0, 0.0, 1.0), -64.0);
    const pool = { mins: new Vector(-32.0, -32.0, 0.0), maxs: new Vector(32.0, 32.0, 0.0) };
    const farMins = new Vector(1100.0, 0.0, 0.0);
    const farMaxs = new Vector(1200.0, 0.0, 0.0);
    const candidates = PlanarSelection.GatherCandidates([
      createSurface(water, quarter, 0.02, [3], pool.mins, pool.maxs),
      createSurface(water, { x0: 0.5, y0: 0.5, x1: 1.0, y1: 1.0 }, 0.5, [9], farMins, farMaxs),
      createSurface(lower, quarter, 0.02, [4], farMins, farMaxs),
    ], above, 1024.0);

    assert.deepEqual(candidates.map((candidate) => [candidate.plane, candidate.leafs, candidate.boxes, candidate.reflectance]), [[water, [3], [pool], 0.02]]);
    assertNear(candidates[0].area, 0.25);
    // the far pool's corner at x 1200 is 32 units below the eye
    assertNear(candidates[0].farthest, Math.hypot(1200.0, 32.0));
  });
});

void describe('PlanarSelection.SelectPlanes', () => {
  void test('spends the budget on the planes with the most screen area times reflectance', () => {
    // a small strong mirror outranks a large faint one, and a plane off-screen gets nothing however strong it is
    const faint = createCandidate(0.5, 0.02);
    const strong = createCandidate(0.1, 0.2);
    const offscreen = createCandidate(0.0, 1.0);

    assert.deepEqual(PlanarSelection.SelectPlanes([faint, strong, offscreen], 1, noPlane, noPlane), [strong]);
    assert.deepEqual(PlanarSelection.SelectPlanes([faint, strong, offscreen], MAX_PLANAR_REFLECTIONS, noPlane, noPlane), [strong, faint]);
    assert.deepEqual(PlanarSelection.SelectPlanes([faint, strong], 0, noPlane, noPlane), []);
  });

  void test('gives the budget to the strongest plane in view, not to a stronger one the opaque scene hides', () => {
    // water behind a wall is in the frustum and the PVS: it took the only picture from the pane in view
    const hiddenWater = createCandidate(0.6, 0.02, new Plane(new Vector(0.0, 0.0, 1.0), -64.0));
    const pane = createCandidate(0.1, 0.04, new Plane(new Vector(1.0, 0.0, 0.0), 128.0));
    const isHidden = (plane: Plane): boolean => plane === hiddenWater.plane;

    assert.deepEqual(PlanarSelection.SelectPlanes([hiddenWater, pane], 1, noPlane, noPlane), [hiddenWater]);
    assert.deepEqual(PlanarSelection.SelectPlanes([hiddenWater, pane], 1, isHidden, noPlane), [pane]);
  });

  void test('keeps the picture on the plane that has it until another clearly outscores it', () => {
    // two panes about as strong swapped the only picture back and forth as the eye moved
    const held = createCandidate(0.3, 0.04, new Plane(new Vector(1.0, 0.0, 0.0), 128.0));
    const isHeld = (plane: Plane): boolean => plane === held.plane;
    const nearlyAsStrong = createCandidate(0.3 * PLANAR_HOLD_ADVANTAGE * 0.9, 0.04, new Plane(new Vector(0.0, 1.0, 0.0), 64.0));
    const clearlyStronger = createCandidate(0.3 * PLANAR_HOLD_ADVANTAGE * 1.1, 0.04, new Plane(new Vector(0.0, 1.0, 0.0), 64.0));

    assert.deepEqual(PlanarSelection.SelectPlanes([nearlyAsStrong, held], 1, noPlane, noPlane), [nearlyAsStrong]);
    assert.deepEqual(PlanarSelection.SelectPlanes([nearlyAsStrong, held], 1, noPlane, isHeld), [held]);
    assert.deepEqual(PlanarSelection.SelectPlanes([clearlyStronger, held], 1, noPlane, isHeld), [clearlyStronger]);
  });
});

void describe('PlanarSelection.AdvanceFades', () => {
  const water = new Plane(new Vector(0.0, 0.0, 1.0), 0.0);
  const pane = new Plane(new Vector(1.0, 0.0, 0.0), 128.0);
  const half = PLANAR_FADE_SECONDS / 2.0;

  void test('fades a plane\'s picture in while the budget chooses it, following the plane a brush entity moves', () => {
    const fades: PlanarFade[] = [];
    const first = createCandidate(0.5, 0.02, water);
    // the next frame's plane of a brush entity is a new object, a little off
    const moved = createCandidate(0.5, 0.02, new Plane(new Vector(0.0, 0.0, 1.0), 0.01));

    PlanarSelection.AdvanceFades(fades, [first], [first], half, 2);
    assert.deepEqual(fadeRows(fades), [[water, 0.5, true]]);

    PlanarSelection.AdvanceFades(fades, [moved], [moved], half, 2);
    PlanarSelection.AdvanceFades(fades, [moved], [moved], half, 2);
    assert.deepEqual(fadeRows(fades), [[moved.plane, 1.0, true]]);
    assert.equal(fades[0].candidate, moved);
  });

  void test('lets a plane that lost the picture in view keep it while it fades out, after the chosen one', () => {
    const fades: PlanarFade[] = [{ candidate: createCandidate(0.5, 0.02, water), weight: 1.0, chosen: true }];
    const stillInView = createCandidate(0.4, 0.02, water);
    const challenger = createCandidate(0.5, 0.6, pane);

    PlanarSelection.AdvanceFades(fades, [challenger], [stillInView, challenger], half, 2);
    assert.deepEqual(fadeRows(fades), [[pane, 0.5, true], [water, 0.5, false]]);
    assert.equal(fades[1].candidate, stillInView);

    PlanarSelection.AdvanceFades(fades, [challenger], [stillInView, challenger], half, 2);
    assert.deepEqual(fadeRows(fades), [[pane, 1.0, true]]);
  });

  void test('drops the picture of a plane that left the view at once, there is nothing to fade', () => {
    // turned away, hidden by its occlusion query or beyond the distance: no mirrored view for nothing on screen
    const fades: PlanarFade[] = [{ candidate: createCandidate(0.5, 0.02, water), weight: 1.0, chosen: true }];

    PlanarSelection.AdvanceFades(fades, [], [], 0.0, 2);

    assert.deepEqual(fades, []);
  });

  void test('keeps at most the limit, the faintest fading planes going first', () => {
    const third = new Plane(new Vector(0.0, 1.0, 0.0), 32.0);
    const candidates = [createCandidate(0.5, 0.02, water), createCandidate(0.5, 0.02, pane), createCandidate(0.5, 0.02, third)];
    const fades: PlanarFade[] = [
      { candidate: candidates[1], weight: 0.3, chosen: false },
      { candidate: candidates[2], weight: 0.8, chosen: false },
      { candidate: candidates[0], weight: 0.2, chosen: true },
    ];

    PlanarSelection.AdvanceFades(fades, [candidates[0]], candidates, 0.0, 2);

    assert.deepEqual(fadeRows(fades), [[water, 0.2, true], [third, 0.8, false]]);
  });
});

void describe('PlanarSelection.FadeRange', () => {
  void test('fades to the probe before r_planar_reflections_distance, and for 0 or nonsense beyond any map', () => {
    const range = PlanarSelection.FadeRange(1024.0);

    assert.equal(range.end, 1024.0);
    assert.ok(range.start > 0.0 && range.start < range.end);

    // the shader's smoothstep is undefined for start >= end; the farthest corners of the largest maps are 2^17 apart
    for (const value of [0.0, -5.0, Number.NaN, Number.POSITIVE_INFINITY]) {
      const never = PlanarSelection.FadeRange(value);

      assert.ok(never.start > 131072.0 && never.start < never.end, `${value}`);
    }
  });
});

void describe('PlanarSelection.Covers', () => {
  void test('the picture is all of the reflection only once faded in and while no surface reaches into the distance fade', () => {
    // the screen march is left out where it covers: over a fading picture or a far part the probe's share needs it
    const range = PlanarSelection.FadeRange(1024.0);
    const water = new Plane(new Vector(0.0, 0.0, 1.0), 0.0);
    const near = createCandidate(0.5, 0.02, water, range.start - 1.0);
    const reaching = createCandidate(0.5, 0.02, water, range.start + 1.0);

    assert.ok(PlanarSelection.Covers({ candidate: near, weight: 1.0, chosen: true }, range));
    assert.equal(PlanarSelection.Covers({ candidate: near, weight: 0.99, chosen: true }, range), false);
    assert.equal(PlanarSelection.Covers({ candidate: reaching, weight: 1.0, chosen: true }, range), false);
  });
});

void describe('PlanarSelection.Budget', () => {
  void test('takes whole planes from r_planar_reflections, at most the targets it keeps, and none for nonsense', () => {
    assert.deepEqual(
      [1.7, -1, 99, Number.NaN, Number.POSITIVE_INFINITY].map((value) => PlanarSelection.Budget(value)),
      [1, 0, MAX_PLANAR_REFLECTIONS, 0, 0],
    );
  });
});

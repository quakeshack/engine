import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';

import Camera from '../../source/engine/client/renderer/scene/Camera.ts';
import Vector from '../../source/shared/Vector.ts';
import { assertNear } from '../support/assertions.ts';
import { projectToDevice } from '../support/projection.ts';

// A square 90 degree view from the origin looking along +X, 400x400 pixels: the frustum planes sit at 45 degrees.
const FOV = 90.0;
const VIEW_SIZE = 400;

void describe('Camera', () => {
  const previous = {
    vpn: Camera.vpn,
    vup: Camera.vup,
    vright: Camera.vright,
    vieworg: Camera.refdef.vieworg.copy(),
    fovX: Camera.refdef.fov_x,
    fovY: Camera.refdef.fov_y,
    vrect: { ...Camera.refdef.vrect },
    viewMatrix: Camera.viewMatrix,
    rotation: Camera.rotation,
    projectionMatrix: Camera.projectionMatrix,
    perspective: [...Camera.perspective],
  };

  beforeEach(() => {
    const { forward, right, up } = new Vector(0.0, 0.0, 0.0).angleVectors();

    Camera.vpn = forward;
    Camera.vright = right;
    Camera.vup = up;
    Camera.refdef.vieworg.setTo(0.0, 0.0, 0.0);
    Camera.refdef.fov_x = FOV;
    Camera.refdef.fov_y = FOV;
    Camera.refdef.vrect.x = 0;
    Camera.refdef.vrect.y = 0;
    Camera.refdef.vrect.width = VIEW_SIZE;
    Camera.refdef.vrect.height = VIEW_SIZE;
    Camera.SetFrustum();
  });

  afterEach(() => {
    Camera.vpn = previous.vpn;
    Camera.vup = previous.vup;
    Camera.vright = previous.vright;
    Camera.refdef.vieworg.set(previous.vieworg);
    Camera.refdef.fov_x = previous.fovX;
    Camera.refdef.fov_y = previous.fovY;
    Object.assign(Camera.refdef.vrect, previous.vrect);
    Camera.viewMatrix = previous.viewMatrix;
    Camera.rotation = previous.rotation;
    Camera.projectionMatrix = previous.projectionMatrix;
    Camera.perspective.splice(0, Camera.perspective.length, ...previous.perspective);
  });

  void describe('Camera.UpdateView', () => {
    void test('derives forward, right and up from the view angles', () => {
      Camera.refdef.viewangles.setTo(0.0, 90.0, 0.0);
      Camera.UpdateView();

      // yaw 90 turns the view from +X to +Y, right of that is +X
      assertNear(Camera.vpn[0], 0.0, 1e-9);
      assertNear(Camera.vpn[1], 1.0, 1e-9);
      assertNear(Camera.vright[0], 1.0, 1e-9);
      assertNear(Camera.vright[1], 0.0, 1e-9);
      assertNear(Camera.vup[2], 1.0, 1e-9);
    });

    void test('replaces the vectors instead of changing them in place', () => {
      const before = Camera.vpn;

      Camera.refdef.viewangles.setTo(0.0, 45.0, 0.0);
      Camera.UpdateView();

      assert.notEqual(Camera.vpn, before);
    });

    void test('builds the rotation that maps Quake axes to GL axes for a view along +X', () => {
      Camera.refdef.viewangles.setTo(0.0, 0.0, 0.0);
      Camera.UpdateView();

      const expected = [0.0, 1.0, 0.0, -1.0, 0.0, 0.0, 0.0, 0.0, 1.0];

      for (let i = 0; i < expected.length; i++) {
        assertNear(Camera.rotation[i], expected[i], 1e-9);
      }
    });

    void test('pads the rotation into the 4x4 view matrix without a translation', () => {
      Camera.refdef.viewangles.setTo(10.0, 70.0, 5.0);
      Camera.UpdateView();

      const viewMatrix = Camera.viewMatrix!;
      const rotation = Camera.rotation;

      assert.equal(viewMatrix.length, 16);
      assert.deepEqual(viewMatrix.slice(0, 3), rotation.slice(0, 3));
      assert.deepEqual(viewMatrix.slice(4, 7), rotation.slice(3, 6));
      assert.deepEqual(viewMatrix.slice(8, 11), rotation.slice(6, 9));
      assert.deepEqual([viewMatrix[3], viewMatrix[7], viewMatrix[11], viewMatrix[15]], [0.0, 0.0, 0.0, 1.0]);
      assert.deepEqual(viewMatrix.slice(12, 15), [0.0, 0.0, 0.0]);
    });

    void test('takes the perspective matrix into use as the projection', () => {
      Camera.UpdateView();

      assert.equal(Camera.projectionMatrix, Camera.perspective);
    });

    void test('turns the rotation with the vectors: the point straight ahead is in the middle of the view after a turn', () => {
      // the bug this pins: the vectors were derived in ScreenFrame.Prepare and the rotation only in R.SetupGL, so
      // everything drawn in between (the planar pictures, the ranking of their candidates) used last frame's rotation
      Camera.UpdateProjection(FOV, 1.0);
      Camera.refdef.viewangles.setTo(0.0, 0.0, 0.0);
      Camera.UpdateView();
      Camera.refdef.viewangles.setTo(-20.0, 65.0, 0.0);
      Camera.UpdateView();

      const [x, y] = projectToDevice(Camera.vpn.copy().multiply(200.0));

      assertNear(x, 0.0, 1e-6);
      assertNear(y, 0.0, 1e-6);
    });

    void test('lets WorldToScreen see a point the frustum keeps and the screen shows', () => {
      // the same view as the SetFrustum tests, set up the way a frame does it
      Camera.refdef.viewangles.setTo(0.0, 0.0, 0.0);
      Camera.perspective[0] = 1.0;
      Camera.perspective[5] = 1.0;
      Camera.UpdateView();
      Camera.SetFrustum();

      const center = new Vector(200.0, 0.0, 0.0);
      const screen = Camera.WorldToScreen(center)!;

      assert.notEqual(screen, null);
      assertNear(screen[0], VIEW_SIZE / 2, 1e-6);
      assertNear(screen[1], VIEW_SIZE / 2, 1e-6);
      assert.equal(Camera.CullBox(center, center), false);
    });
  });

  void describe('Camera.SetFrustum', () => {
    void test('builds four planes through the view origin', () => {
      Camera.refdef.vieworg.setTo(10.0, 20.0, 30.0);
      Camera.SetFrustum();

      for (const plane of Camera.frustum) {
        assertNear(plane.dist, Camera.refdef.vieworg.dot(plane.normal), 1e-9);
      }
    });

    void test('leaves the planes alone while the view vectors are not set', () => {
      const before = Camera.frustum.map((plane) => plane.dist);

      Camera.vpn = new Vector(0.0, 0.0, 0.0);
      Camera.refdef.vieworg.setTo(500.0, 500.0, 500.0);
      Camera.SetFrustum();

      assert.deepEqual(Camera.frustum.map((plane) => plane.dist), before);
    });
  });

  void describe('Camera.ScreenBounds', () => {
    const rect = { x0: 0.0, y0: 0.0, x1: 0.0, y1: 0.0 };

    beforeEach(() => {
      Camera.refdef.viewangles.setTo(0.0, 0.0, 0.0);
      Camera.UpdateView();
      Camera.UpdateProjection(FOV, 1.0);
    });

    /**
     * Asserts where a rectangle is.
     * @param expected Lower left and upper right corner, 0..1.
     */
    function assertRect(...expected: [number, number, number, number]): void {
      assertNear(rect.x0, expected[0], 1e-3);
      assertNear(rect.y0, expected[1], 1e-3);
      assertNear(rect.x1, expected[2], 1e-3);
      assertNear(rect.y1, expected[3], 1e-3);
    }

    void test('covers the middle of the view for a box centered in it', () => {
      // at distance 100 of a 90 degree view the screen reaches 100 units to either side, so 50 is halfway
      Camera.ScreenBounds(new Vector(100.0, -50.0, -50.0), new Vector(100.0, 50.0, 50.0), rect);

      assertRect(0.25, 0.25, 0.75, 0.75);
    });

    void test('takes the nearest face of a box for its size on the screen', () => {
      Camera.ScreenBounds(new Vector(100.0, -50.0, -50.0), new Vector(1000.0, 50.0, 50.0), rect);

      assertRect(0.25, 0.25, 0.75, 0.75);
    });

    // gl_FragCoord and the blit count from the bottom, WorldToScreen from the top: mixing them up copies the wrong half
    void test('has y going up, as the framebuffer has it', () => {
      Camera.ScreenBounds(new Vector(100.0, -10.0, 50.0), new Vector(100.0, 10.0, 90.0), rect);

      assert(rect.y0 > 0.5);
      assert(rect.y1 > rect.y0);
    });

    void test('agrees with WorldToScreen, also in a view that is turned, pitched and rolled', () => {
      Camera.refdef.viewangles.setTo(10.0, 70.0, 5.0);
      Camera.UpdateView();

      const point = Camera.vpn.copy().multiply(200.0).add(Camera.vright.copy().multiply(30.0)).add(Camera.vup.copy().multiply(20.0));
      const onScreen = Camera.WorldToScreen(point)!;

      Camera.ScreenBounds(point, point, rect);

      assertNear(rect.x0 * VIEW_SIZE, onScreen[0], 1e-2);
      assertNear(VIEW_SIZE - rect.y0 * VIEW_SIZE, onScreen[1], 1e-2);
    });

    void test('clamps a box that reaches beyond the screen', () => {
      Camera.ScreenBounds(new Vector(100.0, -500.0, -50.0), new Vector(100.0, 50.0, 50.0), rect);

      assertRect(0.25, 0.25, 1.0, 0.75);
    });

    void test('is the whole view for a box the eye is inside of', () => {
      Camera.ScreenBounds(new Vector(-800.0, -800.0, -64.0), new Vector(800.0, 800.0, 64.0), rect);

      assertRect(0.0, 0.0, 1.0, 1.0);
    });

    void test('is the whole view for a box that reaches behind the eye, its projected corners would mean nothing', () => {
      Camera.ScreenBounds(new Vector(-10.0, 400.0, -10.0), new Vector(100.0, 420.0, 10.0), rect);

      assertRect(0.0, 0.0, 1.0, 1.0);
    });

    void test('is empty for a box in front of the eye but off-screen', () => {
      Camera.ScreenBounds(new Vector(100.0, -500.0, -10.0), new Vector(100.0, -400.0, 10.0), rect);

      assert(rect.x1 <= rect.x0);
    });
  });

  void describe('Camera.CullBox', () => {
    /**
     * Creates the bounds of a cube around a point.
     * @param center Cube center.
     * @param halfSize Half the edge length.
     * @returns The minimum and maximum corner.
     */
    function cube(center: Vector, halfSize: number): [Vector, Vector] {
      return [
        new Vector(center[0] - halfSize, center[1] - halfSize, center[2] - halfSize),
        new Vector(center[0] + halfSize, center[1] + halfSize, center[2] + halfSize),
      ];
    }

    void test('keeps a box straight ahead', () => {
      assert.equal(Camera.CullBox(...cube(new Vector(100.0, 0.0, 0.0), 10.0)), false);
    });

    void test('culls a box behind the viewer', () => {
      assert.equal(Camera.CullBox(...cube(new Vector(-100.0, 0.0, 0.0), 10.0)), true);
    });

    void test('culls a box far to the side', () => {
      assert.equal(Camera.CullBox(...cube(new Vector(100.0, 500.0, 0.0), 10.0)), true);
      assert.equal(Camera.CullBox(...cube(new Vector(100.0, -500.0, 0.0), 10.0)), true);
    });

    void test('culls a box far above or below', () => {
      assert.equal(Camera.CullBox(...cube(new Vector(100.0, 0.0, 500.0), 10.0)), true);
      assert.equal(Camera.CullBox(...cube(new Vector(100.0, 0.0, -500.0), 10.0)), true);
    });

    void test('keeps a box that straddles a frustum plane', () => {
      // at x = 100 the 45 degree plane passes through y = 100
      assert.equal(Camera.CullBox(...cube(new Vector(100.0, 100.0, 0.0), 20.0)), false);
    });
  });

  void describe('Camera.WorldToScreen', () => {
    beforeEach(() => {
      // What Camera.Perspective() derives for viewangles (0, 0, 0) and a 90 degree square view, spelled out
      // so the test does not need a GL context: the view rotation maps Quake's x/y/z (forward/left/up) to
      // GL's right/up/back, and the projection scale is 4 / (ymax * aspect) = 1 for fov 90 and aspect 1.
      Camera.viewMatrix = [
        0.0, 1.0, 0.0, 0.0,
        -1.0, 0.0, 0.0, 0.0,
        0.0, 0.0, 1.0, 0.0,
        0.0, 0.0, 0.0, 1.0,
      ];
      Camera.perspective[0] = 1.0;
      Camera.perspective[5] = 1.0;
      Camera.projectionMatrix = Camera.perspective;
    });

    void test('maps the point straight ahead to the center of the view rectangle', () => {
      const screen = Camera.WorldToScreen(new Vector(100.0, 0.0, 0.0))!;

      assert.notEqual(screen, null);
      assertNear(screen[0], VIEW_SIZE / 2, 1e-6);
      assertNear(screen[1], VIEW_SIZE / 2, 1e-6);
      assert.ok(screen[2] > 0.0 && screen[2] < 1.0, 'depth is in the 0..1 range');
    });

    void test('maps a point to the left of the view axis left of the center', () => {
      // +Y is to the left in Quake; at 45 degrees it lands a quarter of the width from the left edge
      const screen = Camera.WorldToScreen(new Vector(100.0, 50.0, 0.0))!;

      assertNear(screen[0], VIEW_SIZE / 4, 1e-6);
      assertNear(screen[1], VIEW_SIZE / 2, 1e-6);
    });

    void test('maps a point above the view axis above the center', () => {
      const screen = Camera.WorldToScreen(new Vector(100.0, 0.0, 50.0))!;

      assertNear(screen[0], VIEW_SIZE / 2, 1e-6);
      assertNear(screen[1], VIEW_SIZE / 4, 1e-6);
    });

    void test('offsets the result by the view rectangle position', () => {
      Camera.refdef.vrect.x = 40;
      Camera.refdef.vrect.y = 60;

      const screen = Camera.WorldToScreen(new Vector(100.0, 0.0, 0.0))!;

      assertNear(screen[0], 40 + VIEW_SIZE / 2, 1e-6);
      assertNear(screen[1], 60 + VIEW_SIZE / 2, 1e-6);
    });

    void test('returns null for a point behind the viewer', () => {
      assert.equal(Camera.WorldToScreen(new Vector(-100.0, 0.0, 0.0)), null);
    });

    void test('returns null for a point outside the view', () => {
      assert.equal(Camera.WorldToScreen(new Vector(100.0, 300.0, 0.0)), null);
    });

    void test('returns null before a frame has set up the matrices', () => {
      Camera.viewMatrix = null;

      assert.equal(Camera.WorldToScreen(new Vector(100.0, 0.0, 0.0)), null);
    });
  });

  void describe('UpdateProjection', () => {
    const saved = [Camera.perspective[0], Camera.perspective[5]];

    afterEach(() => {
      Camera.perspective[0] = saved[0];
      Camera.perspective[5] = saved[1];
    });

    void test('scales the two diagonal entries by the vertical field of view and the aspect', () => {
      // a 90 degree field of view has a tangent of 1: ymax is 4, so y scales by 1 and x by 1 / aspect
      Camera.UpdateProjection(90, 2);

      assertNear(Camera.perspective[5], 1.0);
      assertNear(Camera.perspective[0], 0.5);
    });

    void test('makes a narrower field of view magnify more', () => {
      Camera.UpdateProjection(90, 1);
      const wide = Camera.perspective[5];

      Camera.UpdateProjection(45, 1);

      assert.ok(Camera.perspective[5] > wide);
    });

    void test('leaves the depth entries of the matrix as they are', () => {
      const depth = [Camera.perspective[10], Camera.perspective[11], Camera.perspective[14]];

      Camera.UpdateProjection(70, 1.6);

      assert.deepEqual([Camera.perspective[10], Camera.perspective[11], Camera.perspective[14]], depth);
    });
  });

  void describe('Camera.BeginMirror', () => {
    // a water surface at z = 0 seen from 64 units above it, looking down and to the side
    const WATER = { normal: new Vector(0.0, 0.0, 1.0), dist: 0.0 };
    const previousAngles = Camera.refdef.viewangles.copy();

    beforeEach(() => {
      Camera.refdef.vieworg.setTo(0.0, 0.0, 64.0);
      Camera.refdef.viewangles.setTo(10.0, 30.0, 0.0);
      Camera.UpdateProjection(FOV, 1.0);
      Camera.UpdateView();
      Camera.SetFrustum();
    });

    afterEach(() => {
      if (Camera.mirrored) {
        Camera.EndMirror();
      }

      Camera.refdef.viewangles.set(previousAngles);
    });

    void test('shows a point of the mirror on the pixel the view shows it on, on the near plane', () => {
      // the picture of the mirror is looked up where the liquid is on the screen
      const onWater = new Vector(300.0, 120.0, 0.0);
      const [x, y] = projectToDevice(onWater);

      Camera.BeginMirror(WATER.normal, WATER.dist);

      const [mirroredX, mirroredY, mirroredZ] = projectToDevice(onWater);

      // the reflected axes pass through a float32 Vector
      assertNear(mirroredX, x, 1e-6);
      assertNear(mirroredY, y, 1e-6);
      assertNear(mirroredZ, -1.0, 1e-6);
    });

    void test('looks along its mirrored forward vector right after the view turned', () => {
      // a mirror image built from last frame's rotation and this frame's vectors looks off to the side of where the
      // picture is drawn from: the reflection lagged the view while turning
      Camera.refdef.viewangles.setTo(35.0, 110.0, 0.0);
      Camera.UpdateView();
      Camera.BeginMirror(WATER.normal, WATER.dist);

      const ahead = Camera.refdef.vieworg.copy().add(Camera.vpn.copy().multiply(200.0));
      const [x, y] = projectToDevice(ahead);

      assertNear(x, 0.0, 1e-6);
      assertNear(y, 0.0, 1e-6);
    });

    void test('clips what is behind the mirror and keeps what is in front of it, as far as the far sky', () => {
      // a mirrored eye is under the water: without the oblique near plane the pool's floor would cover the reflection
      Camera.BeginMirror(WATER.normal, WATER.dist);

      const [, , below] = projectToDevice(new Vector(300.0, 120.0, -8.0));
      const [, , above] = projectToDevice(new Vector(300.0, 120.0, 8.0));
      // the oblique projection tilts the far plane as well; the sky dome is drawn this far out
      const [, , sky] = projectToDevice(new Vector(32768.0, 16384.0, 4096.0));

      assert.ok(below < -1.0, `below the water at ${below}`);
      assert.ok(above > -1.0 && above < 1.0, `above the water at ${above}`);
      assert.ok(sky > -1.0 && sky < 1.0, `the far sky at ${sky}`);
    });

    void test('puts the eye under the mirror and turns the rotation into one that winds triangles the other way', () => {
      // the renderer flips gl.frontFace for the mirrored view because of the sign of this determinant
      Camera.BeginMirror(WATER.normal, WATER.dist);

      const r = Camera.rotation;
      const determinant = r[0] * (r[4] * r[8] - r[5] * r[7]) - r[3] * (r[1] * r[8] - r[2] * r[7]) + r[6] * (r[1] * r[5] - r[2] * r[4]);

      assert.deepEqual([...Camera.refdef.vieworg], [0.0, 0.0, -64.0]);
      assertNear(determinant, -1.0, 1e-6);
      assert.ok(Camera.vpn[2] > 0.0, 'the mirrored eye looks up');
    });

    void test('culls a box behind the mirror that the mirrored frustum holds', () => {
      // straight ahead of the mirrored eye, below the water: drawn, it would cover the reflection with the pool's floor
      const forward = Camera.vpn.copy();
      const ahead = new Vector(forward[0] * 200.0, forward[1] * 200.0, -40.0);
      const mins = new Vector(ahead[0] - 8.0, ahead[1] - 8.0, -40.0);
      const maxs = new Vector(ahead[0] + 8.0, ahead[1] + 8.0, -24.0);

      Camera.BeginMirror(WATER.normal, WATER.dist);

      assert.ok(Camera.CullBox(mins, maxs));
      assert.ok(!Camera.CullBox(mins.copy().add(new Vector(0.0, 0.0, 48.0)), maxs.copy().add(new Vector(0.0, 0.0, 48.0))));
    });

    void test('culls nothing behind the mirror once the view is given back', () => {
      const forward = Camera.vpn.copy();
      const mins = new Vector(forward[0] * 200.0 - 8.0, forward[1] * 200.0 - 8.0, -40.0);
      const maxs = new Vector(forward[0] * 200.0 + 8.0, forward[1] * 200.0 + 8.0, -24.0);
      const before = Camera.CullBox(mins, maxs);

      Camera.BeginMirror(WATER.normal, WATER.dist);
      assert.ok(Camera.CullBox(mins, maxs), 'the mirror culls the box');
      Camera.EndMirror();

      assert.equal(Camera.CullBox(mins, maxs), before);
    });

    void test('EndMirror gives the view back its eye, rotation, projection and frustum', () => {
      const before = {
        vieworg: [...Camera.refdef.vieworg],
        rotation: [...Camera.rotation],
        perspective: [...Camera.perspective],
        frustum: Camera.frustum.map((plane) => [...plane.normal, plane.dist]),
      };

      Camera.BeginMirror(WATER.normal, WATER.dist);
      Camera.EndMirror();

      assert.equal(Camera.mirrored, false);
      assert.deepEqual([...Camera.refdef.vieworg], before.vieworg);
      assert.deepEqual(Camera.perspective, before.perspective);
      for (const [index, value] of Camera.rotation.entries()) {
        assertNear(value, before.rotation[index], 1e-12);
      }

      for (const [index, plane] of Camera.frustum.entries()) {
        for (const [component, value] of [...plane.normal, plane.dist].entries()) {
          assertNear(value, before.frustum[index][component], 1e-9);
        }
      }
    });
  });
});

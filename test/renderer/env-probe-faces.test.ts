import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';

import Vector from '../../source/shared/Vector.ts';
import { ENV_PROBE_FACE_ANGLES } from '../../source/engine/client/renderer/lighting/EnvProbeBaker.ts';
import Camera from '../../source/engine/client/renderer/scene/Camera.ts';
import { assertNear } from '../support/assertions.ts';

/**
 * The cube map face selection of the GL ES 3.0 specification (table 3.19): for a direction whose major axis is `ma`,
 * the texture coordinates of the face are `(sc / |ma| + 1) / 2` and `(tc / |ma| + 1) / 2`, with the first row of the
 * image at t = 0.
 */
const FACES: readonly { name: string; major: (d: Vector) => number; sc: (d: Vector) => number; tc: (d: Vector) => number }[] = [
  { name: 'POSITIVE_X', major: (d) => d[0], sc: (d) => -d[2], tc: (d) => -d[1] },
  { name: 'NEGATIVE_X', major: (d) => -d[0], sc: (d) => d[2], tc: (d) => -d[1] },
  { name: 'POSITIVE_Y', major: (d) => d[1], sc: (d) => d[0], tc: (d) => d[2] },
  { name: 'NEGATIVE_Y', major: (d) => -d[1], sc: (d) => d[0], tc: (d) => -d[2] },
  { name: 'POSITIVE_Z', major: (d) => d[2], sc: (d) => d[0], tc: (d) => -d[1] },
  { name: 'NEGATIVE_Z', major: (d) => -d[2], sc: (d) => -d[0], tc: (d) => -d[1] },
];

/**
 * A direction inside the cone of a face, as an offset on the plane one unit in front of its center.
 * @param face Index of the face.
 * @param u Offset along the s axis of the face, -1 to 1.
 * @param v Offset along the t axis of the face, -1 to 1.
 * @returns A world direction, not normalized.
 */
function directionInFace(face: number, u: number, v: number): Vector {
  const d = new Vector();
  const axis = face >> 1;
  const sign = face % 2 === 0 ? 1 : -1;

  d[axis] = sign;

  const others = [0, 1, 2].filter((index) => index !== axis);

  d[others[0]] = u;
  d[others[1]] = v;

  return d;
}

/**
 * The view of the engine: the rotation of `Camera.UpdateMatrices` (uploaded column-major as `uViewAngles`) and the
 * projection of the brush vertex shader, `gl_Position = uPerspective * vec4(position.xz, -position.y, 1)`.
 * @returns The normalized device coordinates of a world direction seen from the origin, `null` behind the eye.
 */
function project(direction: Vector): [number, number] | null {
  const m = Camera.rotation;
  const p = [0, 1, 2].map((row) => m[row] * direction[0] + m[3 + row] * direction[1] + m[6 + row] * direction[2]);
  const clip = [Camera.perspective[0] * p[0], Camera.perspective[5] * p[2], Camera.perspective[11] * -p[1]];

  return clip[2] > 0 ? [clip[0] / clip[2], clip[1] / clip[2]] : null;
}

void describe('probe face angles', () => {
  const saved = { origin: Camera.refdef.vieworg.copy(), angles: Camera.refdef.viewangles.copy(), p0: Camera.perspective[0], p5: Camera.perspective[5] };

  afterEach(() => {
    Camera.refdef.vieworg.set(saved.origin);
    Camera.refdef.viewangles.set(saved.angles);
    Camera.perspective[0] = saved.p0;
    Camera.perspective[5] = saved.p5;
    Camera.UpdateMatrices();
  });

  void test('has the six faces', () => {
    assert.equal(ENV_PROBE_FACE_ANGLES.length, 6);
    assert.equal(FACES.length, 6);
  });

  // The bug this catches: a face rendered mirrored or rotated, invisible until someone stands on a reflective floor.
  for (const [face, { name, major, sc, tc }] of FACES.entries()) {
    void test(`${name} puts every direction of its cone where the cube map lookup reads it`, () => {
      Camera.refdef.vieworg.setTo(0, 0, 0);
      Camera.refdef.viewangles.setTo(...ENV_PROBE_FACE_ANGLES[face]);
      Camera.UpdateProjection(90, 1);
      Camera.UpdateMatrices();

      for (const [u, v] of [[0, 0], [0.7, 0.2], [-0.5, 0.9], [0.9, -0.8], [-0.85, -0.35]]) {
        const direction = directionInFace(face, u, v);

        assert.ok(major(direction) > 0, 'the direction is in the cone of the face');

        const ndc = project(direction);

        assert.notEqual(ndc, null, `${name} sees the direction`);
        assertNear(ndc![0], sc(direction) / major(direction), 1e-5);
        assertNear(ndc![1], tc(direction) / major(direction), 1e-5);
      }
    });
  }

  void test('the check can fail: the angles of another face do not satisfy it', () => {
    Camera.refdef.vieworg.setTo(0, 0, 0);
    Camera.refdef.viewangles.setTo(...ENV_PROBE_FACE_ANGLES[1]);
    Camera.UpdateProjection(90, 1);
    Camera.UpdateMatrices();

    // a direction of the POSITIVE_X cone is behind the camera that looks through NEGATIVE_X
    assert.equal(project(directionInFace(0, 0, 0)), null);
  });
});

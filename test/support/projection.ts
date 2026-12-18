import Camera from '../../source/engine/client/renderer/scene/Camera.ts';
import type Vector from '../../source/shared/Vector.ts';

/**
 * Projects a point as the vertex shaders do, `uPerspective * vec4(v.x, v.z, -v.y, 1.0)` with
 * `v = uViewAngles * (point - uViewOrigin)`, with the camera as it is set (`Camera.rotation`, `Camera.perspective`).
 * @param point A point in world space.
 * @returns Its normalized device coordinates.
 */
export function projectToDevice(point: Vector): [number, number, number] {
  const r = Camera.rotation;
  const p = Camera.perspective;
  const [dx, dy, dz] = [point[0] - Camera.refdef.vieworg[0], point[1] - Camera.refdef.vieworg[1], point[2] - Camera.refdef.vieworg[2]];
  const [right, forward, up] = [
    r[0] * dx + r[3] * dy + r[6] * dz,
    r[1] * dx + r[4] * dy + r[7] * dz,
    r[2] * dx + r[5] * dy + r[8] * dz,
  ];
  const eye = [right, up, -forward];
  const clip = [0, 1, 2, 3].map((row) => p[row] * eye[0] + p[row + 4] * eye[1] + p[row + 8] * eye[2] + p[row + 12]);

  return [clip[0] / clip[3], clip[1] / clip[3], clip[2] / clip[3]];
}

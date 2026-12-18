import Vector from '../../../../shared/Vector.ts';
import { Plane, type PlaneSignBits } from '../../../common/model/BaseModel.ts';

/** The part of the screen the 3D view is drawn into, in virtual screen pixels. */
export interface RefdefRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Where the view is, which way it looks and how wide it sees. */
export interface RefdefState {
  vrect: RefdefRect;
  vieworg: Vector;
  viewangles: Vector;
  fov_x: number;
  fov_y: number;
}

type Vec4 = [number, number, number, number];

/** The third row of the projection, which maps view depth to window depth: a near plane at 4 units, a far one at 65536. */
const DEPTH_SCALE = -65540.0 / 65532.0;
const DEPTH_OFFSET = -524288.0 / 65532.0;

/** The `type` of a plane that `Vector.boxOnPlaneSide` tests with its sign bits, not along one axis. */
const PLANE_TYPE_ANY = 5;

/**
 * A rectangle of the view in 0..1, with y going up like the framebuffer and `gl_FragCoord`.
 */
export interface ScreenRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * The view of the current frame: the refdef that `FirstPersonView` and `Viewport` fill in, the vectors, frustum and matrices derived
 * from it, and the queries that depend on them (culling a box, projecting a point to the screen).
 *
 * The derived state is rebuilt by explicit calls, in the order the frame needs them: the view vectors and the
 * matrices once the refdef is final (`UpdateView`), the frustum when the scene starts (`SetFrustum`).
 */
class Camera {
  /** Forward, up and right unit vectors of the view. Replaced by `UpdateView`, so never hold on to them. */
  static vpn = new Vector();
  static vup = new Vector();
  static vright = new Vector();

  /** The view as `FirstPersonView` and `Viewport` set it. Nothing else assigns to it, they change its members in place. */
  static readonly refdef: RefdefState = {
    vrect: {
      x: 0,
      y: 0,
      width: 0,
      height: 0,
    },
    vieworg: new Vector(),
    viewangles: new Vector(),
    fov_x: 0,
    fov_y: 0,
  };

  /** Left, right, bottom and top plane of the view frustum. */
  static readonly frustum: Plane[] = [
    new Plane(new Vector(), 0),
    new Plane(new Vector(), 0),
    new Plane(new Vector(), 0),
    new Plane(new Vector(), 0),
  ];

  /**
   * A plane {@link Camera.CullBox} culls against besides the frustum, `null` for none: while the view is mirrored
   * ({@link Camera.BeginMirror}) the mirror, so nothing behind it is drawn.
   */
  static #clipPlane: Plane | null = null;

  /** Where the eye was before {@link Camera.BeginMirror}, `null` while the view is not mirrored. */
  static #unmirroredOrigin: Vector | null = null;

  /** The 4x4 rotation of the view (`uViewAngles` without the translation), `null` before the first frame. */
  static viewMatrix: number[] | null = null;

  /** The projection matrix in use, `null` before the first frame. */
  static projectionMatrix: number[] | null = null;

  /** The 3x3 rotation that goes into the `uViewAngles` uniform of every program. */
  static rotation: number[] = [];

  /**
   * The projection matrix. Only `UpdateProjection` writes its two scale entries, when the field of view changes, and
   * only `BeginMirror` its third row, which `EndMirror` puts back; everything else only reads it.
   */
  static readonly perspective = [
    0.0, 0.0, 0.0, 0.0,
    0.0, 0.0, 0.0, 0.0,
    0.0, 0.0, DEPTH_SCALE, -1.0,
    0.0, 0.0, DEPTH_OFFSET, 0.0,
  ];

  /**
   * Sets the two scale entries of the projection matrix for a vertical field of view and the aspect ratio of
   * the area that is drawn. The view model is drawn with a narrower field of view than the world, so the matrix is
   * written twice a frame.
   * @param fovY Vertical field of view in degrees.
   * @param aspect Width over height of the area the view is drawn into.
   */
  static UpdateProjection(fovY: number, aspect: number): void {
    const ymax = 4.0 * Math.tan(fovY * Math.PI / 360.0);

    Camera.perspective[0] = 4.0 / (ymax * aspect);
    Camera.perspective[5] = 4.0 / ymax;
  }

  /**
   * Derives the forward, right and up vectors and the view rotation from the view angles, and takes the projection
   * matrix into use. Run once per frame after the refdef is final (`FirstPersonView.CalcRefdef`, the game's
   * `updateRefDef` and the chase camera have all had their say), and wherever the view angles are put back. The two
   * are derived together: everything drawn before `R.SetupGL` (the mirrored views, the ranking of their candidates)
   * reads the rotation, and one derived a frame late shows a picture that lags the view.
   */
  static UpdateView(): void {
    const { forward, right, up } = Camera.refdef.viewangles.angleVectors();
    [Camera.vpn, Camera.vright, Camera.vup] = [forward, right, up];
    Camera.#updateMatrices();
  }

  /**
   * Builds the four frustum planes from the view vectors, the field of view and the view origin.
   */
  static SetFrustum(): void {
    if (Camera.vup.isOrigin() || Camera.vright.isOrigin() || Camera.vpn.isOrigin()) { // can’t set frustum with these
      return;
    }

    const { refdef, frustum } = Camera;

    frustum[0].normal = Camera.vup.rotatePointAroundVector(Camera.vpn, -(90.0 - refdef.fov_x * 0.5));
    frustum[1].normal = Camera.vup.rotatePointAroundVector(Camera.vpn, 90.0 - refdef.fov_x * 0.5);
    frustum[2].normal = Camera.vright.rotatePointAroundVector(Camera.vpn, 90.0 - refdef.fov_y * 0.5);
    frustum[3].normal = Camera.vright.rotatePointAroundVector(Camera.vpn, -(90.0 - refdef.fov_y * 0.5));

    for (let i = 0; i < 4; i++) {
      const out = frustum[i];
      out.type = PLANE_TYPE_ANY;
      out.dist = refdef.vieworg.dot(out.normal);
      out.signbits = Camera.#signbitsOf(out.normal);
    }
  }

  /**
   * @param normal A plane's normal.
   * @returns The sign bits `Vector.boxOnPlaneSide` picks the box's corners with: 1, 2 and 4 for a negative x, y and z.
   */
  static #signbitsOf(normal: Vector): PlaneSignBits {
    return ((normal[0] < 0.0 ? 1 : 0) + (normal[1] < 0.0 ? 2 : 0) + (normal[2] < 0.0 ? 4 : 0)) as PlaneSignBits;
  }

  /**
   * Whether a box is entirely outside of the view frustum, or behind the {@link Camera.#clipPlane}.
   * @returns True when the box can be skipped.
   */
  static CullBox(mins: Vector, maxs: Vector): boolean {
    if (Vector.boxOnPlaneSide(mins, maxs, Camera.frustum[0]) === 2) {
      return true;
    }
    if (Vector.boxOnPlaneSide(mins, maxs, Camera.frustum[1]) === 2) {
      return true;
    }
    if (Vector.boxOnPlaneSide(mins, maxs, Camera.frustum[2]) === 2) {
      return true;
    }
    if (Vector.boxOnPlaneSide(mins, maxs, Camera.frustum[3]) === 2) {
      return true;
    }
    return Camera.#clipPlane !== null && Vector.boxOnPlaneSide(mins, maxs, Camera.#clipPlane) === 2;
  }

  /**
   * Turns the view into its mirror image about a plane, for a picture of what a mirror shows (`PlanarReflections`):
   * the eye and the view axes reflected, the rotation the programs get with them, the frustum, and the plane as the
   * near plane of the projection and as the {@link Camera.#clipPlane}, so that nothing behind the mirror is drawn or
   * covers what is in front of it. WebGL 2 has no user clip planes; the projection's third row is replaced instead
   * (Lengyel's oblique near plane, as FTE's `R_ObliqueNearClip`), which keeps a point's place on the screen and bends
   * the depth: nothing drawn while the view is mirrored may turn depth back into a distance (`depth.glsl`).
   *
   * The rotation has a determinant of -1, so every triangle winds the other way round on the screen: the caller flips
   * `gl.frontFace`. The view angles keep the real view; nothing may rebuild the vectors or matrices from them
   * (`UpdateView`) until {@link Camera.EndMirror}. A mirror point on the plane is where the
   * real view sees it, on the same pixel.
   * @param normal The plane's unit normal, facing the eye.
   * @param dist The plane's distance from the origin along the normal.
   */
  static BeginMirror(normal: Vector, dist: number): void {
    console.assert(Camera.#unmirroredOrigin === null, 'the view is mirrored once at a time');
    console.assert(normal.dot(Camera.refdef.vieworg) - dist > 0.0, 'the eye is in front of the mirror');

    const { refdef } = Camera;

    Camera.#unmirroredOrigin = refdef.vieworg.copy();
    Camera.#reflectPoint(refdef.vieworg, normal, dist);
    Camera.vpn = Camera.#reflectDirection(Camera.vpn.copy(), normal);
    Camera.vright = Camera.#reflectDirection(Camera.vright.copy(), normal);
    Camera.vup = Camera.#reflectDirection(Camera.vup.copy(), normal);

    // the rows of the rotation (right, forward and up, see #updateMatrices) are directions too
    const rotation = Camera.rotation.slice();
    const row = new Vector();

    for (let i = 0; i < 3; i++) {
      Camera.#reflectDirection(row.setTo(rotation[i], rotation[i + 3], rotation[i + 6]), normal);
      rotation[i] = row[0];
      rotation[i + 3] = row[1];
      rotation[i + 6] = row[2];
    }

    Camera.#takeRotation(rotation);
    Camera.SetFrustum();
    Camera.#clipNearTo(normal, dist);

    const clipPlane = new Plane(normal.copy(), dist);

    clipPlane.type = PLANE_TYPE_ANY;
    clipPlane.signbits = Camera.#signbitsOf(normal);
    Camera.#clipPlane = clipPlane;
  }

  /**
   * Gives the view back what {@link Camera.BeginMirror} took: the eye, the vectors and matrices of the view angles, the
   * projection's near plane, no clip plane.
   */
  static EndMirror(): void {
    console.assert(Camera.#unmirroredOrigin !== null, 'the view is mirrored');

    Camera.refdef.vieworg.set(Camera.#unmirroredOrigin!);
    Camera.#unmirroredOrigin = null;
    Camera.#clipPlane = null;
    Camera.perspective[2] = 0.0;
    Camera.perspective[6] = 0.0;
    Camera.perspective[10] = DEPTH_SCALE;
    Camera.perspective[14] = DEPTH_OFFSET;
    Camera.UpdateView();
    Camera.SetFrustum();
  }

  /**
   * Whether the view is mirrored, between {@link Camera.BeginMirror} and {@link Camera.EndMirror}.
   * @returns True while it is.
   */
  static get mirrored(): boolean {
    return Camera.#unmirroredOrigin !== null;
  }

  /**
   * Moves a point to its mirror image about a plane, in place.
   * @returns The point.
   */
  static #reflectPoint(point: Vector, normal: Vector, dist: number): Vector {
    const distance = point.dot(normal) - dist;

    point[0] -= 2.0 * distance * normal[0];
    point[1] -= 2.0 * distance * normal[1];
    point[2] -= 2.0 * distance * normal[2];

    return point;
  }

  /**
   * Turns a direction into its mirror image about a plane through the origin, in place.
   * @returns The direction.
   */
  static #reflectDirection(direction: Vector, normal: Vector): Vector {
    return Camera.#reflectPoint(direction, normal, 0.0);
  }

  /**
   * Replaces the third row of the projection so that its near plane is a plane of the world: what lies behind the plane
   * falls behind the near plane and is clipped, and the far plane tilts with it (Lengyel, "Oblique View Frustum Depth
   * Projection and Clipping", 2005). The view and the rotation have to be the ones drawn with.
   * @param normal The plane's unit normal; the eye is behind it, what is to be kept in front of it.
   * @param dist The plane's distance from the origin along the normal.
   */
  static #clipNearTo(normal: Vector, dist: number): void {
    const rotation = Camera.rotation;
    const projection = Camera.perspective;

    // the plane in the projection's eye space, (x, z, -y) of the view space the rotation leads to
    const right = rotation[0] * normal[0] + rotation[3] * normal[1] + rotation[6] * normal[2];
    const forward = rotation[1] * normal[0] + rotation[4] * normal[1] + rotation[7] * normal[2];
    const up = rotation[2] * normal[0] + rotation[5] * normal[1] + rotation[8] * normal[2];
    const plane = [right, up, -forward, normal.dot(Camera.refdef.vieworg) - dist];

    // the corner of the view volume opposite the plane, in eye space; the far plane is made to pass through it
    const corner = [
      (Math.sign(plane[0]) + projection[8]) / projection[0],
      (Math.sign(plane[1]) + projection[9]) / projection[5],
      -1.0,
      (1.0 + projection[10]) / projection[14],
    ];
    const scale = 2.0 / (plane[0] * corner[0] + plane[1] * corner[1] + plane[2] * corner[2] + plane[3] * corner[3]);

    projection[2] = plane[0] * scale;
    projection[6] = plane[1] * scale;
    projection[10] = plane[2] * scale + 1.0;
    projection[14] = plane[3] * scale;
  }

  /**
   * Rebuilds the view rotation from the view angles and takes the projection matrix into use. The programs get
   * them through `FrameUniforms.Upload()`, `WorldToScreen` reads them from here.
   */
  static #updateMatrices(): void {
    const viewangles = [
      Camera.refdef.viewangles[0] * Math.PI / 180.0,
      (Camera.refdef.viewangles[1] - 90.0) * Math.PI / -180.0,
      Camera.refdef.viewangles[2] * Math.PI / -180.0,
    ];
    const sp = Math.sin(viewangles[0]);
    const cp = Math.cos(viewangles[0]);
    const sy = Math.sin(viewangles[1]);
    const cy = Math.cos(viewangles[1]);
    const sr = Math.sin(viewangles[2]);
    const cr = Math.cos(viewangles[2]);
    Camera.#takeRotation([
      cr * cy + sr * sp * sy,		cp * sy,	-sr * cy + cr * sp * sy,
      cr * -sy + sr * sp * cy,	cp * cy,	-sr * -sy + cr * sp * cy,
      sr * cp,					-sp,		cr * cp,
    ]);
  }

  /**
   * Takes a rotation into use with the projection matrix.
   * @param rotation The 3x3 rotation, as `uViewAngles` gets it.
   */
  static #takeRotation(rotation: number[]): void {
    Camera.rotation = rotation;
    Camera.viewMatrix = [
      rotation[0], rotation[1], rotation[2], 0.0,
      rotation[3], rotation[4], rotation[5], 0.0,
      rotation[6], rotation[7], rotation[8], 0.0,
      0.0,         0.0,         0.0,         1.0,
    ];

    Camera.projectionMatrix = Camera.perspective;
  }

  static #multiplyMatrixVec4(m: number[], v: Vec4): Vec4 {
    return [
      m[0]*v[0] + m[4]*v[1] + m[8]*v[2] + m[12]*v[3],
      m[1]*v[0] + m[5]*v[1] + m[9]*v[2] + m[13]*v[3],
      m[2]*v[0] + m[6]*v[1] + m[10]*v[2] + m[14]*v[3],
      m[3]*v[0] + m[7]*v[1] + m[11]*v[2] + m[15]*v[3],
    ];
  }

  /**
   * Sets a rectangle to the whole view.
   */
  static WholeScreen(out: ScreenRect): void {
    out.x0 = 0.0;
    out.y0 = 0.0;
    out.x1 = 1.0;
    out.y1 = 1.0;
  }

  /**
   * The rectangle of the view that a box in world space covers. A box with a corner behind the eye has no such
   * rectangle, what is left of it reaches beyond the screen, so it covers the whole view. A box that is off-screen
   * comes out empty, with `x1 <= x0` or `y1 <= y0`.
   * @param mins Lower corner in world units.
   * @param maxs Upper corner in world units.
   * @param out Filled with the rectangle, clamped to the view.
   */
  static ScreenBounds(mins: Vector, maxs: Vector, out: ScreenRect): void {
    const view = Camera.viewMatrix!;
    const projection = Camera.projectionMatrix!;
    const origin = Camera.refdef.vieworg;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;

    console.assert(view !== null && projection !== null, 'matrices required');

    for (let corner = 0; corner < 8; corner++) {
      const dx = ((corner & 1) !== 0 ? maxs[0] : mins[0]) - origin[0];
      const dy = ((corner & 2) !== 0 ? maxs[1] : mins[1]) - origin[1];
      const dz = ((corner & 4) !== 0 ? maxs[2] : mins[2]) - origin[2];
      const viewX = view[0] * dx + view[4] * dy + view[8] * dz;
      const viewY = view[1] * dx + view[5] * dy + view[9] * dz;
      const viewZ = view[2] * dx + view[6] * dy + view[10] * dz;

      // the same swizzle as WorldToScreen: gl_Position = projection * vec4(x, z, -y, 1.0)
      const clipX = projection[0] * viewX + projection[4] * viewZ - projection[8] * viewY + projection[12];
      const clipY = projection[1] * viewX + projection[5] * viewZ - projection[9] * viewY + projection[13];
      const clipW = projection[3] * viewX + projection[7] * viewZ - projection[11] * viewY + projection[15];

      if (clipW <= 0.0) {
        Camera.WholeScreen(out);
        return;
      }

      x0 = Math.min(x0, clipX / clipW);
      y0 = Math.min(y0, clipY / clipW);
      x1 = Math.max(x1, clipX / clipW);
      y1 = Math.max(y1, clipY / clipW);
    }

    out.x0 = Math.min(Math.max((x0 + 1.0) * 0.5, 0.0), 1.0);
    out.y0 = Math.min(Math.max((y0 + 1.0) * 0.5, 0.0), 1.0);
    out.x1 = Math.min(Math.max((x1 + 1.0) * 0.5, 0.0), 1.0);
    out.y1 = Math.min(Math.max((y1 + 1.0) * 0.5, 0.0), 1.0);
  }

  /**
   * Convert a world-space position into screen coordinates.
   * @returns Screen coordinates or null when the point is off-screen.
   */
  static WorldToScreen(origin: Vector): Vector | null {
    const projectionMatrix = Camera.projectionMatrix;
    const viewMatrix = Camera.viewMatrix; // This is uViewAngles — rotation only

    if (projectionMatrix === null || viewMatrix === null) {
      return null;
    }

    // world-space delta from camera
    const delta = [
      origin[0] - Camera.refdef.vieworg[0],
      origin[1] - Camera.refdef.vieworg[1],
      origin[2] - Camera.refdef.vieworg[2],
    ];

    // Apply view rotation
    const x =
      viewMatrix[0] * delta[0] +
      viewMatrix[4] * delta[1] +
      viewMatrix[8] * delta[2];
    const y =
      viewMatrix[1] * delta[0] +
      viewMatrix[5] * delta[1] +
      viewMatrix[9] * delta[2];
    const z =
      viewMatrix[2] * delta[0] +
      viewMatrix[6] * delta[1] +
      viewMatrix[10] * delta[2];

    // Mimic gl_Position = projection * vec4(xz, -y, 1.0)
    const posVec = [x, z, -y, 1.0]; // Swizzle + flip Y

    const clip = Camera.#multiplyMatrixVec4(projectionMatrix, posVec as Vec4);

    // If the clip space W coordinate is zero, we can't convert to NDC
    if (clip[3] === 0) {
      return null;
    }

    const ndc = [
      clip[0] / clip[3],
      clip[1] / clip[3],
      clip[2] / clip[3],
    ];

    if (clip[3] > 0 && ndc[0] >= -1 && ndc[0] <= 1 && ndc[1] >= -1 && ndc[1] <= 1 && ndc[2] >= 0 && ndc[2] <= 1) {
      return new Vector(
        Camera.refdef.vrect.x + (ndc[0] + 1) * 0.5 * Camera.refdef.vrect.width,
        Camera.refdef.vrect.y + (1 - ndc[1]) * 0.5 * Camera.refdef.vrect.height,
        ndc[2],
      );
    }

    return null;
  }
}

export default Camera;

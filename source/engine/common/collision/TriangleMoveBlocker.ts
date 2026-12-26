import type Vector from '../../../shared/Vector.ts';
import type { CollisionEdict, PlayerMoveBlocker } from './CollisionContracts.ts';
import type { TriangleCollisionAdapter, TriangleCollisionState } from './CollisionStates.ts';

import { DIST_EPSILON, Trace } from '../Pmove.ts';
import { CollisionTriangle, TriangleTraceContext } from './CollisionStates.ts';

/** Axes shorter than this come from parallel edges and separate nothing. */
const MIN_AXIS_LENGTH = 1e-6;

/** How much later a box has to enter along another axis than along the triangle's normal for that axis to be the plane it hits. */
const FACE_PREFERENCE = 1e-6;

/** The three axes of the moving box. */
const BOX_AXES: ReadonlyArray<readonly [number, number, number]> = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];

/**
 * A `SOLID_MESH` entity as player movement meets it: the triangles the entity is traced as anywhere else
 * (`EntityCollision`), against the whole box of the player.
 *
 * `EntityCollision` asks whether the middle of a face's shadow lies on the triangle, which is enough for shots. A player
 * leans on edges and corners and slides around them, so here a box is swept against each triangle by the separating axis
 * test, which is exact. A mesh is one-sided: whoever is inside of it gets out.
 */
export class TriangleMoveBlocker<TEdict extends CollisionEdict> implements PlayerMoveBlocker {
  readonly #state: TriangleCollisionState<TEdict>;
  readonly #time: number;
  #adapter: TriangleCollisionAdapter | null | undefined = undefined;
  /** The triangles in the world, `null` for one without an area. The entity stands still while a player moves. */
  readonly #triangles = new Map<number, CollisionTriangle | null>();

  // Scrap of the triangle that is looked at.
  #enter = 0;
  #exit = 0;
  #depth = 0;
  readonly #enterNormal = [0, 0, 0];
  readonly #depthNormal = [0, 0, 0];

  /**
   * @param state The entity with its model. Its pose is built when the first move comes near.
   * @param time Time that picks the pose of a frame group.
   */
  constructor(state: TriangleCollisionState<TEdict>, time: number) {
    this.#state = state;
    this.#time = time;
  }

  tracePlayerMove(start: Vector, end: Vector, mins: Vector, maxs: Vector): Trace {
    const trace = new Trace();

    trace.allsolid = false;
    trace.endpos.set(end);

    const context = this.#createContext(start, end, mins, maxs);

    if (context === null) {
      return trace;
    }

    const { moveDir } = context;

    for (const index of context.iterateCandidateTriangleIndices()) {
      const triangle = this.#getTriangle(context, index);

      // Nothing stops a move out of the mesh or along the triangle.
      if (triangle === null || triangle.getApproach(moveDir) <= 0.0 || !this.#sweep(context, triangle)) {
        continue;
      }

      const isInside = this.#enter < 0.0;
      const normal = isInside ? this.#depthNormal : this.#enterNormal;
      const approach = -(moveDir[0] * normal[0] + moveDir[1] * normal[1] + moveDir[2] * normal[2]);

      // Rounding a position for the network, or a pose that changed, can put the player a little into a triangle. That
      // must neither trap them nor let them through: they may go any way but further in.
      if (approach <= 0.0) {
        continue;
      }

      const fraction = isInside ? 0.0 : Math.max(0.0, this.#enter - DIST_EPSILON / approach);

      if (fraction < trace.fraction) {
        trace.fraction = fraction;
        trace.plane.normal.setTo(normal[0], normal[1], normal[2]);
      }
    }

    if (trace.fraction < 1.0) {
      trace.endpos.set(context.getTraceEndAtFraction(trace.fraction));
      trace.plane.dist = trace.plane.normal.dot(trace.endpos);
    }

    return trace;
  }

  testPlayerPosition(position: Vector, mins: Vector, maxs: Vector): boolean {
    const context = this.#createContext(position, position, mins, maxs);

    if (context === null) {
      return true;
    }

    for (const index of context.iterateCandidateTriangleIndices()) {
      const triangle = this.#getTriangle(context, index);

      if (triangle !== null && this.#sweep(context, triangle)) {
        return false;
      }
    }

    return true;
  }

  #createContext(start: Vector, end: Vector, mins: Vector, maxs: Vector): TriangleTraceContext<TEdict> | null {
    if (this.#adapter === undefined) {
      this.#adapter = this.#state.createTriangleAdapter(this.#time);
    }

    if (this.#adapter === null || this.#adapter.triangleCount === 0) {
      return null;
    }

    return new TriangleTraceContext(this.#state.ent, this.#adapter, start, mins, maxs, end);
  }

  #getTriangle(context: TriangleTraceContext<TEdict>, index: number): CollisionTriangle | null {
    let triangle = this.#triangles.get(index);

    if (triangle === undefined) {
      triangle = CollisionTriangle.fromTraceContext(context, index);
      this.#triangles.set(index, triangle);
    }

    return triangle;
  }

  /**
   * Moves the box against one triangle. Leaves behind when the box enters it, in shares of the move, and against which plane;
   * less than 0 for a box that touches it already, then `#depthNormal` is the shortest way out.
   * @returns False when the box stays clear of the triangle.
   */
  #sweep(context: TriangleTraceContext<TEdict>, triangle: CollisionTriangle): boolean {
    this.#enter = -Infinity;
    this.#exit = Infinity;
    this.#depth = Infinity;

    const { v0, v1, v2, normal } = triangle;

    if (!this.#sweepAxis(context, triangle, normal[0], normal[1], normal[2], true)) {
      return false;
    }

    for (const axis of BOX_AXES) {
      if (!this.#sweepAxis(context, triangle, axis[0], axis[1], axis[2])) {
        return false;
      }
    }

    return this.#sweepEdge(context, triangle, v0, v1) && this.#sweepEdge(context, triangle, v1, v2) && this.#sweepEdge(context, triangle, v2, v0);
  }

  /**
   * Sweeps along the axes across one edge of the triangle and each edge of the box.
   * @returns False when one of them separates the two.
   */
  #sweepEdge(context: TriangleTraceContext<TEdict>, triangle: CollisionTriangle, from: Vector, to: Vector): boolean {
    const x = to[0] - from[0];
    const y = to[1] - from[1];
    const z = to[2] - from[2];

    for (const [boxX, boxY, boxZ] of BOX_AXES) {
      const crossX = y * boxZ - z * boxY;
      const crossY = z * boxX - x * boxZ;
      const crossZ = x * boxY - y * boxX;
      const length = Math.sqrt(crossX * crossX + crossY * crossY + crossZ * crossZ);

      if (length < MIN_AXIS_LENGTH) {
        continue;
      }

      if (!this.#sweepAxis(context, triangle, crossX / length, crossY / length, crossZ / length)) {
        return false;
      }
    }

    return true;
  }

  /**
   * Narrows down when the box and the triangle overlap by one axis of unit length.
   * @returns False when the two never overlap along the axis during the move, or not while they do along the others.
   */
  #sweepAxis(context: TriangleTraceContext<TEdict>, triangle: CollisionTriangle, x: number, y: number, z: number, isFace = false): boolean {
    const { startCenter, boxExtents, moveDir } = context;
    const { v0, v1, v2 } = triangle;
    const corner0 = v0[0] * x + v0[1] * y + v0[2] * z;
    const corner1 = v1[0] * x + v1[1] * y + v1[2] * z;
    const corner2 = v2[0] * x + v2[1] * y + v2[2] * z;
    const radius = boxExtents[0] * Math.abs(x) + boxExtents[1] * Math.abs(y) + boxExtents[2] * Math.abs(z);
    const position = startCenter[0] * x + startCenter[1] * y + startCenter[2] * z;
    const speed = moveDir[0] * x + moveDir[1] * y + moveDir[2] * z;
    // how far the box is past the near end and short of the far end of where it touches the triangle
    const pastLow = position - (Math.min(corner0, corner1, corner2) - radius);
    const beforeHigh = Math.max(corner0, corner1, corner2) + radius - position;

    if (speed === 0.0) {
      if (pastLow <= 0.0 || beforeHigh <= 0.0) {
        return false;
      }
    } else {
      const enter = speed > 0.0 ? -pastLow / speed : -beforeHigh / -speed;
      const exit = speed > 0.0 ? beforeHigh / speed : pastLow / -speed;

      this.#exit = Math.min(this.#exit, exit);

      if (enter > this.#enter + FACE_PREFERENCE) {
        this.#enter = enter;
        TriangleMoveBlocker.#setNormal(this.#enterNormal, x, y, z, speed > 0.0 ? -1 : 1);
      }

      if (this.#enter >= this.#exit || this.#enter > 1.0 || this.#exit <= 0.0) {
        return false;
      }
    }

    // The way out of a face is in front of it, however far the box is through.
    const depth = isFace ? beforeHigh : Math.min(pastLow, beforeHigh);

    if (depth < this.#depth) {
      this.#depth = depth;
      TriangleMoveBlocker.#setNormal(this.#depthNormal, x, y, z, isFace || beforeHigh <= pastLow ? 1 : -1);
    }

    return true;
  }

  static #setNormal(target: number[], x: number, y: number, z: number, sign: number): void {
    target[0] = x * sign;
    target[1] = y * sign;
    target[2] = z * sign;
  }
}

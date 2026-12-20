import type { Trace as SharedBrushTrace } from '../Pmove.ts';
import type { CollisionEdict } from './CollisionContracts.ts';

import Vector from '../../../shared/Vector.ts';

interface CollisionPlaneSource {
  readonly normal: Vector;
  readonly dist: number;
}

interface CollisionTraceOptions<TEdict extends CollisionEdict> {
  readonly fraction?: number;
  readonly allsolid?: boolean;
  readonly startsolid?: boolean;
  readonly plane?: CollisionPlane;
  readonly ent?: TEdict | null;
  readonly inopen?: boolean;
  readonly inwater?: boolean;
}

export class CollisionPlane {
  normal: Vector;
  dist: number;

  /**
   * @param normal Collision normal.
   * @param dist Plane distance from origin.
   */
  constructor(normal: Vector = new Vector(), dist = 0.0) {
    this.normal = normal;
    this.dist = dist;
  }

  /**
   * @param plane Source plane.
   * @returns Copied collision plane.
   */
  static fromPlane(plane: CollisionPlaneSource): CollisionPlane {
    return new CollisionPlane(plane.normal.copy(), plane.dist);
  }
}

/**
 * The result of a collision trace. Generic on the edict, so a trace hands back the slot of whichever realm traced it
 * (`CollisionTrace<ServerEdict>` on a server, `CollisionTrace<ClientCollisionTarget>` on a client), with no cast.
 */
export class CollisionTrace<TEdict extends CollisionEdict> {
  fraction: number;
  allsolid: boolean;
  startsolid: boolean;
  endpos: Vector;
  plane: CollisionPlane;
  /** What the trace hit, null when it hit nothing or something with no slot (the world of a client). */
  ent: TEdict | null;
  inopen: boolean;
  inwater: boolean;
  /** The joint of a skeletal model whose triangle the trace hit (`SOLID_MESH`), -1 for anything else. */
  joint = -1;

  /**
   * @param endpos Final trace end position.
   * @param options Trace initialization options.
   */
  constructor(endpos: Vector, options: CollisionTraceOptions<TEdict> = {}) {
    this.fraction = options.fraction ?? 1.0;
    this.allsolid = options.allsolid ?? false;
    this.startsolid = options.startsolid ?? false;
    this.endpos = endpos;
    this.plane = options.plane ?? new CollisionPlane();
    this.ent = options.ent ?? null;
    this.inopen = options.inopen ?? false;
    this.inwater = options.inwater ?? false;
  }

  /**
   * @param end End position.
   * @returns Empty trace.
   */
  static empty<TEdict extends CollisionEdict>(end: Vector): CollisionTrace<TEdict> {
    return new CollisionTrace<TEdict>(end.copy());
  }

  /**
   * @param end End position.
   * @returns Hull-initialized trace.
   */
  static hullInitial<TEdict extends CollisionEdict>(end: Vector): CollisionTrace<TEdict> {
    return new CollisionTrace<TEdict>(end.copy(), { allsolid: true });
  }

  /**
   * @param brushTrace Shared brush trace result.
   * @param ent Entity that owns the brush model, handed back when the trace hits it; null for a model without one (the
   * world of a client, a brush model traced at rest).
   * @returns Collision trace, with `allsolid` counted as `startsolid`.
   */
  static fromSharedTrace<TEdict extends CollisionEdict>(brushTrace: SharedBrushTrace, ent: TEdict | null): CollisionTrace<TEdict> {
    const trace = new CollisionTrace<TEdict>(brushTrace.endpos.copy(), {
      fraction: brushTrace.fraction,
      allsolid: brushTrace.allsolid,
      startsolid: brushTrace.startsolid,
      plane: CollisionPlane.fromPlane(brushTrace.plane),
      inopen: brushTrace.inopen,
      inwater: brushTrace.inwater,
    });

    if (trace.allsolid) {
      trace.startsolid = true;
    }

    if (trace.fraction < 1.0 || trace.startsolid) {
      trace.ent = ent;
    }

    return trace;
  }
}

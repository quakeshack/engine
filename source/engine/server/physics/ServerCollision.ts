import type { ServerEdict } from '../Edict.ts';

import Vector from '../../../shared/Vector.ts';
import * as Defs from '../../../shared/Defs.ts';
import type { CollisionModelSource } from '../../common/CollisionModelSource.ts';
import { EntityCollision } from '../../common/collision/EntityCollision.ts';
import type { CollisionTrace } from '../../common/collision/CollisionTrace.ts';
import { MoveClip } from './MoveClip.ts';
import type { Octree } from '../../../shared/Octree.ts';
import type { EntityHulls } from '../../common/collision/EntityHulls.ts';
import type { ConsoleOutput } from '../../common/Services.ts';

interface TraceExtents {
  readonly mins: Vector;
  readonly maxs: Vector;
}

/**
 * What the collision of a server needs from it: its entities and its time, a console, and the spatial tree and the
 * hulls of its area. A `Server` is one. Every member is read at the time of a trace, a map change replaces them.
 */
export interface CollisionHost {
  readonly server: {
    readonly edicts: readonly ServerEdict[];
    readonly time: number;
  };
  readonly con: Pick<ConsoleOutput, 'DPrint' | 'PrintWarning'>;
  readonly area: {
    readonly tree: Octree<ServerEdict> | null;
    readonly hulls: EntityHulls;
  };
}

/**
 * The collision of a server: the narrow phase of `EntityCollision` plus the broad phase, which finds the entities a
 * move may touch in the area's tree, skips the ones the move ignores (its owner, triggers, ...) and keeps the nearest
 * hit (`move`).
 */
export class ServerCollision extends EntityCollision<ServerEdict> {
  static readonly MISSILE_MINS = new Vector(-15.0, -15.0, -15.0);
  static readonly MISSILE_MAXS = new Vector(15.0, 15.0, 15.0);

  readonly #sv: CollisionHost;

  /** The entities in the clip box of the current move. Reused: a trace runs no game code, so moves never nest. */
  readonly #touched: ServerEdict[] = [];

  /**
   * @param sv The server whose entities, area and time the traces use.
   * @param modelSource World and models of that server.
   */
  constructor(sv: CollisionHost, modelSource: CollisionModelSource<ServerEdict>) {
    super({
      get con() {
        return sv.con;
      },
      get hulls() {
        return sv.area.hulls;
      },
      get time() {
        return sv.server?.time ?? 0.0;
      },
    }, modelSource);
    this.#sv = sv;
  }

  /**
   * Emit a developer-only summary for point-trace hits so live repros can
   * distinguish world hull issues from dynamic-entity hits.
   */
  #debugLogPointTraceHit(trace: CollisionTrace<ServerEdict>, start: Vector, end: Vector, mins: Vector, maxs: Vector): void {
    if (!this._isPointTrace(mins, maxs)) {
      return;
    }

    if (trace.ent === null || (trace.fraction >= 1.0 && !trace.startsolid && !trace.allsolid)) {
      return;
    }

    console.assert(trace.ent.entity !== null, 'point trace hit entity must resolve to a live entity');
    const hitEntity = trace.ent.entity!;
    const model = this._getEntityModel(trace.ent);
    const modelName = model !== null
      && typeof model === 'object'
      && 'name' in model
      && typeof model.name === 'string'
      ? model.name
      : '<none>';
    const classname = typeof hitEntity.classname === 'string' ? hitEntity.classname : '<no classname>';

    this.#sv.con.DPrint(
      `ServerCollision.move point trace hit ent=${trace.ent.num} classname=${classname} solid=${hitEntity.solid} movetype=${hitEntity.movetype} `
      + `modelindex=${hitEntity.modelindex} model=${modelName} fraction=${trace.fraction.toFixed(4)} `
      + `start=(${start[0].toFixed(1)} ${start[1].toFixed(1)} ${start[2].toFixed(1)}) `
      + `end=(${end[0].toFixed(1)} ${end[1].toFixed(1)} ${end[2].toFixed(1)}) `
      + `endpos=(${trace.endpos[0].toFixed(1)} ${trace.endpos[1].toFixed(1)} ${trace.endpos[2].toFixed(1)})\n`,
    );
  }

  /**
   * Select the extents used to trace against a touched entity.
   * Missiles expand only against monsters.
   * @returns The mins and maxs used for the narrow-phase trace.
   */
  #getTouchTraceExtents(clip: MoveClip, touch: ServerEdict): TraceExtents {
    if ((touch.entity!.flags & Defs.flags.FL_MONSTER) !== 0) {
      return { mins: clip.mins2, maxs: clip.maxs2 };
    }

    return { mins: clip.mins, maxs: clip.maxs };
  }

  /**
   * Whether an entity moves through another one, whatever the type of the move: itself, what is not solid, a point entity,
   * its owner and what it owns.
   * @param mover The entity that moves, `null` for a trace without one.
   * @param touch The entity in its way.
   * @returns True when `touch` does not stop it.
   */
  static passesThrough(mover: ServerEdict | null, touch: ServerEdict): boolean {
    const touchEntity = touch.entity!;

    if (touch === mover) {
      return true;
    }

    if (touchEntity.solid === Defs.solid.SOLID_NOT || touchEntity.solid === Defs.solid.SOLID_TRIGGER) {
      return true;
    }

    if (mover === null) {
      return false;
    }

    const moverEntity = mover.entity!;

    if (moverEntity.size[0] && !touchEntity.size[0]) {
      return true;
    }

    if (touchEntity.owner && touchEntity.owner.equals(mover)) {
      return true;
    }

    return Boolean(moverEntity.owner && moverEntity.owner.equals(touch));
  }

  /**
   * Determine whether a touched entity should be skipped before narrow-phase tracing.
   * @returns True when the touched entity should be ignored.
   */
  #shouldSkipTouch(clip: MoveClip, touch: ServerEdict): boolean {
    if (clip.type === Defs.moveTypes.MOVE_NOMONSTERS && touch.entity!.solid !== Defs.solid.SOLID_BSP) {
      return true;
    }

    return ServerCollision.passesThrough(clip.passedict, touch);
  }

  /**
   * Check whether a touched entity overlaps the clip broadphase box.
   * @returns True when the touched entity overlaps the broadphase bounds.
   */
  #touchOverlapsClipBounds(clip: MoveClip, touch: ServerEdict): boolean {
    const touchEntity = touch.entity!;

    return !(
      clip.boxmins[0] > touchEntity.absmax[0]
      || clip.boxmins[1] > touchEntity.absmax[1]
      || clip.boxmins[2] > touchEntity.absmax[2]
      || clip.boxmaxs[0] < touchEntity.absmin[0]
      || clip.boxmaxs[1] < touchEntity.absmin[1]
      || clip.boxmaxs[2] < touchEntity.absmin[2]
    );
  }

  /**
   * Monster step movement expects thick gameplay blockers, not thin triangle shells.
   * Use the entity hull for monster-vs-mesh contacts so oversized monster bounds
   * like OldOne and Boss still block other AI reliably.
   * @returns True when the touched mesh should be clipped through the hull fallback.
   */
  #shouldUseHullFallbackForTouch(clip: MoveClip, touch: ServerEdict): boolean {
    const passedictEntity = clip.passedict?.entity;

    if (passedictEntity === null || passedictEntity === undefined) {
      return false;
    }

    return (passedictEntity.flags & Defs.flags.FL_MONSTER) !== 0
      && touch.entity!.solid === Defs.solid.SOLID_MESH;
  }

  /**
   * Run narrow-phase tracing against a touched entity using the correct extents.
   * @returns The collision trace against the touched entity.
   */
  #traceTouch(clip: MoveClip, touch: ServerEdict): CollisionTrace<ServerEdict> {
    const touchState = this.#shouldUseHullFallbackForTouch(clip, touch)
      ? this._getHullFallbackState(touch)
      : (this._getEntityCollisionState(touch) ?? this._getHullFallbackState(touch));
    const { mins, maxs } = this.#getTouchTraceExtents(clip, touch);
    const trace = this._clipMoveToEntityWithState(touchState, clip.start, mins, maxs, clip.end);

    console.assert(
      Number.isFinite(trace.fraction)
      && Number.isFinite(trace.endpos[0])
      && Number.isFinite(trace.endpos[1])
      && Number.isFinite(trace.endpos[2])
      && Number.isFinite(trace.plane.normal[0])
      && Number.isFinite(trace.plane.normal[1])
      && Number.isFinite(trace.plane.normal[2])
      && Number.isFinite(trace.plane.dist),
      'ServerCollision.#traceTouch produced malformed trace',
    );

    return trace;
  }

  /**
   * Replace the current best clip trace when a touched entity produced a nearer hit. A move that started solid in one
   * entity did so whatever it hits after, as in Quake 2's `SV_ClipMoveToEntities`: without that a monster steps into
   * another one when a third is below it.
   */
  #updateClipTrace(clip: MoveClip, touch: ServerEdict, trace: CollisionTrace<ServerEdict>): void {
    if (trace.allsolid || trace.startsolid || trace.fraction < clip.trace.fraction) {
      trace.ent = touch;
      trace.startsolid ||= clip.trace.startsolid;
      clip.trace = trace;
    }
  }

  /**
   * Fill the broadphase AABB used to query touched entities for a trace.
   */
  #updateClipBounds(clip: MoveClip): void {
    for (let index = 0; index < 3; index++) {
      if (clip.end[index] > clip.start[index]) {
        clip.boxmins[index] = clip.start[index] + clip.mins2[index] - 1.0;
        clip.boxmaxs[index] = clip.end[index] + clip.maxs2[index] + 1.0;
      } else {
        clip.boxmins[index] = clip.end[index] + clip.mins2[index] - 1.0;
        clip.boxmaxs[index] = clip.start[index] + clip.maxs2[index] + 1.0;
      }
    }
  }

  /**
   * Build the clip context used to trace a move through the world and dynamic entities.
   * @returns The initialized move clip context.
   */
  #createMoveClip(
    start: Vector,
    mins: Vector,
    maxs: Vector,
    end: Vector,
    type: Defs.moveTypes,
    passedict: ServerEdict | null,
  ): MoveClip {
    const worldEdict = this.#sv.server.edicts[0];
    const worldState = this._getEntityCollisionState(worldEdict) ?? this._getHullFallbackState(worldEdict);
    const worldTrace = this._clipMoveToEntityWithState(worldState, start, mins, maxs, end);
    console.assert(
      Number.isFinite(worldTrace.fraction)
      && Number.isFinite(worldTrace.endpos[0])
      && Number.isFinite(worldTrace.endpos[1])
      && Number.isFinite(worldTrace.endpos[2])
      && Number.isFinite(worldTrace.plane.normal[0])
      && Number.isFinite(worldTrace.plane.normal[1])
      && Number.isFinite(worldTrace.plane.normal[2])
      && Number.isFinite(worldTrace.plane.dist),
      'ServerCollision.#createMoveClip produced malformed world trace',
    );
    const clip = new MoveClip(
      worldTrace,
      start,
      end,
      mins,
      type === Defs.moveTypes.MOVE_MISSILE ? ServerCollision.MISSILE_MINS : mins,
      maxs,
      type === Defs.moveTypes.MOVE_MISSILE ? ServerCollision.MISSILE_MAXS : maxs,
      type,
      passedict,
    );

    this.#updateClipBounds(clip);

    return clip;
  }

  /**
   * Traces the move against every entity the area's tree finds in the clip box, keeping the nearest hit in the clip.
   */
  #clipToLinks(clip: MoveClip): void {
    console.assert(this.#sv.area.tree !== null, 'collision area tree must be initialized before clipping to links');

    this.#touched.length = 0;

    for (const touch of this.#sv.area.tree!.getItemsInAABB(clip.boxmins, clip.boxmaxs, this.#touched)) {
      if (this.#shouldSkipTouch(clip, touch)) {
        continue;
      }

      if (!this.#touchOverlapsClipBounds(clip, touch)) {
        continue;
      }

      if (clip.trace.allsolid) {
        return;
      }

      const trace = this.#traceTouch(clip, touch);
      this.#updateClipTrace(clip, touch, trace);

      if (clip.trace.allsolid) {
        return;
      }
    }
  }

  /**
   * Fully traces a moving box through the world.
   * @returns The final collision trace for the move.
   */
  move(
    start: Vector,
    mins: Vector,
    maxs: Vector,
    end: Vector,
    type: Defs.moveTypes,
    passedict: ServerEdict | null,
  ): CollisionTrace<ServerEdict> {
    const clip = this.#createMoveClip(start, mins, maxs, end, type, passedict);

    this.#clipToLinks(clip);
    this.#debugLogPointTraceHit(clip.trace, start, end, mins, maxs);
    return clip.trace;
  }

  /**
   * Tests whether an entity is currently stuck in solid geometry.
   * @returns True when the entity starts in solid.
   */
  testEntityPosition(ent: ServerEdict): boolean {
    const entity = ent.entity!;
    const origin = entity.origin.copy();
    return this.move(origin, entity.mins, entity.maxs, origin, 0, ent).startsolid;
  }
}

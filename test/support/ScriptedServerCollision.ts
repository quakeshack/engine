import type Vector from '../../source/shared/Vector.ts';
import type { ServerEdict } from '../../source/engine/server/Edict.ts';
import type { CollisionModelSource } from '../../source/engine/common/CollisionModelSource.ts';
import type { CollisionState, HullCollisionState } from '../../source/engine/common/collision/CollisionStates.ts';
import type { CollisionTrace } from '../../source/engine/common/collision/CollisionTrace.ts';
import type { BrushModel } from '../../source/engine/common/model/BSP.ts';
import type { Trace as SharedTrace } from '../../source/engine/common/Pmove.ts';

import { ServerCollision, type CollisionHost } from '../../source/engine/server/physics/ServerCollision.ts';

/** The brush trace of `ServerCollision`: model, start, mins, maxs, end, the model's origin and angles. */
type TraceBrushModel = (
  model: BrushModel,
  start: Vector,
  mins: Vector,
  maxs: Vector,
  end: Vector,
  origin: Vector,
  angles: Vector,
) => SharedTrace;

/** The hull trace of `ServerCollision` against one entity. */
type ClipMoveToHullState = (
  state: HullCollisionState<ServerEdict>,
  start: Vector,
  mins: Vector,
  maxs: Vector,
  end: Vector,
) => CollisionTrace<ServerEdict>;

/** The narrow-phase trace of `ServerCollision` against one entity whose collision state is known. */
type ClipMoveToEntityWithState = (
  state: CollisionState<ServerEdict>,
  start: Vector,
  mins: Vector,
  maxs: Vector,
  end: Vector,
) => CollisionTrace<ServerEdict>;

/**
 * What a test answers in place of the trace backends of a `ServerCollision`. Each function gets the arguments of the
 * trace and, last, the real backend, to fall back to or to wrap.
 */
export interface CollisionScript {
  /** Answers every brush trace, of the world and of brush entities. */
  readonly traceBrushModel?: (...args: [...Parameters<TraceBrushModel>, real: TraceBrushModel]) => SharedTrace;
  /** Answers every hull trace against an entity, including the hull point fallback of a brush entity. */
  readonly clipMoveToHullState?: (...args: [...Parameters<ClipMoveToHullState>, real: ClipMoveToHullState]) => CollisionTrace<ServerEdict>;
  /** Answers every trace `move` makes against one entity, the world's first. */
  readonly clipMoveToEntityWithState?: (...args: [...Parameters<ClipMoveToEntityWithState>, real: ClipMoveToEntityWithState]) => CollisionTrace<ServerEdict>;
}

/**
 * A `ServerCollision` whose trace backends a test scripts: to force a backend's answer (which of brush and hull wins,
 * which hit `move` keeps) or to record what `move` traces. Whatever the script leaves out traces for real.
 */
export class ScriptedServerCollision extends ServerCollision {
  readonly #script: CollisionScript;

  /**
   * @param sv The server whose entities, area and time the traces use.
   * @param modelSource World and models of that server.
   * @param script The backends the test answers itself.
   */
  constructor(sv: CollisionHost, modelSource: CollisionModelSource<ServerEdict>, script: CollisionScript) {
    super(sv, modelSource);
    this.#script = script;
  }

  protected override _traceBrushModel(
    model: BrushModel,
    start: Vector,
    mins: Vector,
    maxs: Vector,
    end: Vector,
    origin: Vector,
    angles: Vector,
  ): SharedTrace {
    const real: TraceBrushModel = (...args) => super._traceBrushModel(...args);

    if (this.#script.traceBrushModel === undefined) {
      return real(model, start, mins, maxs, end, origin, angles);
    }

    return this.#script.traceBrushModel(model, start, mins, maxs, end, origin, angles, real);
  }

  protected override _clipMoveToHullState(
    state: HullCollisionState<ServerEdict>,
    start: Vector,
    mins: Vector,
    maxs: Vector,
    end: Vector,
  ): CollisionTrace<ServerEdict> {
    const real: ClipMoveToHullState = (...args) => super._clipMoveToHullState(...args);

    if (this.#script.clipMoveToHullState === undefined) {
      return real(state, start, mins, maxs, end);
    }

    return this.#script.clipMoveToHullState(state, start, mins, maxs, end, real);
  }

  protected override _clipMoveToEntityWithState(
    state: CollisionState<ServerEdict>,
    start: Vector,
    mins: Vector,
    maxs: Vector,
    end: Vector,
  ): CollisionTrace<ServerEdict> {
    const real: ClipMoveToEntityWithState = (...args) => super._clipMoveToEntityWithState(...args);

    if (this.#script.clipMoveToEntityWithState === undefined) {
      return real(state, start, mins, maxs, end);
    }

    return this.#script.clipMoveToEntityWithState(state, start, mins, maxs, end, real);
  }
}

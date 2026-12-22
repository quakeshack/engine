import type { ServerEntity } from '../../shared/ServerEntity.ts';
import type { ClientEdict } from '../client/ClientEntities.ts';
import type Vector from '../../shared/Vector.ts';

/** Which edition of the game data is in use, read when a game asks. */
export interface GameEdition {
  /** Whether the registered (non-shareware) data is in use: it has `gfx/pop.lmp` (`COM.CheckRegistered`). */
  readonly registered: boolean;
}

/**
 * Reads the edition of the game data from the file system that detected it.
 * @param com The file system, after it checked which game data it has.
 * @returns The edition in use right now.
 */
export function editionOf(com: { readonly registered: { readonly value: number | string | boolean } | null }): GameEdition {
  return { registered: com.registered?.value === 1 };
}

/** The result of a trace as a game sees it. */
export interface GameTrace {
  readonly solid: {
    readonly all: boolean;
    readonly start: boolean;
  };
  readonly fraction: number;
  readonly plane: {
    readonly normal: Vector;
    readonly distance: number;
  };
  readonly contents: {
    readonly inOpen: boolean;
    readonly inWater: boolean;
  };
  readonly point: Vector;
  readonly entity: ServerEntity | ClientEdict | null;
  /**
   * The joint of the entity's skeletal model that was hit, -1 for none. Only a skeletal entity traced as its triangles
   * (`SOLID_MESH`) reports one; the index is the model's, as `GetTagIndex` gives it, so a game can look its joints up once
   * per model (for damage by body part).
   */
  readonly joint: number;
}

/** The result of a trace as the engine's collision code produces it. */
export interface InternalTraceLike {
  readonly allsolid: boolean;
  readonly startsolid: boolean;
  readonly fraction: number;
  readonly plane: {
    readonly normal: Vector;
    readonly dist: number;
  };
  readonly inopen: boolean;
  readonly inwater: boolean;
  readonly endpos: Vector;
  readonly ent: {
    readonly entity: ServerEntity | ClientEdict;
  } | null;
  /** The skeletal joint hit, set by the server's triangle collision; traces that cannot hit a joint leave it out. */
  readonly joint?: number;
}

/**
 * Convert an engine trace into the shape games get.
 * @param trace The trace the collision code produced.
 * @returns The trace as a game sees it.
 */
export function internalTraceToGameTrace(trace: InternalTraceLike): GameTrace {
  return {
    solid: {
      all: trace.allsolid,
      start: trace.startsolid,
    },
    fraction: trace.fraction,
    plane: {
      normal: trace.plane.normal,
      distance: trace.plane.dist,
    },
    contents: {
      inOpen: trace.inopen,
      inWater: trace.inwater,
    },
    point: trace.endpos,
    entity: trace.ent ? trace.ent.entity : null,
    joint: trace.joint ?? -1,
  };
}

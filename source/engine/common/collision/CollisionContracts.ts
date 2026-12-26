import type Vector from '../../../shared/Vector.ts';
import type { content, moveType, solid } from '../../../shared/Defs.ts';
import type { Trace } from '../Pmove.ts';

/**
 * What the narrow phase of entity collision (`EntityCollision`) reads of an entity it traces against. A server's game
 * entity and a client's `ClientEdict` both are one.
 */
export interface CollisionEntity {
  /** Named in the warning about a `SOLID_MESH` model precached without collision geometry. */
  readonly classname: string | null;
  readonly modelindex: number;
  readonly solid: solid;
  /** Checked only by an assertion: a `SOLID_BSP` entity must not be `MOVETYPE_NONE`. */
  readonly movetype: moveType;
  /** Poses alias and skeletal models traced as triangles (`SOLID_MESH`). */
  readonly frame: number;
  readonly origin: Vector;
  readonly angles: Vector;
  /** Bounding box relative to `origin`, the box a non-BSP entity is traced as. */
  readonly mins: Vector;
  /** See `mins`. */
  readonly maxs: Vector;
}

/**
 * An entity slot the narrow phase traces against; a trace that hits it hands back the same slot as `CollisionTrace.ent`.
 * Collision code is generic on it, so each realm gets its own type back: the server its `ServerEdict`, the client its
 * `ClientCollisionTarget`.
 */
export interface CollisionEdict {
  /** The entity in the slot; null for a freed server slot, which nothing traces against. */
  readonly entity: CollisionEntity | null;
}

/**
 * The geometry of an entity that player movement cannot trace as a box or a brush model, i.e. a mesh (`SOLID_MESH`).
 * `EntityCollision.createMoveBlocker` makes one.
 */
export interface PlayerMoveBlocker {
  /**
   * Trace a player's box, `mins` to `maxs` around its origin, through the world against this geometry.
   */
  tracePlayerMove(start: Vector, end: Vector, mins: Vector, maxs: Vector): Trace;

  /**
   * Check whether a player's box can occupy the given position.
   */
  testPlayerPosition(position: Vector, mins: Vector, maxs: Vector): boolean;
}

/**
 * Collision entity contract used by movement code.
 */
export interface PlayerCollisionEntity {
  /**
   * Whether this entity uses brush-based collision.
   */
  readonly usesBrushTracing: boolean;

  /**
   * Owning edict index when this collision entity maps back to game state.
   */
  readonly edictId: number | null;

  /**
   * Trace a player-sized move against this collision entity.
   */
  tracePlayerMove(start: Vector, end: Vector): Trace;

  /**
   * Check whether a player-sized box can occupy the given position.
   */
  testPlayerPosition(position: Vector): boolean;
}

/**
 * Collision world contract used by movement code.
 */
export interface PlayerCollisionWorld {
  /**
   * Sample static-world contents at a point.
   */
  staticWorldContents(point: Vector): content;

  /**
   * Trace a player-sized move against the static world only.
   */
  traceStaticWorldPlayerMove(start: Vector, end: Vector): Trace;

  /**
   * Check whether a player-sized box can occupy the given world-space position.
   */
  isValidPlayerPosition(position: Vector): boolean;

  /**
   * Trace a player-sized move against all world collision entities.
   */
  clipPlayerMove(start: Vector, end: Vector): Trace;
}

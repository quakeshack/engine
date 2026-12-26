import type { ServerEdict } from '../engine/server/Edict.ts';
import type { SerializableEntity } from './GameInterfaces.ts';
import type Vector from './Vector.ts';
import type * as Defs from './Defs.ts';

/** Where a teleporter sends whoever touches it, as the navigation build needs to know (`ServerEntity.navigationTeleport`). */
export interface NavigationTeleport {
  /** Where the teleporter puts whoever it takes. */
  readonly destination: Vector;
  /** Whether monsters use it; players use every teleporter. */
  readonly monsters: boolean;
}

/**
 * What the engine expects of a game's server entity, the object a game puts on `ServerEdict.entity`.
 *
 * A game's entity class implements it; the engine reads and calls only what is declared here. Each member says who
 * writes it and what the engine does with it. "The game" is the game module (its entity code); "the engine" is the
 * server's physics, collision, networking and savegame code. Optional members are ones a game may leave out: the
 * engine then does without (no sound, no message, no call). Members marked "player" are read on the entities of
 * client slots only, "worldspawn" on the entity of edict 0 only.
 *
 * Contract and who-writes-what table: `docs/game-module-contract.md`.
 */
export interface ServerEntity extends SerializableEntity {
  // --- identity ---

  /** Set by the game when the entity is created. The engine prints it, saves it and names a few by it (`player`, `worldspawn`, `viewthing`). */
  classname: string;
  /** The number of the edict this entity is on, read by collision and prediction to tell entities apart. */
  readonly edictId: number | undefined;
  /** The edict this entity is on, `null` once freed. Set by the game when it creates the entity. */
  readonly edict?: ServerEdict | null;
  /** Whether this entity is the other one, or the entity of the other edict. Called by the pusher physics. */
  equals(otherEntity: ServerEntity | ServerEdict | null): boolean;
  /** Resets every field to its default. Called by the engine when it clears an edict for reuse. */
  clear(): void;
  /** Lets go of everything the entity holds. Called by the engine when it frees the edict. */
  free(): void;

  // --- position and movement ---

  /** Written by the game and by the engine's physics (every move), read by everything spatial and sent to clients. */
  origin: Vector;
  /** Player: the last position the engine's stuck check found free, where it puts a stuck player back. */
  oldorigin?: Vector;
  /** Written by the game and by the pusher and step physics, sent to clients. */
  angles: Vector;
  /** Angular velocity the engine's physics applies to `angles` (pushers, `MOVETYPE_NOCLIP`, toss). Written by the game. */
  avelocity: Vector;
  /** Written by the game and by the engine's physics (gravity, clipping), applied every frame. */
  velocity: Vector;
  /** Gravity scale, 1 when absent or `null`. Written by the game, read by the physics and player movement. */
  gravity?: number | null;
  /** How the engine moves the entity (`Defs.moveType`). Written by the game (`noclip`, `fly` toggle it for players). */
  movetype: Defs.moveType;
  /** Collision class (`Defs.solid`). Written by the game; the pusher physics switches it for the length of a push. */
  solid: Defs.solid;
  /** `FL_*` bits (`Defs.flags`). The game writes most; the engine's physics sets and clears `FL_ONGROUND`. */
  flags: number;
  /** The entity it stands on. Written by the engine's physics when it lands, `null` when not standing on one. */
  groundentity: ServerEntity | null;
  /** Bounding box, relative to `origin`. Written by the engine's `setSize`/`setModel`; the pusher physics restores it after a blocked push. */
  mins: Vector;
  /** See `mins`. */
  maxs: Vector;
  /** `maxs - mins`, written with them by the engine. */
  size: Vector;
  /** Absolute bounding box, written by the engine every time it links the entity into the world. */
  absmin: Vector;
  /** See `absmin`. */
  absmax: Vector;
  /**
   * How much wider the absolute box is made on each side when the engine links the entity: `absmin` minus it, `absmax`
   * plus it, so triggers and touches reach the entity from this far. No padding when absent or `null`. Written by the
   * game, read every time the entity is linked; collision against the entity still uses `mins` and `maxs`.
   */
  linkPadding?: Vector | null;
  /** Local time of a pusher (`MOVETYPE_PUSH`), read by the pusher physics to run its `think` on time. Written by the game. */
  ltime?: number;
  /** Server time of the next `think`. Written by the game; the engine clears it before calling `think`. */
  nextthink?: number;
  /** Liquid contents around the entity (`Defs.content`), written by the engine's physics and player movement. */
  watertype?: Defs.content;
  /** How deep in a liquid the entity is (`Defs.waterlevel`), written by the engine's physics and player movement, sent to clients. */
  waterlevel?: Defs.waterlevel;
  /** Yaw the step movement turns towards (`changeyaw`, `movetogoal`). Written by the game and by the engine's movement. */
  ideal_yaw?: number;
  /** How fast the step movement turns, in degrees per frame. Written by the game. */
  yaw_speed?: number;
  /** What the step movement walks towards (`movetogoal`). Written by the game. */
  goalentity?: ServerEntity | ServerEdict | null;
  /** The step movement's target when chasing (`movetogoal`). Written by the game. */
  enemy?: ServerEntity | ServerEdict | null;
  /** The entity that spawned this one: collision skips it, so a missile does not hit its shooter. Written by the game. */
  owner?: ServerEntity | ServerEdict | null;

  // --- what clients see ---

  /** Model name, written by the engine's `setModel`, `null` for none. */
  model: string | null;
  /** Index of `model` in the model precache, written by the engine's `setModel`, 0 for none. */
  modelindex: number;
  /** Animation frame, written by the game, sent to clients. */
  frame: number;
  /**
   * The sequence a sequenced model plays (image sprites, skeletal models), -1 for none, which is also what an entity
   * that does not declare it has: the model then follows `frame`. See `docs/skeletal-models.md`.
   */
  sequence?: number;
  /**
   * Server time at which the sequence started. Setting it to `now` restarts it, to `now - elapsed` resumes it.
   * `null` or `undefined`, the default, says the game sets none: the client then stamps its own when the model or the
   * sequence changes. A game that declares it with a number sends that number, 0 included.
   */
  animtime?: number | null;
  /** Playback speed multiplier of the sequence, 1 when not declared. */
  framerate?: number;
  /** Skin number, written by the game, sent to clients. */
  skin: number;
  /** `EF_*` bits, written by the game, sent to clients. */
  effects: number;
  /** Opacity, written by the game, sent to clients. */
  alpha: number;
  /** Player color translation (shirt and pants), written by the game, sent to clients. */
  colormap: number;

  // --- gameplay state the engine reads ---

  /** Health. The engine reads it to tell the dead from the living (`<= 0`: `checkclient`, `kill`, savegames, player updates). Written by the game. */
  health: number;
  /** Whether the entity can be damaged (`Defs.damage`). Read by `aim` to pick targets. Written by the game. */
  takedamage: Defs.damage;
  /** Team number. Written by the `color` command (pants color + 1, Quake's rule) and the game, read by the game only. */
  team: number;
  /** Non-zero when the player is dying or dead: the player physics stops turning it. Written by the game. */
  deadflag?: number;

  // --- player ---

  /** Player: the name, written by the engine when the client sets it. */
  netname?: string | null;
  /** Player: view angles, written by the engine from every user command. */
  v_angle: Vector;
  /** Player: eye position relative to `origin`. Written by the game, sent to clients. */
  view_ofs: Vector;
  /** Player: view kick, written by the game, decayed by the player physics, sent to the client. */
  punchangle: Vector;
  /** Player: pitch the client's view drifts to on slopes, written by the player physics, sent to the client. */
  idealpitch?: number;
  /** Player: set by the game to send `angles` to the client as its view angles; the engine sends them and clears it. */
  fixangle?: boolean;
  /** Player: until this server time the player physics leaves the velocity alone (after a teleport). Written by the game. */
  teleport_time?: number;
  /** Player: whether the attack button was down in the last user command, written by the engine. */
  button0?: boolean;
  /** Player: whether the use button was down in the last user command, written by the engine. */
  button1?: boolean;
  /** Player: whether the jump button was down in the last user command, written by the engine. */
  button2?: boolean;
  /** Player: the impulse of the last user command that had one, written by the engine. The game clears it once used. */
  impulse?: number;
  /** Player: frame of the view model, written by the game, sent to the client. */
  weaponframe?: number;
  /** Player: damage taken this frame, written by the game. The engine sends it to the client as `svc.damage` and clears it. */
  dmg_take?: number;
  /** Player: damage absorbed by armor this frame; see `dmg_take`. */
  dmg_save?: number;
  /** Player: what dealt the damage, so the client knows where it came from. Written by the game. */
  dmg_inflictor?: ServerEntity | ServerEdict | null;
  /** Player: frags, written by the game. The engine sends a change to every client (`svc.updatefrags`). */
  frags?: number;
  /** Player: names of the fields the engine sends to the owning client every frame (at most 32). Read once per map. */
  clientdataFields?: string[];
  /** Player: the spawn parameters to carry to the next map. Called by the engine on a level change. */
  saveSpawnParameters?(): string;
  /** Player: gets the spawn parameters of the previous map back, `null` on a fresh start. Called by the engine when a client connects. */
  restoreSpawnParameters?(data: string | null): void;

  // --- worldspawn ---

  /** Worldspawn: the level name sent to clients when they connect; the map name when absent. Written by the game. */
  message?: string | null;
  /** Worldspawn: the CD track sent to clients when they connect; none when absent. Written by the game. */
  sounds?: number;

  // --- callbacks ---

  /** Called by the engine when `nextthink` is due. */
  think?(): void;
  /**
   * Called by the engine when another entity touches this one. From the physics: the entity it collided with and the
   * push vector of the move. From linking an entity into a trigger: the entity that entered (`null` when it was freed
   * meanwhile) and no push vector.
   */
  touch?(touchedByEntity: ServerEntity | null, pushVector?: Vector): void;
  /** Called by the pusher physics when another entity blocks this pusher. */
  blocked?(blockedByEntity: ServerEntity): void;
  /**
   * Called by the toss and step physics (`MOVETYPE_TOSS`, `MOVETYPE_BOUNCE`, `MOVETYPE_STEP`, ...) when the entity
   * moves from the air into a liquid. "Water" stands for any liquid, as in `watertype`.
   * @param contents The liquid entered (`Defs.content`).
   */
  enteringWater?(contents: Defs.content): void;
  /**
   * Called by the toss and step physics when the entity moves from a liquid into the air.
   * @param contents The liquid left (`Defs.content`).
   */
  leavingWater?(contents: Defs.content): void;
  /**
   * Called by the step physics (`MOVETYPE_STEP`) when the entity was falling faster than a tenth of `sv_gravity` per
   * second and is on the ground after the move.
   * @param fallSpeed The downward speed before the move (positive); the physics has cleared the velocity by then.
   */
  touchingLand?(fallSpeed: number): void;
  /**
   * Called by the navigation build once per map, after every entity spawned, on every entity that has it. A teleporter
   * says where it sends whoever touches it; the build links the nodes around the entity's box (`absmin`, `absmax`; its
   * `origin` when that is not the world origin) to the node nearest the destination.
   * @returns Where it teleports to, `null` when it takes nobody (no destination).
   */
  navigationTeleport?(): NavigationTeleport | null;
}

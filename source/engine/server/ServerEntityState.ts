import type { SerializableType } from '../../shared/GameInterfaces.ts';

import Vector from '../../shared/Vector.ts';

/**
 * Stores the per-entity network state used for delta compression.
 */
export class ServerEntityState {
  num: number | null;
  flags: number;
  readonly origin: Vector;
  readonly angles: Vector;
  modelindex: number;
  frame: number;
  colormap: number;
  skin: number;
  effects: number;
  alpha: number;
  sequence: number;
  /** The start time the game set, `null` when it sets none: the client then stamps its own. */
  animtime: number | null;
  framerate: number;
  /** Entity number of the parent this entity is attached to, 0 for none. */
  attachmentParent: number;
  /** Index of the tag of the parent's model, -1 for the parent's origin. */
  attachmentTag: number;
  solid: number;
  free: boolean;
  classname: string | null;
  readonly mins: Vector;
  readonly maxs: Vector;
  readonly velocity: Vector;
  nextthink: number;
  /** The game's own fields, those of its `clientEntityFields`. */
  readonly extended: Record<string, SerializableType>;

  constructor(num: number | null = null) {
    this.num = num;
    this.flags = 0;
    this.origin = new Vector(Infinity, Infinity, Infinity);
    this.angles = new Vector(Infinity, Infinity, Infinity);
    this.modelindex = 0;
    this.frame = 0;
    this.colormap = 0;
    this.skin = 0;
    this.effects = 0;
    this.alpha = 1.0;
    this.sequence = -1;
    this.animtime = null;
    this.framerate = 1.0;
    this.attachmentParent = 0;
    this.attachmentTag = -1;
    this.solid = 0;
    this.free = false;
    this.classname = null;
    this.mins = new Vector();
    this.maxs = new Vector();
    this.velocity = new Vector(0, 0, 0);
    this.nextthink = 0;
    this.extended = {};
  }

  /**
   * Copies the full state from another entity snapshot. A game field the other one does not have is gone afterwards.
   */
  set(other: ServerEntityState): void {
    this.num = other.num;
    this.flags = other.flags;
    this.origin.set(other.origin);
    this.angles.set(other.angles);
    this.velocity.set(other.velocity);
    this.modelindex = other.modelindex;
    this.frame = other.frame;
    this.colormap = other.colormap;
    this.skin = other.skin;
    this.effects = other.effects;
    this.alpha = other.alpha;
    this.sequence = other.sequence;
    this.animtime = other.animtime;
    this.framerate = other.framerate;
    this.attachmentParent = other.attachmentParent;
    this.attachmentTag = other.attachmentTag;
    this.solid = other.solid;
    this.free = other.free;
    this.classname = other.classname;
    this.mins.set(other.mins);
    this.maxs.set(other.maxs);
    this.nextthink = other.nextthink;

    for (const key of Object.keys(this.extended)) {
      if (!Object.hasOwn(other.extended, key)) {
        delete this.extended[key];
      }
    }

    Object.assign(this.extended, other.extended);
  }

  /**
   * Marks the state as free and restores the default baseline values. The game fields go as well, as the client deletes
   * them with the entity (`ClientEdict.freeEdict`).
   */
  freeEdict(): void {
    this.free = true;
    this.flags = 0;
    this.angles.setTo(Infinity, Infinity, Infinity);
    this.origin.setTo(Infinity, Infinity, Infinity);
    this.velocity.setTo(0, 0, 0);
    this.nextthink = 0;
    this.modelindex = 0;
    this.frame = 0;
    this.colormap = 0;
    this.skin = 0;
    this.effects = 0;
    this.alpha = 1.0;
    this.sequence = -1;
    this.animtime = null;
    this.framerate = 1.0;
    this.attachmentParent = 0;
    this.attachmentTag = -1;
    this.solid = 0;
    this.classname = null;

    for (const key of Object.keys(this.extended)) {
      delete this.extended[key];
    }
  }
}

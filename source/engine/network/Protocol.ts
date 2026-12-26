import Vector from '../../shared/Vector.ts';

export const version = 50;

/** How many datagrams to a client the server remembers until they are acknowledged (`DatagramLog`), a power of two. */
export const update_backup = 64;
export const update_mask = update_backup - 1;

export enum u {
  /**
   * The entity is new to the client, or another one has its number now: everything the client holds under the number is
   * freed, and the rest of the update is what differs from an empty entity. An empty name comes with a removal (`free`).
   */
  classname = 1 << 0,
  origin1 = 1 << 1,
  origin2 = 1 << 2,
  origin3 = 1 << 3,
  angle1 = 1 << 4,
  angle2 = 1 << 5,
  angle3 = 1 << 6,
  nextthink = 1 << 7,
  frame = 1 << 8,
  free = 1 << 9,
  model = 1 << 10,
  colormap = 1 << 11,
  skin = 1 << 12,
  effects = 1 << 13,
  solid = 1 << 14,
  size = 1 << 15,
  /** A byte of `sequenceField` bits follows, then the fields it names (`ServerMessages.writeDeltaEntity`). The word is 32 bits wide since protocol 44. */
  sequence = 1 << 16,
  /** A `uint16` parent entity number (0 detaches) and a signed short tag index follow (`ServerMessages.writeDeltaEntity`). Added in protocol 45. */
  attachment = 1 << 17,
  /**
   * The game's own fields follow last: a byte for the class they belong to (its place in the list of `svc.serverdata`),
   * the bits of the fields, as wide as that class needs, and their values. The class is named because the client may not
   * have the update that said what the entity is. Added in protocol 49.
   */
  gameFields = 1 << 18,
}

/** Which fields of the sequence block follow, in this order. Sent after `u.sequence` and in `svc_spawnstatic`. */
export enum sequenceField {
  /** `sequence`, a signed short. */
  sequence = 1,
  /** `animtime`, a float: only sent when the game sets one. */
  animtime = 1 << 1,
  /** `framerate`, a float. */
  framerate = 1 << 2,
}

export enum su {
  viewheight = 1,
  idealpitch = 1 << 1,
  punch1 = 1 << 2,
  punch2 = 1 << 3,
  punch3 = 1 << 4,
  velocity1 = 1 << 5,
  velocity2 = 1 << 6,
  velocity3 = 1 << 7,
  moveack = 1 << 8,
  // 1 << 9 was items: a game sends its status bar data as clientdata fields.
  onground = 1 << 10,
  inwater = 1 << 11,
  // 1 << 12 to 1 << 14 were weaponframe, armor and weapon, as items above.
}

export const CMD_BUFFER_SIZE = 64;
export const CMD_BUFFER_MASK = CMD_BUFFER_SIZE - 1;

export const default_viewheight = 22;

/**
 * The server's messages to the client. A number no line names was never sent by this engine (some are QuakeWorld's);
 * a comment names a message an earlier protocol retired. Each number names one message.
 */
export const svc = Object.freeze({
  nop: 1,
  disconnect: 2,
  // 3 was updatestat: a game sends its stats as clientdata fields or client events.
  version: 4,
  setview: 5,
  sound: 6,
  time: 7,
  print: 8,
  stufftext: 9,
  /**
   * A serial byte, then the angles. Repeated in every datagram until one arrived (`PendingResends.turn`); the client applies
   * each serial once. The serial was added in protocol 49.
   */
  setangle: 10,
  serverdata: 11,
  lightstyle: 12,
  updatename: 13,
  updatefrags: 14,
  clientdata: 15,
  stopsound: 16,
  updatecolors: 17,
  particle: 18,
  damage: 19,
  spawnstatic: 20,
  spawnbaseline: 22,
  // 23 was temp_entity until protocol 45; a game sends its effects as client events and draws them with `ClientEngineAPI.Effects`.
  setpause: 24,
  signonnum: 25,
  centerprint: 26,
  // 27 and 28 were killedmonster and foundsecret: a game counts them itself and tells its clients.
  spawnstaticsound: 29,
  intermission: 30,
  finale: 31,
  cdtrack: 32,
  // 33 was sellscreen until protocol 46: a game shows its own sell screen, with a client event.
  cutscene: 34,
  playerinfo: 42,
  deltapacketentities: 48,
  /** Somebody talks (`VoiceMessage`), in an unreliable message without `datagram`. FTE's number. Added in protocol 50. */
  voicechat: 84,
  updatepings: 101,
  // 102 was loadsound until protocol 46: a model or sound precached during play is `precache` now.
  chatmsg: 103,
  cvar: 106,
  changelevel: 107,
  clientevent: 108,
  setportalstate: 111,
  /** A model or sound the server precached while its map runs (`PrecacheMessage`). */
  precache: 112,
  /**
   * The sequence of a datagram, its first message (`DatagramAcks`). A message without it came reliably, or carries voice
   * only (`voicechat`). Added in protocol 49.
   */
  datagram: 113,
} as const);

export enum clc {
  nop = 1,
  disconnect = 2,
  /** The newest commands of the player (`MoveMessage`). One command without the ones before it until protocol 49. */
  move = 3,
  stringcmd = 4,
  rconcmd = 5,
  // 8 was sync until protocol 49: the server takes the ping from the acknowledged datagrams.
  /** Which datagrams the client took (`DatagramAcks`). Added in protocol 49. */
  ack = 9,
  /** The player talks (`VoiceMessage`). FTE's number. Added in protocol 50. */
  voicechat = 83,
}

export const serializableTypes = Object.freeze({
  none: 0,
  long: 1,
  vector: 2,
  string: 3,
  true: 4,
  false: 5,
  null: 6,
  array: 7,
  float: 8,
  short: 9,
  byte: 10,
} as const);

export enum button {
  attack = 1,
  jump = 2,
  use = 4,
}

export enum pf {
  PF_MSEC = 1 << 0,
  PF_COMMAND = 1 << 1,
  PF_VELOCITY1 = 1 << 2,
  PF_VELOCITY2 = 1 << 3,
  PF_VELOCITY3 = 1 << 4,
  PF_MODEL = 1 << 5,
  PF_SKINNUM = 1 << 6,
  PF_EFFECTS = 1 << 7,
  PF_WEAPONFRAME = 1 << 8,
  PF_DEAD = 1 << 9,
  PF_GIB = 1 << 10,
  PF_NOGRAV = 1 << 11,
  PF_VELOCITY = 1 << 12,
}

export enum cm {
  CM_ANGLE1 = 1 << 0,
  CM_ANGLE3 = 1 << 1,
  CM_FORWARD = 1 << 2,
  CM_SIDE = 1 << 3,
  CM_UP = 1 << 4,
  CM_BUTTONS = 1 << 5,
  CM_IMPULSE = 1 << 6,
  CM_ANGLE2 = 1 << 7,
}

export class EntityState {
  number: number;
  flags: number;
  frame: number;
  modelindex: number;
  colormap: number;
  skinnum: number;
  effects: number;
  alpha: number;
  /** The sequence a sequenced model plays, -1 for none: the model then follows `frame`. */
  sequence: number;
  /** Server time at which the sequence started, a point in the past to resume it from the middle. */
  animtime: number;
  /** Playback speed multiplier of the sequence, 1 for the speed the model gives it. */
  framerate: number;
  /** The entity this one is attached to, 0 for none: `origin` and `angles` are then an offset in the tag's space. */
  attachmentParent: number;
  /** Index of the parent's tag, -1 for the parent's origin. */
  attachmentTag: number;
  origin: Vector;
  angles: Vector;

  constructor() {
    this.number = 0;
    this.flags = 0;
    this.frame = 0;
    this.modelindex = 0;
    this.colormap = 0;
    this.skinnum = 0;
    this.effects = 0;
    this.alpha = 1.0;
    this.sequence = -1;
    this.animtime = 0.0;
    this.framerate = 1.0;
    this.attachmentParent = 0;
    this.attachmentTag = -1;
    this.origin = new Vector();
    this.angles = new Vector();
  }
}

export class UserCmd {
  msec: number;
  forwardmove: number;
  sidemove: number;
  upmove: number;
  angles: Vector;
  buttons: number;
  impulse: number;

  constructor() {
    this.msec = 0;
    this.forwardmove = 0;
    this.sidemove = 0;
    this.upmove = 0;
    this.angles = new Vector();
    this.buttons = 0;
    this.impulse = 0;
  }

  copy(): UserCmd {
    const cmd = new UserCmd();

    cmd.msec = this.msec;
    cmd.forwardmove = this.forwardmove;
    cmd.sidemove = this.sidemove;
    cmd.upmove = this.upmove;
    cmd.angles.set(this.angles);
    cmd.buttons = this.buttons;
    cmd.impulse = this.impulse;

    return cmd;
  }

  set(other: UserCmd): this {
    this.msec = other.msec;
    this.forwardmove = other.forwardmove;
    this.sidemove = other.sidemove;
    this.upmove = other.upmove;
    this.angles.set(other.angles);
    this.buttons = other.buttons;
    this.impulse = other.impulse;

    return this;
  }

  reset(): this {
    this.msec = 0;
    this.forwardmove = 0;
    this.sidemove = 0;
    this.upmove = 0;
    this.angles.clear();
    this.buttons = 0;
    this.impulse = 0;

    return this;
  }

  equals(other: UserCmd): boolean {
    return this.msec === other.msec &&
      this.forwardmove === other.forwardmove &&
      this.sidemove === other.sidemove &&
      this.upmove === other.upmove &&
      this.angles.equals(other.angles) &&
      this.buttons === other.buttons &&
      this.impulse === other.impulse;
  }
}

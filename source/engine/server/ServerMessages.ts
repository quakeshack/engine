import type { Visibility } from '../common/model/BSP.ts';
import type { SerializableType } from '../../shared/GameInterfaces.ts';
import Vector from '../../shared/Vector.ts';
import type { ServerEdict } from './Edict.ts';
import type { ServerEntity } from '../../shared/ServerEntity.ts';

import { SzBuffer } from '../network/MSG.ts';
import { DatagramAcks } from '../network/DatagramAcks.ts';
import * as Protocol from '../network/Protocol.ts';
import * as Defs from '../../shared/Defs.ts';
import { areSerializableValuesEqual } from '../../shared/SerializableValues.ts';
import Cvar from '../common/Cvar.ts';
import { requireActiveGameModule } from '../common/GameModule.ts';
import { ServerClient } from './Client.ts';
import { type DatagramContents, EntityDeltaFields } from './DatagramContents.ts';
import { ServerEntityState } from './ServerEntityState.ts';
import { PmovePlayer } from '../common/Pmove.ts';
import type Server from './Server.ts';
import { ModelPrecacheList } from '../network/ModelPrecacheList.ts';
import { PrecacheMessage, type PrecacheKind } from '../network/PrecacheMessage.ts';
import { SoundMessage, type SoundStart } from '../network/SoundMessage.ts';
import { ModelPrecacheFlags } from '../../shared/ModelPrecacheFlags.ts';

type BitsWriter = 'writeByte' | 'writeShort' | 'writeLong';
type DynamicEntityFieldValue = SerializableType | undefined;

/** What became of one entity's delta in a datagram. */
const enum DeltaOutcome {
  /** Nothing changed, nothing to write. */
  unchanged,
  /** Written into the datagram. */
  written,
  /** Did not fit, waits for a later datagram. */
  pending,
}

/**
 * Returns a live entity view for an edict.
 * @returns The typed entity bound to the edict.
 */
function requireEntity(edict: ServerEdict): ServerEntity {
  const entity = edict.entity;

  console.assert(entity !== null, 'ServerMessages requires a live edict entity');

  return entity!;
}

/**
 * Returns the initialized worldspawn entity.
 * @returns The current worldspawn entity.
 */
function requireWorldspawnEntity(sv: Server): ServerEntity {
  const entity = sv.server.edicts[0]?.entity;

  console.assert(entity !== null, 'ServerMessages requires a worldspawn entity');

  return entity!;
}

/**
 * Returns true when the value is a plain serializable object.
 * @returns True when the value is a plain object payload.
 */
function isPlainSerializableObject(value: SerializableType): value is Record<string, SerializableType> {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || value instanceof Vector) {
    return false;
  }

  return Object.getPrototypeOf(value) === Object.prototype;
}

/**
 * Creates a detached snapshot copy for serializable values.
 * @returns A copy suitable for diff snapshots.
 */
function cloneSerializableValue(value: SerializableType): SerializableType {
  if (value instanceof Vector) {
    return value.copy();
  }

  if (Array.isArray(value)) {
    return value.map((entry) => cloneSerializableValue(entry));
  }

  if (isPlainSerializableObject(value)) {
    const clone: Record<string, SerializableType> = {};

    for (const [key, child] of Object.entries(value)) {
      clone[key] = cloneSerializableValue(child);
    }

    return clone;
  }

  return value;
}

/**
 * Handles all server to client message assembly and related helpers.
 */
export class ServerMessages {
  /**
   * Seconds between two datagrams to a client while the game is paused. Nothing moves then, so a datagram says what
   * the last one did; sending one now and then still gets a client that spawned or a cheat command that changed
   * something onto the screen, and keeps the worker idle in between.
   */
  static readonly PAUSED_DATAGRAM_INTERVAL = 0.1;

  /**
   * The largest datagram a client is sent: the most the 16-bit length the stream drivers frame a message with can
   * say.
   */
  static readonly MAX_DATAGRAM = 0xffff;

  /**
   * How many priority levels the entity updates of a datagram are sorted into, highest first, as in DarkPlaces'
   * protocol 5. Only the order changes, so it matters only when they do not all fit.
   */
  static readonly ENTITY_PRIORITY_LEVELS = 32;

  /** The level of an entity at the viewer, before the frames its update waited are added. */
  static readonly #NEAREST_PRIORITY = 16;

  /** Units of distance from the viewer that cost an entity one priority level, down to level 1. */
  static readonly #PRIORITY_DISTANCE_STEP = 128;

  /**
   * The fields of an entity that are sent again as they are when a datagram that carried them was lost. A lost class
   * starts the entity over, a lost removal removes it again, and the sequence block and the game's fields are selected
   * field by field (`EntityDeltaFields`).
   */
  static readonly #RESENDABLE = Protocol.u.origin1 | Protocol.u.origin2 | Protocol.u.origin3
    | Protocol.u.angle1 | Protocol.u.angle2 | Protocol.u.angle3
    | Protocol.u.frame | Protocol.u.model | Protocol.u.colormap | Protocol.u.skin | Protocol.u.effects | Protocol.u.solid
    | Protocol.u.size | Protocol.u.attachment;

  /** What a client holds of an entity right after it started it over. */
  static readonly #EMPTY_STATE = new ServerEntityState();

  readonly nullcmd: Protocol.UserCmd;
  private readonly sv: Server;
  /**
   * The edict numbers `writeEntitiesToClient` found in a client's view, written or left pending, reused for every
   * client and frame.
   */
  readonly #visibleEdictNumbers = new Set<number>();
  /** Where one entity delta is written before it is known to fit into the datagram. */
  readonly #deltaScratch = new SzBuffer(ServerMessages.MAX_DATAGRAM, 'ServerMessages entity delta');
  /** What the entity delta written last carried. */
  readonly #delta = new EntityDeltaFields();
  /** The edict numbers of one datagram's entity updates by priority level, reused for every client and frame. */
  readonly #priorityBuckets: number[][] = Array.from({ length: ServerMessages.ENTITY_PRIORITY_LEVELS }, (): number[] => []);

  /**
   * @param sv The server whose clients are served.
   */
  constructor(sv: Server) {
    this.sv = sv;
    this.nullcmd = new Protocol.UserCmd();
  }

  startParticle(org: Vector, dir: Vector, color: number, count: number): void {
    const datagram = this.sv.server.datagram;

    // svc.particle(1) + org coordvector(12) + dir coordvector(12) + count(1) + color(1)
    if (!datagram.hasRoom(27)) {
      return;
    }

    datagram.writeByte(Protocol.svc.particle);
    datagram.writeCoordVector(org);
    datagram.writeCoordVector(dir);
    datagram.writeByte(Math.min(count, 255));
    datagram.writeByte(color);
  }

  /**
   * Finds where something that happens at an entity can be heard: only clients whose current position is in there could
   * possibly hear it, mirroring vanilla Quake II's `SV_Multicast(origin, MULTICAST_PHS)`. Quake 1's original datagram
   * had no such concept and broadcast every sound to every client. Actual audibility (the distance, area portals behind
   * closed doors) is still decided by the client: the set is a bandwidth optimization, an intentionally coarser superset.
   *
   * It is merged across every leaf the entity is linked into (`leafnums`), not sampled from a single point. A point can
   * land in solid content or a leaf that doesn't reflect the entity's actual extent, for example a door slab recessed
   * into a wall pocket after its move completes, which would make it spuriously inaudible to everyone.
   * @param edict The entity.
   * @param point Taken instead for an entity that is in no leaf: a point-only logic entity (e.g. trap_spikeshooter)
   * never sets a model, so `ServerArea.linkEdict` never populates its leafs.
   * @returns The potentially hearable set.
   */
  getHearableSet(edict: ServerEdict, point: Vector): Visibility {
    const worldmodel = this.sv.server.worldmodel;
    console.assert(worldmodel !== null, 'ServerMessages.getHearableSet requires a loaded worldmodel');

    return edict.leafnums.length > 0
      ? worldmodel!.getPhsByLeafs(edict.leafnums)
      : worldmodel!.getPhsByPoint(point);
  }

  /**
   * Sends a sound on an entity's channel to every spawned client that can hear it, after a `svc.stopsound` for the
   * same pair to every spawned client. Any entity number and channel goes (`SoundMessage`).
   * @param edict The entity the sound plays on, from its center.
   * @param channel The entity's channel, 0 to 255.
   * @param sample A precached sound.
   * @param volume 0 to 255.
   * @param attenuation 0 to 4.
   */
  startSound(edict: ServerEdict, channel: number, sample: string, volume: number, attenuation: number): void {
    console.assert(volume >= 0 && volume <= 255, 'volume out of range', volume);
    console.assert(attenuation >= 0.0 && attenuation <= 4.0, 'attenuation out of range', attenuation);

    const soundIndex = this.sv.server.soundPrecache.indexOf(sample);
    console.assert(soundIndex > 0, 'ServerMessages.startSound: sound must be precached', sample);

    if (soundIndex <= 0) {
      return;
    }

    // A sound precached during this frame was announced in each client's reliable message: the sound follows it there,
    // or it would arrive first, in the datagram, and the client would drop an index it does not know yet (FTE does the
    // same). Later plays go unreliably as usual.
    const reliable = this.sv.server.soundsAnnouncedThisFrame.has(soundIndex);

    const entity = requireEntity(edict);
    const origin = entity.origin.copy().add(entity.mins.copy().add(entity.maxs).multiply(0.5));

    const phs = this.getHearableSet(edict, origin);
    const sound: SoundStart = { entity: edict.num, channel, soundIndex, origin, volume, attenuation };

    for (const client of this.sv.svs.iterateSpawnedClients()) {
      const message = reliable ? client.message : client.expedited_message;

      // Any client may still have a looping channel active for this exact (entity, channel)
      // pair from an earlier startSound call (e.g. a door/plat/train move sound with an
      // embedded WAV loop point). The PHS check below is recomputed from this sound's current
      // origin and may now exclude a client that received the earlier sound while in range —
      // movers change position between their "start" and "stop" calls, and players walk away.
      // svc.stopsound is an idempotent no-op client-side when no channel matches this pair
      // (Sound.StopSound), so broadcast it unconditionally to guarantee no channel is ever
      // left orphaned, regardless of whether this new sound is itself audible to the client.
      if (message.hasRoom(SoundMessage.MAX_STOP_SIZE)) {
        SoundMessage.writeStop(message, edict.num, channel);
      }

      if (!client.edict.isInPXS(phs)) {
        continue;
      }

      if (!message.hasRoom(SoundMessage.MAX_START_SIZE)) {
        continue;
      }

      SoundMessage.writeStart(message, sound);
    }
  }

  /**
   * Tells every connected client about a model or sound precached while the map runs. It goes straight into each
   * client's reliable message, so whatever the game sends reliably after it in this frame (a sound started from it)
   * arrives after it; a client that connects later gets the entry in `serverdata`.
   * @param kind A model or a sound.
   * @param index Its entry in the precache list.
   * @param name The file name.
   * @param flags The hints of a model.
   */
  broadcastPrecache(kind: PrecacheKind, index: number, name: string, flags: ModelPrecacheFlags = ModelPrecacheFlags.none): void {
    for (const client of this.sv.svs.clients) {
      if (client.state < ServerClient.STATE.CONNECTED) {
        continue;
      }

      PrecacheMessage.write(client.message, kind, index, name, flags);
    }
  }

  /**
   * Sends the serverdata message to a specific client.
   * Needs to be done in order to complete the signon process step 1.
   */
  sendServerData(client: ServerClient): void {
    const message = client.message;
    const worldspawnEntity = requireWorldspawnEntity(this.sv);
    const activeGameModule = requireActiveGameModule();
    const { author, name, version } = activeGameModule.identification;

    message.writeByte(Protocol.svc.print);
    message.writeString(`\x02\nVERSION ${this.sv.engineVersion()} SERVER (${this.sv.server.gameVersion})\n`);

    message.writeByte(Protocol.svc.serverdata);
    message.writeByte(Protocol.version);
    message.writeUint16(client.datagrams.nextSequence);
    message.writeString(name);
    message.writeString(author);
    message.writeByte(version[0]);
    message.writeByte(version[1]);
    message.writeByte(version[2]);

    message.writeByte(this.sv.svs.maxclients);
    message.writeString(worldspawnEntity.message || this.sv.server.mapname!);
    ModelPrecacheList.write(message, this.sv.server.modelPrecache, this.sv.server.modelPrecacheFlags);
    for (let i = 1; i < this.sv.server.soundPrecache.length; i++) {
      message.writeString(this.sv.server.soundPrecache[i]);
    }
    message.writeByte(0);

    for (const field of this.sv.server.clientdataFields) {
      message.writeString(field);
    }
    message.writeByte(0);

    for (const [classname, { fields }] of Object.entries(this.sv.server.clientEntityFields)) {
      message.writeString(classname);
      for (const field of fields) {
        message.writeString(field);
      }
      message.writeByte(0);
    }
    message.writeByte(0);

    // sounds on worldspawn defines the cd track
    const cdtrack = worldspawnEntity.sounds;

    // only play cd track automatically if set in worldspawn
    if (typeof cdtrack === 'number') {
      message.writeByte(Protocol.svc.cdtrack);
      message.writeByte(cdtrack);
      message.writeByte(0); // unused
    }

    message.writeByte(Protocol.svc.setview);
    message.writeShort(client.edict.num);

    const serverCvars = Array.from(Cvar.IterateMatching((cvar: Cvar) => (cvar.flags & Cvar.FLAG.SERVER) !== 0));
    if (serverCvars.length > 0) {
      client.message.writeByte(Protocol.svc.cvar);
      client.message.writeByte(serverCvars.length);
      for (const serverCvar of serverCvars) {
        this.writeCvar(client.message, serverCvar);
      }
    }

    // make sure the client knows about the paused state
    if (this.sv.server.paused) {
      client.message.writeByte(Protocol.svc.setpause);
      client.message.writeByte(1);
    }

    message.writeByte(Protocol.svc.signonnum);
    message.writeByte(1);

    client.state = ServerClient.STATE.CONNECTED;
  }

  writeCvar(msg: SzBuffer, cvar: Cvar): void {
    if (cvar.flags & Cvar.FLAG.SECRET) {
      msg.writeString(cvar.name);
      msg.writeString(cvar.string ? 'REDACTED' : '');
    } else {
      msg.writeString(cvar.name);
      msg.writeString(cvar.string);
    }
  }

  cvarChanged(cvar: Cvar): void {
    for (let i = 0; i < this.sv.svs.maxclients; i++) {
      const client = this.sv.svs.clients[i];
      if (client.state < ServerClient.STATE.CONNECTED) {
        continue;
      }

      client.message.writeByte(Protocol.svc.cvar);
      client.message.writeByte(1);
      this.writeCvar(client.message, cvar);
    }
  }

  /**
   * Walks the edicts a client at `pvs` is sent, lazily: those in its potentially visible or hearable set, plus every one
   * of `alwaysIncludeEdictIds` and what hangs on them.
   * @param pvs The visibility the client sees from.
   * @param ignoreEdictIds Edicts never yielded unless also always included.
   * @param alwaysIncludeEdictIds Edicts yielded whatever their visibility, free ones included.
   * @param includeFree Whether a free edict in the set is yielded too.
   * @yields Each edict to send.
   */
  *iterateEdictsInPVS(pvs: Visibility, ignoreEdictIds: number[] = [], alwaysIncludeEdictIds: number[] = [], includeFree = false): Generator<ServerEdict, void, void> {
    for (let e = 1; e < this.sv.server.num_edicts; e++) {
      const ent = this.sv.server.edicts[e];

      if (alwaysIncludeEdictIds.includes(e)) {
        yield ent;
        continue;
      }

      // what hangs on an entity that is always sent goes with it, even when that one has no leaves to look up (a
      // player in noclip, inside a wall)
      if (!ent.isFree() && ent.attachmentParent !== null && alwaysIncludeEdictIds.includes(ent.attachmentRoot.num)) {
        yield ent;
        continue;
      }

      if (!includeFree && ent.isFree()) {
        continue;
      }

      if (ignoreEdictIds.includes(e)) {
        continue;
      }

      if (!ent.isInPXS(pvs)) {
        continue;
      }

      yield ent;
    }
  }

  writePlayersToClient(clientEdict: ServerEdict, pvs: Visibility, msg: SzBuffer): boolean {
    let changes = false;

    for (let i = 0; i < this.sv.svs.maxclients; i++) {
      const cl = this.sv.svs.clients[i];
      const playerEntity = requireEntity(cl.edict);

      if (cl.state !== ServerClient.STATE.SPAWNED) {
        continue;
      }

      if (!clientEdict.equals(cl.edict) && !clientEdict.isInPXS(pvs)) {
        continue;
      }

      let pflags = Protocol.pf.PF_MSEC | Protocol.pf.PF_COMMAND;

      // QuakeWorld's player updates take a player as wearing the player model unless they say otherwise; here that is
      // any model the game precached as one players wear. No client reads the index today.
      if ((this.sv.server.modelPrecacheFlags[playerEntity.modelindex] & ModelPrecacheFlags.playerColors) === 0) {
        pflags |= Protocol.pf.PF_MODEL;
      }

      if (!playerEntity.velocity.isOrigin()) {
        pflags |= Protocol.pf.PF_VELOCITY;
      }

      if (playerEntity.effects) {
        pflags |= Protocol.pf.PF_EFFECTS;
      }

      if (playerEntity.skin) {
        pflags |= Protocol.pf.PF_SKINNUM;
      }

      if (playerEntity.health <= 0) {
        pflags |= Protocol.pf.PF_DEAD;
      }

      if (clientEdict.equals(cl.edict)) {
        pflags &= ~(Protocol.pf.PF_MSEC | Protocol.pf.PF_COMMAND);

        if (playerEntity.weaponframe) {
          pflags |= Protocol.pf.PF_WEAPONFRAME;
        }
      }

      msg.writeByte(Protocol.svc.playerinfo);
      msg.writeByte(i);
      msg.writeShort(pflags);

      msg.writeCoordVector(playerEntity.origin);
      msg.writeByte(playerEntity.frame);

      if (pflags & Protocol.pf.PF_MSEC) {
        const msec = 1000 * (this.sv.server.time - cl.local_time);
        msg.writeByte(Math.max(0, Math.min(msec, 255)));
      }

      if (pflags & Protocol.pf.PF_COMMAND) {
        const cmd = cl.cmd;

        if (pflags & Protocol.pf.PF_DEAD) {
          cmd.angles.setTo(0, playerEntity.angles[1], 0);
        }

        cmd.buttons = 0;
        cmd.impulse = 0;

        msg.writeDeltaUsercmd(this.nullcmd, cmd);
      }

      if (pflags & Protocol.pf.PF_VELOCITY) {
        msg.writeCoordVector(playerEntity.velocity);
      }

      if (pflags & Protocol.pf.PF_MODEL) {
        msg.writeByte(playerEntity.modelindex);
      }

      if (pflags & Protocol.pf.PF_EFFECTS) {
        msg.writeByte(playerEntity.effects);
      }

      if (pflags & Protocol.pf.PF_SKINNUM) {
        msg.writeByte(playerEntity.skin);
      }

      if (pflags & Protocol.pf.PF_WEAPONFRAME) {
        msg.writeByte(playerEntity.weaponframe!);
      }

      changes = true;
    }

    return changes;
  }

  /**
   * Finds which fields of the sequence block an update carries. A start time the game never set is never sent, so the
   * client's own stamp stays: a game that does not know `animtime` keeps what it had.
   * @param from What the client is taken to hold.
   * @param to The state to send.
   * @param bits The `Protocol.u` bits of the update so far.
   * @param lost The fields to send again, `null` for none.
   * @returns A combination of `Protocol.sequenceField` bits, 0 for no sequence block.
   */
  static #selectSequenceFields(from: ServerEntityState, to: ServerEntityState, bits: number, lost: Readonly<EntityDeltaFields> | null): number {
    let fields = lost?.sequenceFields ?? 0;

    // The client stamps its own start time when it takes a new model or sequence. Late, that would replace the one it holds.
    if (lost !== null && ((bits & lost.bits & Protocol.u.model) !== 0 || (fields & Protocol.sequenceField.sequence) !== 0)) {
      fields |= Protocol.sequenceField.animtime;
    }

    if (from.sequence !== to.sequence) {
      fields |= Protocol.sequenceField.sequence;
    }

    if (from.animtime !== to.animtime) {
      fields |= Protocol.sequenceField.animtime;
    }

    if (from.framerate !== to.framerate) {
      fields |= Protocol.sequenceField.framerate;
    }

    return to.animtime === null ? fields & ~Protocol.sequenceField.animtime : fields;
  }

  /**
   * Finds which of the game's own fields an update carries.
   * @param from What the client is taken to hold.
   * @param to The state to send.
   * @param lost The fields to send again, `null` for none.
   * @returns A bit for each field of the entity's class, 0 when there is none to send.
   */
  #selectGameFields(from: ServerEntityState, to: ServerEntityState, lost: Readonly<EntityDeltaFields> | null): number {
    const entityFields = to.classname === null ? undefined : this.sv.server.clientEntityFields[to.classname];

    if (entityFields === undefined) {
      return 0;
    }

    const lostFields = lost?.gameFields ?? 0;
    const { fields } = entityFields;
    let selected = 0;

    for (let i = 0; i < fields.length; i++) {
      if ((lostFields & (1 << i)) !== 0 || from.extended[fields[i]] !== to.extended[fields[i]]) {
        selected |= 1 << i;
      }
    }

    return selected;
  }

  /**
   * Finds what an update carries: what differs between the two states, and what has to be sent again.
   * @param delta Where the result goes.
   * @param from What the client is taken to hold.
   * @param to The state to send, in use.
   * @param lost The fields to send again, `null` for none.
   */
  #selectFields(delta: EntityDeltaFields, from: ServerEntityState, to: ServerEntityState, lost: Readonly<EntityDeltaFields> | null): void {
    const EPSILON = 0.01;

    let bits = (lost?.bits ?? 0) & ServerMessages.#RESENDABLE;

    if (from.classname !== to.classname) {
      bits |= Protocol.u.classname;
    }

    if (from.free !== to.free) {
      bits |= Protocol.u.free;
    }

    if (from.modelindex !== to.modelindex) {
      bits |= Protocol.u.model;
    }

    if (from.frame !== to.frame) {
      bits |= Protocol.u.frame;
    }

    if ((from.colormap || 0) !== (to.colormap || 0)) {
      bits |= Protocol.u.colormap;
    }

    if (from.skin !== to.skin) {
      bits |= Protocol.u.skin;
    }

    if (from.alpha !== to.alpha || from.effects !== to.effects) {
      bits |= Protocol.u.effects;
    }

    if (from.solid !== to.solid) {
      bits |= Protocol.u.solid;
    }

    if (to.nextthink >= this.sv.server.time && (to.nextthink - from.nextthink) > 0.001) {
      bits |= Protocol.u.nextthink;
    }

    for (let i = 0; i < 3; i++) {
      if (!isFinite(to.origin[i])) {
        bits &= ~(Protocol.u.origin1 << i);
      } else if (Math.abs(from.origin[i] - to.origin[i]) > EPSILON) {
        bits |= Protocol.u.origin1 << i;
      }

      if (isFinite(to.angles[i]) && Math.abs(from.angles[i] - to.angles[i]) > EPSILON) {
        bits |= Protocol.u.angle1 << i;
      }

      if (isFinite(to.velocity[i]) && Math.abs(from.velocity[i] - to.velocity[i]) > EPSILON) {
        bits |= Protocol.u.angle1 << i;
      }
    }

    if (!from.maxs.equals(to.maxs)) {
      bits |= Protocol.u.size;
    }

    if (!from.mins.equals(to.mins)) {
      bits |= Protocol.u.size;
    }

    if (from.attachmentParent !== to.attachmentParent || from.attachmentTag !== to.attachmentTag) {
      bits |= Protocol.u.attachment;
    }

    delta.sequenceFields = ServerMessages.#selectSequenceFields(from, to, bits, lost);

    if (delta.sequenceFields !== 0) {
      bits |= Protocol.u.sequence;
    }

    delta.gameFields = this.#selectGameFields(from, to, lost);

    if (delta.gameFields !== 0) {
      bits |= Protocol.u.gameFields;
    }

    delta.bits = bits;
  }

  /**
   * Finds what the removal of an entity carries: nothing but that it is gone, since the client frees all it holds of it.
   * @param delta Where the result goes.
   * @param from What the client is taken to hold.
   * @param lost The fields to send again, `null` for none. An entity that is gone needs none of them but the removal.
   */
  static #selectRemoval(delta: EntityDeltaFields, from: ServerEntityState, lost: Readonly<EntityDeltaFields> | null): void {
    const isLost = lost !== null && (lost.bits & Protocol.u.free) !== 0;

    delta.clear();

    if (from.free && !isLost) {
      return;
    }

    delta.bits = Protocol.u.free;

    // The empty name also takes the handler of the entity off the client's record. One it never had has none.
    if (from.classname !== null || isLost) {
      delta.bits |= Protocol.u.classname;
    }
  }

  /**
   * Writes the delta between two entity states to the message. Changes neither state: taking `to` as what the client
   * holds is the caller's step, once the delta is sent.
   *
   * An entity whose class differs from the one the client is taken to hold is new to it, and so is one whose class was
   * lost: the client starts it over empty, and the delta is the whole difference to an empty state.
   * @param msg Where to write.
   * @param from What the client is taken to hold.
   * @param to The state to send.
   * @param lost Fields to write whether they changed or not, with their value in `to`, because a datagram that carried
   * them was lost. `u.nextthink` is left out: it is an interval from the moment it was sent.
   * @returns True when any entity state data was written.
   */
  writeDeltaEntity(msg: SzBuffer, from: ServerEntityState, to: ServerEntityState, lost: Readonly<EntityDeltaFields> | null = null): boolean {
    const delta = this.#delta;
    let base = from;

    if (to.free) {
      ServerMessages.#selectRemoval(delta, from, lost);
    } else {
      const isNew = from.classname !== to.classname || (lost !== null && (lost.bits & Protocol.u.classname) !== 0);

      base = isNew ? ServerMessages.#EMPTY_STATE : from;
      this.#selectFields(delta, base, to, isNew ? null : lost);
    }

    if (delta.bits === 0) {
      return false;
    }

    this.#writeEntityFields(msg, delta, base, to);

    return true;
  }

  /**
   * Writes an entity update.
   * @param msg Where to write.
   * @param delta What the update carries.
   * @param from What it is the difference to; only the think time is written as one.
   * @param to The state to send.
   */
  #writeEntityFields(msg: SzBuffer, delta: Readonly<EntityDeltaFields>, from: ServerEntityState, to: ServerEntityState): void {
    const { bits, sequenceFields } = delta;

    console.assert(to.num !== null && to.num > 0, 'valid entity num', to.num);

    msg.writeUint16(to.num!);
    msg.writeUint32(bits >>> 0);

    if (bits & Protocol.u.classname) {
      msg.writeString(to.classname ?? '');
    }

    if (bits & Protocol.u.free) {
      msg.writeByte(to.free ? 1 : 0);
    }

    if (bits & Protocol.u.frame) {
      msg.writeByte(to.frame);
    }

    if (bits & Protocol.u.model) {
      msg.writeByte(to.modelindex);
    }

    if (bits & Protocol.u.colormap) {
      msg.writeByte(to.colormap);
    }

    if (bits & Protocol.u.skin) {
      msg.writeByte(to.skin);
    }

    if (bits & Protocol.u.effects) {
      msg.writeByte(to.effects);
      msg.writeByte(Math.floor((to.alpha || 1) * 255.0)); // alpha 0 means unset, so opaque, as in FTEQW
    }

    if (bits & Protocol.u.solid) {
      msg.writeByte(to.solid);
    }

    for (let i = 0; i < 3; i++) {
      if (bits & (Protocol.u.origin1 << i)) {
        msg.writeCoord(to.origin[i]);
      }

      if (bits & (Protocol.u.angle1 << i)) {
        msg.writeAngle(isFinite(to.angles[i]) ? to.angles[i] : 0);
        msg.writeCoord(to.velocity[i]);
      }
    }

    if (bits & Protocol.u.size) {
      msg.writeCoordVector(to.maxs);
      msg.writeCoordVector(to.mins);
    }

    if (bits & Protocol.u.sequence) {
      msg.writeByte(sequenceFields);

      if (sequenceFields & Protocol.sequenceField.sequence) {
        msg.writeShort(to.sequence);
      }

      if (sequenceFields & Protocol.sequenceField.animtime) {
        msg.writeFloat(to.animtime!);
      }

      if (sequenceFields & Protocol.sequenceField.framerate) {
        msg.writeFloat(to.framerate);
      }
    }

    if (bits & Protocol.u.attachment) {
      msg.writeUint16(to.attachmentParent);
      msg.writeShort(to.attachmentTag);
    }

    if (bits & Protocol.u.nextthink) {
      // A client that holds no think time takes the interval from now.
      const thinkInterval = to.nextthink - (from.nextthink > 0 ? from.nextthink : this.sv.server.time);
      msg.writeByte(thinkInterval < 0.250 ? Math.min(255, thinkInterval * 255.0) : 0);
    }

    if (bits & Protocol.u.gameFields) {
      this.#writeGameFields(msg, delta.gameFields, to);
    }
  }

  /**
   * Writes the game's own fields of an entity, behind the class they belong to.
   * @param msg Where to write.
   * @param selected A bit for each field of the class to write, at least one.
   * @param to The state to send.
   */
  #writeGameFields(msg: SzBuffer, selected: number, to: ServerEntityState): void {
    const { index, fields, bitsWriter } = this.sv.server.clientEntityFields[to.classname!];
    const values: SerializableType[] = [];

    console.assert(bitsWriter !== null, 'an entity must not have more than 32 game fields', to.classname);

    for (let i = 0; i < fields.length; i++) {
      if ((selected & (1 << i)) !== 0) {
        values.push(to.extended[fields[i]] ?? null);
      }
    }

    msg.writeByte(index);
    msg[bitsWriter!](selected);
    msg.writeSerializables(values);
  }

  /**
   * Writes the players and a delta of every other entity to a client: the entities in its fat PVS (and the client's
   * own edict, with what hangs on it) as they are, every other edict as free. A delta that does not fit leaves what
   * the server believes the client holds as it was, so the change waits for a later datagram, and the entity stays on
   * the client as it was until then. The deltas go by priority (`#updatePriority`), so what does not fit is what
   * matters least, and an update that waits rises a level with every datagram it misses. What a lost datagram carried
   * (`ServerClient.resends`) goes out again with the entity's update, and waits like any other change.
   * @param clientEdict The edict of the client the message goes to.
   * @param msg The message to write into.
   * @param reservedBytes Bytes of `msg` the entities leave free for what is written after them.
   * @param contents Where to note what was written, `null` for a message that cannot be lost.
   * @returns Whether anything the client holds changed.
   */
  writeEntitiesToClient(clientEdict: ServerEdict, msg: SzBuffer, reservedBytes: number, contents: DatagramContents | null = null): boolean {
    const clientEntity = requireEntity(clientEdict);
    const viewOrigin = clientEntity.origin.copy().add(clientEntity.view_ofs);
    const pvs = this.sv.server.worldmodel!.getFatPvsByPoint(viewOrigin);

    let changes = this.writePlayersToClient(clientEdict, pvs, msg);

    const client = this.sv.svs.clients[clientEdict.num - 1];

    msg.writeByte(Protocol.svc.deltapacketentities);

    const top = ServerMessages.ENTITY_PRIORITY_LEVELS - 1;
    const buckets = this.#priorityBuckets;
    const visibleEdictNumbers = this.#visibleEdictNumbers;

    for (const bucket of buckets) {
      bucket.length = 0;
    }

    visibleEdictNumbers.clear();

    for (const edict of this.iterateEdictsInPVS(pvs, [], [clientEdict.num])) {
      visibleEdictNumbers.add(edict.num);
      buckets[this.#updatePriority(client, clientEdict, edict, viewOrigin)].push(edict.num);
    }

    // Every edict out of view is free on the client: the removal of one it shows goes first, telling it about one it
    // never had goes last.
    for (let edictNumber = 1; edictNumber < this.sv.server.num_edicts; edictNumber++) {
      if (visibleEdictNumbers.has(edictNumber)) {
        continue;
      }

      const fromState = client.getEntityState(edictNumber);

      if (client.resends.getEntity(edictNumber) !== null) {
        buckets[top].push(edictNumber);
      } else if (!fromState.free) {
        buckets[fromState.classname === null ? 0 : top].push(edictNumber);
      }
    }

    // The entities end with a short 0, which always has to fit.
    const limit = msg.maxsize - reservedBytes - 2;
    const waits = client.entityUpdateWaits;
    let pending = 0;

    for (let level = top; level >= 0; level--) {
      for (const edictNumber of buckets[level]) {
        const toState = visibleEdictNumbers.has(edictNumber)
          ? this.#captureEntityState(this.sv.server.edicts[edictNumber])
          : ServerMessages.#freeState(edictNumber);

        switch (this.#writeDeltaWithin(msg, limit, client, toState, contents)) {
          case DeltaOutcome.written:
            changes = true;
            waits[edictNumber] = 0;
            break;
          case DeltaOutcome.pending:
            pending++;
            waits[edictNumber] = (waits[edictNumber] ?? 0) + 1;
            break;
          default:
            waits[edictNumber] = 0;
            break;
        }
      }
    }

    msg.writeShort(0);

    this.#reportPendingEntityUpdates(client, pending);

    return changes;
  }

  /**
   * The priority level of an entity's update to a client, after DarkPlaces' protocol 5. The top level goes to what the
   * client must not miss: its own edict and what hangs on it, an entity new to it (or whose first update was lost), and a muzzle flash, which is shown
   * for this frame only. Every other entity gets a level from its distance to the viewer (the middle of its absolute
   * box, so a brush entity counts where it is), from {@link ServerMessages.#NEAREST_PRIORITY} at the viewer down to 1,
   * plus one for every datagram its update waited, short of the top. This is the order of sending, not a visibility
   * test: the PVS decided what is sent.
   * @param client The client.
   * @param clientEdict The client's edict.
   * @param edict The entity, in the client's view.
   * @param viewOrigin Where the client sees from.
   * @returns A level from 1 to `ENTITY_PRIORITY_LEVELS - 1`.
   */
  #updatePriority(client: ServerClient, clientEdict: ServerEdict, edict: ServerEdict, viewOrigin: Vector): number {
    const top = ServerMessages.ENTITY_PRIORITY_LEVELS - 1;

    if (edict.num === clientEdict.num || (edict.attachmentParent !== null && edict.attachmentRoot.num === clientEdict.num)) {
      return top;
    }

    const fromState = client.getEntityState(edict.num);

    if (fromState.free || fromState.classname === null || ((client.resends.getEntity(edict.num)?.bits ?? 0) & Protocol.u.classname) !== 0) {
      return top;
    }

    const entity = requireEntity(edict);

    if ((entity.effects & Defs.effect.EF_MUZZLEFLASH) !== 0) {
      return top;
    }

    let distanceSquared = 0;

    for (let i = 0; i < 3; i++) {
      const delta = (entity.absmin[i] + entity.absmax[i]) * 0.5 - viewOrigin[i];
      distanceSquared += delta * delta;
    }

    const steps = Math.floor(Math.sqrt(distanceSquared) / ServerMessages.#PRIORITY_DISTANCE_STEP);
    const nearness = Math.max(1, ServerMessages.#NEAREST_PRIORITY - steps);

    return Math.min(top - 1, nearness + (client.entityUpdateWaits[edict.num] ?? 0));
  }

  /**
   * What a client holds of an edict that is out of its view.
   * @param edictNumber The edict number.
   * @returns A new free state.
   */
  static #freeState(edictNumber: number): ServerEntityState {
    const state = new ServerEntityState(edictNumber);

    state.freeEdict();

    return state;
  }

  /**
   * Takes what a client is sent of an entity.
   * @param edict The edict, in use.
   * @returns A new state of it.
   */
  #captureEntityState(edict: ServerEdict): ServerEntityState {
    const entity = requireEntity(edict);
    const state = new ServerEntityState(edict.num);

    state.classname = entity.classname;
    state.modelindex = entity.model ? entity.modelindex : 0;
    state.frame = entity.frame;
    state.colormap = entity.colormap || 0;
    state.skin = entity.skin;
    state.solid = entity.solid;
    state.origin.set(entity.origin);
    state.angles.set(entity.angles);
    state.velocity.set(entity.velocity);
    state.effects = entity.effects;
    state.alpha = entity.alpha;
    state.sequence = entity.sequence ?? -1;
    state.animtime = entity.animtime ?? null;
    state.framerate = entity.framerate ?? 1.0;
    state.attachmentParent = edict.attachmentParent?.num ?? 0;
    state.attachmentTag = edict.attachmentTagIndex();
    state.free = false;
    state.maxs.set(entity.maxs);
    state.mins.set(entity.mins);
    state.nextthink = entity.nextthink || 0;

    const entityFields = this.sv.server.clientEntityFields[entity.classname];

    if (entityFields) {
      const serializableEntity = entity as ServerEntity & Record<string, DynamicEntityFieldValue>;

      for (const field of entityFields.fields) {
        const value = serializableEntity[field];

        if (value !== undefined) {
          state.extended[field] = value;
        }
      }
    }

    return state;
  }

  /**
   * Writes the delta between what a client holds and an entity's state into `msg` when it fits below `limit`, and
   * only then takes the state as what the client holds and what was lost of it as sent again.
   * @param msg The datagram.
   * @param limit The size `msg` may grow to.
   * @param client The client; its state of the entity advances when the delta is written or empty.
   * @param to The state to send.
   * @param contents Where to note what was written, `null` for a message that cannot be lost.
   * @returns What became of the delta.
   */
  #writeDeltaWithin(msg: SzBuffer, limit: number, client: ServerClient, to: ServerEntityState, contents: DatagramContents | null): DeltaOutcome {
    const scratch = this.#deltaScratch;
    const edictNumber = to.num!;
    const from = client.getEntityState(edictNumber);

    scratch.clear();

    if (!this.writeDeltaEntity(scratch, from, to, client.resends.getEntity(edictNumber))) {
      from.set(to);
      client.resends.settleEntity(edictNumber);
      return DeltaOutcome.unchanged;
    }

    if (msg.cursize + scratch.cursize > limit) {
      return DeltaOutcome.pending;
    }

    msg.write(new Uint8Array(scratch.data, 0, scratch.cursize), scratch.cursize);
    from.set(to);
    client.resends.settleEntity(edictNumber);
    contents?.addEntity(edictNumber, this.#delta);

    return DeltaOutcome.written;
  }

  /**
   * Warns once when a client's entity updates start to not fit into its datagrams, and says when they fit again.
   * @param client The client.
   * @param pending How many updates the datagram just written left waiting.
   */
  #reportPendingEntityUpdates(client: ServerClient, pending: number): void {
    if (pending > 0 && client.entityUpdatesPending === 0) {
      this.sv.con.PrintWarning(`ServerMessages.writeEntitiesToClient: datagram full, ${pending} entity updates wait for the next ones\n`);
    } else if (pending === 0 && client.entityUpdatesPending > 0) {
      this.sv.con.DPrint('ServerMessages.writeEntitiesToClient: every entity update fits again\n');
    }

    client.entityUpdatesPending = pending;
  }

  /**
   * Writes what is the client's own: damage taken, a turn of the view, the movement state and those of the game's
   * `clientdata` fields that changed or were lost.
   * @param client The client.
   * @param msg Where to write.
   * @param contents Where to note what was written, `null` for a message that cannot be lost.
   * @returns True, there is always something.
   */
  writeClientdataToMessage(client: ServerClient, msg: SzBuffer, contents: DatagramContents | null = null): boolean {
    const clientEdict = client.edict;
    const clientEntity = requireEntity(clientEdict);

    if ((clientEntity.dmg_take || clientEntity.dmg_save) && clientEntity.dmg_inflictor) {
      const inflictor = clientEntity.dmg_inflictor;
      // The game hands over the inflicting entity or its edict; a live entity always has its edict.
      const other = ('edict' in inflictor && inflictor.edict ? inflictor.edict : inflictor) as ServerEdict;
      const otherEntity = requireEntity(other);
      const vec = !other.isFree() ? otherEntity.origin.copy().add(otherEntity.mins.copy().add(otherEntity.maxs).multiply(0.5)) : clientEntity.origin;
      msg.writeByte(Protocol.svc.damage);
      msg.writeByte(Math.min(255, clientEntity.dmg_save ?? 0));
      msg.writeByte(Math.min(255, clientEntity.dmg_take ?? 0));
      msg.writeCoordVector(vec);
      clientEntity.dmg_take = 0.0;
      clientEntity.dmg_save = 0.0;
    }

    if (clientEntity.fixangle) {
      client.resends.turn(clientEntity.angles);
      clientEntity.fixangle = false;
    }

    ServerMessages.#writeTurn(client, msg, contents);

    let bits = Protocol.su.moveack;
    if (clientEntity.view_ofs[2] !== Protocol.default_viewheight) {
      bits |= Protocol.su.viewheight;
    }
    if ((clientEntity.idealpitch ?? 0.0) !== 0.0) {
      bits |= Protocol.su.idealpitch;
    }

    if (clientEntity.flags & Defs.flags.FL_ONGROUND) {
      bits |= Protocol.su.onground;
    }
    if ((clientEntity.waterlevel ?? Defs.waterlevel.WATERLEVEL_NONE) >= Defs.waterlevel.WATERLEVEL_WAIST) {
      bits |= Protocol.su.inwater;
    }

    const punchangle = clientEntity.punchangle;

    if (punchangle[0] !== 0.0) {
      bits |= Protocol.su.punch1;
    }
    if (punchangle[1] !== 0.0) {
      bits |= Protocol.su.punch2;
    }
    if (punchangle[2] !== 0.0) {
      bits |= Protocol.su.punch3;
    }

    msg.writeByte(Protocol.svc.clientdata);
    msg.writeShort(bits);
    if ((bits & Protocol.su.viewheight) !== 0) {
      msg.writeChar(clientEntity.view_ofs[2]);
    }
    if ((bits & Protocol.su.idealpitch) !== 0) {
      msg.writeChar(clientEntity.idealpitch!);
    }

    if ((bits & Protocol.su.punch1) !== 0) {
      msg.writeShort(punchangle[0] * 90);
    }
    if ((bits & Protocol.su.punch2) !== 0) {
      msg.writeShort(punchangle[1] * 90.0);
    }
    if ((bits & Protocol.su.punch3) !== 0) {
      msg.writeShort(punchangle[2] * 90.0);
    }

    if ((bits & Protocol.su.moveack) !== 0) {
      msg.writeByte(client.lastMoveSequence);
      // send authoritative PM state alongside the move ack so the client
      // can start prediction replay from the correct pmFlags / pmTime / pmType
      msg.writeByte(client.pmFlags);
      msg.writeByte(client.pmTime);
      msg.writeByte(client.pmOldButtons);
      // pmType is cheap to recompute here from the same entity fields the
      // physics step already read this tick — no need to persist it on
      // ServerClient the way pmFlags/pmTime are.
      msg.writeByte(PmovePlayer.resolvePmType(clientEntity.deadflag ?? 0, clientEntity.movetype));
    }

    const clientdataFields = this.sv.server.clientdataFields;
    const destination = msg;

    let fieldbits = 0;
    const values = [];
    const lostFields = client.resends.takeClientdataFields();
    const clientdataSnapshot = client.clientdataSnapshot;
    const serializableEntity = clientEntity as ServerEntity & Record<string, DynamicEntityFieldValue>;

    for (let i = 0; i < clientdataFields.length; i++) {
      const field = clientdataFields[i];
      const value = serializableEntity[field];

      if (value === undefined) {
        continue;
      }

      const isHeld = Object.hasOwn(clientdataSnapshot, field) && (lostFields & (1 << i)) === 0;

      if (isHeld && areSerializableValuesEqual(clientdataSnapshot[field]!, value)) {
        continue;
      }

      fieldbits |= (1 << i);
      values.push(value);
      clientdataSnapshot[field] = cloneSerializableValue(value);
    }

    const bitsWriter = this.sv.server.clientdataFieldsBitsWriter as BitsWriter | null;
    console.assert(bitsWriter !== null, 'clientdataFieldsBitsWriter must be configured for GameModule clientdata');
    if (bitsWriter !== null) {
      destination[bitsWriter](fieldbits);
      destination.writeSerializables(values);
    }

    if (contents !== null) {
      contents.clientdataFields = fieldbits;
    }

    return true;
  }

  /**
   * Writes where the client has to look, until a datagram that said so arrived.
   * @param client The client.
   * @param msg Where to write.
   * @param contents Where to note it, `null` for a message that cannot be lost, which settles it.
   */
  static #writeTurn(client: ServerClient, msg: SzBuffer, contents: DatagramContents | null): void {
    const { turnAngles, turnSerial } = client.resends;

    if (turnAngles === null) {
      return;
    }

    msg.writeByte(Protocol.svc.setangle);
    msg.writeByte(turnSerial);
    msg.writeAngleVector(turnAngles);

    if (contents === null) {
      client.resends.settleTurn();
      return;
    }

    contents.turnSerial = turnSerial;
  }

  /**
   * Sends a datagram to a spawned client, numbered (`svc.datagram`) and noted in the client's log with what it carried.
   * @returns False when the client was dropped because it cannot be sent to.
   */
  sendClientDatagram(client: ServerClient): boolean {
    console.assert(client.state === ServerClient.STATE.SPAWNED, 'ServerMessages.sendClientDatagram: the client has not spawned', client.num);

    client.last_datagram_realtime = this.sv.svs.realtime;

    const contents = client.datagrams.open();
    const msg = new SzBuffer(ServerMessages.MAX_DATAGRAM, 'SV.SendClientDatagram');
    DatagramAcks.writeHeader(msg, client.datagrams.nextSequence);
    msg.writeByte(Protocol.svc.time);
    msg.writeFloat(this.sv.server.time);

    let changes = 0;

    if (this.sv.svs.realtime - client.last_ping_update >= 1) {
      for (let i = 0; i < this.sv.svs.clients.length; i++) {
        const pingClient = this.sv.svs.clients[i];

        if (pingClient.state < ServerClient.STATE.CONNECTED) {
          continue;
        }

        msg.writeByte(Protocol.svc.updatepings);
        msg.writeByte(i);
        msg.writeShort(Math.max(0, Math.min(Math.round(pingClient.ping * 10), 30000)));

        changes |= 1;
      }

      client.last_ping_update = this.sv.svs.realtime;
    }

    if (client.expedited_message.cursize > 0 && msg.hasRoom(client.expedited_message.cursize)) {
      msg.write(new Uint8Array(client.expedited_message.data), client.expedited_message.cursize);
      client.expedited_message.clear();
      changes |= 1;
    }

    if (msg.hasRoom(this.sv.server.expedited_datagram.cursize)) {
      msg.write(new Uint8Array(this.sv.server.expedited_datagram.data), this.sv.server.expedited_datagram.cursize);
      changes |= 1;
    }

    changes |= this.writeClientdataToMessage(client, msg, contents) ? 1 : 0;
    // The entities leave room for the frame's sounds and events: an entity's change can wait, they cannot.
    changes |= this.writeEntitiesToClient(client.edict, msg, this.sv.server.datagram.cursize, contents) ? 1 : 0;

    if (!changes) {
      this.sv.con.DPrint('SV.SendClientDatagram: no changes for client ' + client.num + '\n');
    }

    client.last_update = this.sv.server.time;

    if (msg.hasRoom(this.sv.server.datagram.cursize)) {
      msg.write(new Uint8Array(this.sv.server.datagram.data), this.sv.server.datagram.cursize);
    }

    this.sv.speeds.countDatagram(msg.cursize);

    if (this.sv.net.SendUnreliableMessage(client.netconnection, msg) === -1) {
      this.sv.dropClient(client, true, 'Connectivity issues');
      return false;
    }

    client.datagrams.record(this.sv.net.time);

    return true;
  }

  updateToReliableMessages(): void {
    for (let i = 0; i < this.sv.svs.maxclients; i++) {
      const currentClient = this.sv.svs.clients[i];
      const frags = currentClient.edict.entity ? (requireEntity(currentClient.edict).frags ?? 0) | 0 : 0;
      if (currentClient.old_frags === frags) {
        continue;
      }
      for (let j = 0; j < this.sv.svs.maxclients; j++) {
        const client = this.sv.svs.clients[j];
        if (client.state < ServerClient.STATE.CONNECTED) {
          continue;
        }
        client.message.writeByte(Protocol.svc.updatefrags);
        client.message.writeByte(i);
        client.message.writeShort(frags);
      }
      currentClient.old_frags = frags;
    }

    for (let i = 0; i < this.sv.svs.maxclients; i++) {
      const client = this.sv.svs.clients[i];
      if (client.state >= ServerClient.STATE.CONNECTED) {
        client.message.write(new Uint8Array(this.sv.server.reliable_datagram.data), this.sv.server.reliable_datagram.cursize);
      }
    }

    this.sv.server.reliable_datagram.clear();
  }

  sendClientMessages(): void {
    this.updateToReliableMessages();

    let datagrams = 0;

    for (let i = 0; i < this.sv.svs.maxclients; i++) {
      const client = this.sv.svs.clients[i];
      if (client.state < ServerClient.STATE.CONNECTED) {
        continue;
      }
      if (client.state === ServerClient.STATE.SPAWNED && this.#isDatagramDue(client)) {
        datagrams++;

        if (!this.sendClientDatagram(client)) {
          continue;
        }
      }
      if (client.message.overflowed) {
        this.sv.dropClient(client, true, 'Connectivity issues, too many messages');
        client.message.overflowed = false;
        continue;
      }
      if (client.state === ServerClient.STATE.DROPASAP) {
        if (this.sv.net.CanSendMessage(client.netconnection)) {
          this.sv.dropClient(client, false, 'Connectivity issues, ASAP drop requested');
        }
      } else if (client.message.cursize !== 0) {
        if (!this.sv.net.CanSendMessage(client.netconnection)) {
          continue;
        }
        if (this.sv.net.SendMessage(client.netconnection, client.message) === -1) {
          this.sv.dropClient(client, true, 'Connectivity issues, failed to send message');
        }
        client.message.clear();
      }
    }

    // After the datagrams: a client that could not be sent one is gone by now.
    this.sv.voice.send();

    // The reliable messages of this frame carried the announcements; a sound started from one of them next frame goes
    // in the datagram again.
    this.sv.server.soundsAnnouncedThisFrame.clear();

    // A muzzle flash is a one-frame effect: it is cleared once a datagram carried it, not before.
    if (datagrams === 0 && this.sv.server.paused) {
      return;
    }

    for (let i = 1; i < this.sv.server.num_edicts; i++) {
      if (this.sv.server.edicts[i].isFree()) {
        continue;
      }

      requireEntity(this.sv.server.edicts[i] as ServerEdict).effects &= ~Defs.effect.EF_MUZZLEFLASH;
    }
  }

  /**
   * Decides whether a client is sent a datagram in this frame: always while the game runs, at
   * {@link ServerMessages.PAUSED_DATAGRAM_INTERVAL} while it is paused.
   * @param client The spawned client.
   * @returns True when the datagram is to be built now.
   */
  #isDatagramDue(client: ServerClient): boolean {
    if (!this.sv.server.paused) {
      return true;
    }

    return this.sv.svs.realtime - client.last_datagram_realtime >= ServerMessages.PAUSED_DATAGRAM_INTERVAL;
  }
}

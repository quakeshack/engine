import type { PlayerEntitySpawnParamsDynamic, SerializableType } from '../../shared/GameInterfaces.ts';
import type { QSocket } from '../network/NetworkDrivers.ts';
import type { ServerEdict } from './Edict.ts';
import type { ServerEntity } from '../../shared/ServerEntity.ts';

import Vector from '../../shared/Vector.ts';
import { SzBuffer } from '../network/MSG.ts';
import * as Protocol from '../network/Protocol.ts';
import { DatagramLog } from './DatagramLog.ts';
import { PendingResends } from './PendingResends.ts';
import { ServerEntityState } from './ServerEntityState.ts';

export enum ServerClientState {
  /** drop client as soon as possible */
  DROPASAP = -1,
  /** free client slot, can be reused for a new connection */
  FREE = 0,
  /** client is connecting, but not yet fully connected (signon = 1) */
  CONNECTING = 1,
  /** has been assigned to a client, but not in game yet (signon = 2) */
  CONNECTED = 2,
  /** client is fully in game */
  SPAWNED = 3,
}

export type ServerClientSpawnParameters = ReturnType<PlayerEntitySpawnParamsDynamic['saveSpawnParameters']> | null;

/**
 * Runtime state for one connected or connectable server client slot.
 */
/** What a client slot needs from the server it belongs to. */
export interface ServerClientOwner {
  readonly server: { readonly edicts: readonly ServerEdict[] };
}

export class ServerClient {
  static readonly STATE = ServerClientState;

  readonly #sv: ServerClientOwner;

  state: ServerClientState;
  /**
   * Whether the client is told what happens in the map: from its `spawn` on, where the game puts the player into the map
   * and tells it how things stand, so earlier than {@link ServerClient.state} says that it has spawned (`begin`).
   */
  joined = false;
  readonly num: number;
  readonly message: SzBuffer;
  readonly expedited_message: SzBuffer;
  colors: number;
  old_frags: number;
  last_update: number;
  last_ping_update: number;

  /** Wall-clock seconds at which the last datagram was built for this client, `-Infinity` before the first. */
  last_datagram_realtime: number;
  /** What lost datagrams carried and later ones have to carry again. */
  readonly resends = new PendingResends();
  /** The datagrams the client was sent and which of them arrived. */
  readonly datagrams = new DatagramLog(this.resends);
  netconnection: QSocket | null;
  local_time: number;
  spawn_parms: ServerClientSpawnParameters;
  readonly cmd: Protocol.UserCmd;
  readonly lastcmd: Protocol.UserCmd;
  readonly pendingCmds: Protocol.UserCmd[];
  protected _entityStates: Map<string, ServerEntityState>;
  /** How many entity updates did not fit into the last datagram and wait for a later one, 0 when all fit. */
  entityUpdatesPending: number;
  /** By edict number, how many datagrams in a row an entity's update did not fit into; raises its priority. */
  readonly entityUpdateWaits: number[];
  readonly wishdir: Vector;
  pmFlags: number;
  pmTime: number;
  pmOldButtons: number;
  /** The sequence of the newest command taken on this map (`MoveMessage`), 0 before the first: older ones are not run any more. */
  lastMoveSequence: number;
  clientdataSnapshot: Record<string, SerializableType>;

  constructor(num: number, sv: ServerClientOwner) {
    this.#sv = sv;
    this.state = ServerClient.STATE.FREE;
    this.num = num;
    this.message = new SzBuffer(16000, `ServerClient ${num}`);
    this.message.allowoverflow = true;
    this.expedited_message = new SzBuffer(4000, `ServerClient expedited ${num}`);
    this.expedited_message.allowoverflow = true;
    this.colors = 0;
    this.old_frags = 0;
    this.last_update = 0;
    this.last_ping_update = 0;
    this.last_datagram_realtime = Number.NEGATIVE_INFINITY;
    this.netconnection = null;
    this.local_time = 0.0;
    this.spawn_parms = null;
    this.cmd = new Protocol.UserCmd();
    this.lastcmd = new Protocol.UserCmd();
    this.pendingCmds = [];
    this._entityStates = new Map();
    this.entityUpdatesPending = 0;
    this.entityUpdateWaits = [];
    this.wishdir = new Vector();
    this.pmFlags = 0;
    this.pmTime = 0;
    this.pmOldButtons = 0;
    this.lastMoveSequence = 0;
    this.clientdataSnapshot = {};
  }

  toString(): string {
    return `ServerClient (${this.num}, ${this.netconnection})`;
  }

  /**
   * Returns the player edict assigned to this client slot.
   * @returns The client edict.
   */
  get edict(): ServerEdict {
    return this.#sv.server.edicts[this.num + 1] as ServerEdict;
  }

  /**
   * Returns the game entity owned by this client slot.
   * @returns The linked game entity.
   */
  get entity(): ServerEntity {
    const entity = this.edict.entity;

    console.assert(entity !== null, 'ServerClient.entity requires a linked edict entity');

    return entity!;
  }

  clear(): void {
    this.state = ServerClient.STATE.FREE;
    this.netconnection = null;
    this.joined = false;
    this.message.clear();
    this.expedited_message.clear();
    this.wishdir.clear();
    this.colors = 0;
    this.old_frags = 0;
    this.last_ping_update = 0.0;
    this.last_datagram_realtime = Number.NEGATIVE_INFINITY;
    this.datagrams.clear();
    this.resends.clear();
    this.cmd.reset();
    this.lastcmd.reset();
    this.pendingCmds.length = 0;
    this.last_update = 0.0;
    this._entityStates = new Map();
    this.entityUpdatesPending = 0;
    this.entityUpdateWaits.length = 0;
    this.pmFlags = 0;
    this.pmTime = 0;
    this.pmOldButtons = 0;
    this.lastMoveSequence = 0;
    this.clientdataSnapshot = {};
    this.spawn_parms = null;
  }

  /**
   * Issues a changelevel to the specified map for this client.
   */
  changelevel(mapname: string): void {
    const reconnect = new SzBuffer(128);
    reconnect.writeByte(Protocol.svc.changelevel);
    reconnect.writeString(mapname);

    console.assert(this.netconnection !== null, 'ServerClient.changelevel requires a live connection');
    this.netconnection?.SendMessage(reconnect);

    // What happened in the last map is of no use in the next one.
    this.joined = false;
    this.expedited_message.clear();
    this.datagrams.forgetOutstanding();
    this.resends.clear();
    this._entityStates.clear();
    this.entityUpdatesPending = 0;
    this.entityUpdateWaits.length = 0;
    this.cmd.reset();
    this.lastcmd.reset();
    this.pendingCmds.length = 0;
    this.pmFlags = 0;
    this.pmTime = 0;
    this.pmOldButtons = 0;
    this.lastMoveSequence = 0;
    this.clientdataSnapshot = {};
  }

  /**
   * Returns the per-entity delta baseline for this client.
   * @returns The cached state for the requested entity.
   */
  getEntityState(num: number): ServerEntityState {
    const key = num.toString();

    if (!this._entityStates.has(key)) {
      this._entityStates.set(key, new ServerEntityState(num));
    }

    return this._entityStates.get(key) as ServerEntityState;
  }

  set name(name: string) {
    this.entity.netname = name;
  }

  get name(): string {
    if (this.state !== ServerClient.STATE.CONNECTED && this.state !== ServerClient.STATE.SPAWNED) {
      return '';
    }

    console.assert('netname' in this.entity, 'entity needs netname');

    return this.entity.netname ?? `client #${this.num}`;
  }

  get uniqueId(): string {
    return 'N/A';
  }

  /**
   * The time from sending the client a datagram to its acknowledgement, averaged over the last ones.
   * @returns Whole milliseconds, 0 before the first acknowledgement.
   */
  get ping(): number {
    return Math.round(this.datagrams.ping * 1000);
  }

  /**
   * The share of the client's last datagrams that were lost.
   * @returns Whole percent.
   */
  get loss(): number {
    return Math.round(this.datagrams.loss * 100);
  }

  saveSpawnparms(): void {
    const entity = this.entity;

    console.assert(entity.saveSpawnParameters !== undefined, 'player entity must implement saveSpawnParameters');

    this.spawn_parms = entity.saveSpawnParameters!();
  }

  /**
   * Queues a console print for this client.
   */
  consolePrint(message: string): void {
    this.message.writeByte(Protocol.svc.print);
    this.message.writeString(message);
  }

  /**
   * Queues a centerprint for this client.
   */
  centerPrint(message: string): void {
    this.message.writeByte(Protocol.svc.centerprint);
    this.message.writeString(message);
  }

  /**
   * Queues server-issued console commands for this client.
   */
  sendConsoleCommands(commandline: string): void {
    this.message.writeByte(Protocol.svc.stufftext);
    this.message.writeString(commandline);
  }
}

import ClientDatagrams from '../../source/engine/client/ClientDatagrams.ts';
import ClientInput, { kbuttons } from '../../source/engine/client/ClientInput.ts';
import ClientEntities, { type ClientEdict } from '../../source/engine/client/ClientEntities.ts';
import { ClientMessages } from '../../source/engine/client/ClientMessages.ts';
import { parseServerMessage } from '../../source/engine/client/ClientServerCommandHandlers.ts';
import { clientRuntimeState } from '../../source/engine/client/ClientState.ts';
import * as Def from '../../source/engine/common/Def.ts';
import GameModule from '../../source/engine/common/GameModule.ts';
import type { BrushModel } from '../../source/engine/common/model/BSP.ts';
import { SzBuffer } from '../../source/engine/network/MSG.ts';
import type { QSocket } from '../../source/engine/network/NetworkDrivers.ts';
import * as Protocol from '../../source/engine/network/Protocol.ts';
import { ServerClient } from '../../source/engine/server/Client.ts';
import type { ServerEdict } from '../../source/engine/server/Edict.ts';
import type Server from '../../source/engine/server/Server.ts';
import type { ServerDependencies } from '../../source/engine/server/ServerDependencies.ts';
import { moveType } from '../../source/shared/Defs.ts';
import type { ServerEntity } from '../../source/shared/ServerEntity.ts';
import Vector from '../../source/shared/Vector.ts';
import './consoleBridge.ts';
import { createGameModuleStub, createTestServer } from './fixtures.ts';
import { withEngineMocks } from './withEngineMocks.ts';

/** Seconds between two datagrams. */
const FRAME_TIME = 0.05;

/** The game's own fields of the classes that have some: `test` with a byte of field bits, `wide` with a signed short. */
const GAME_FIELDS: Readonly<Record<string, readonly string[]>> = {
  test: ['items', 'money'],
  wide: Array.from({ length: 16 }, (_unused, index) => `wide${index}`),
};

/**
 * Builds an edict with the members the messages read of it: free or not, attachment, visibility and the entity fields.
 * @param num The edict number.
 * @param classname The class of its entity.
 * @param hidden The numbers of the edicts out of the player's view, read whenever the view is.
 * @returns The edict, at the origin.
 */
function createEdict(num: number, classname: string, hidden: ReadonlySet<number>): ServerEdict {
  const edict = {
    num,
    attachmentParent: null,
    isFree: () => false,
    isInPXS: () => !hidden.has(num),
    attachmentTagIndex: () => -1,
    equals: (other: ServerEdict) => other.num === num,
    entity: {
      classname,
      model: 'progs/test.mdl',
      modelindex: 1,
      frame: 0,
      colormap: 0,
      skin: 0,
      solid: 0,
      effects: 0,
      alpha: 1,
      nextthink: 0,
      health: 100,
      ammo: 0,
      items: 0,
      money: 0,
      ...Object.fromEntries(GAME_FIELDS.wide.map((field) => [field, 0])),
      flags: 0,
      deadflag: 0,
      movetype: moveType.MOVETYPE_WALK,
      fixangle: false,
      origin: new Vector(),
      angles: new Vector(),
      velocity: new Vector(),
      punchangle: new Vector(),
      mins: new Vector(),
      maxs: new Vector(),
      absmin: new Vector(),
      absmax: new Vector(),
      view_ofs: new Vector(0, 0, Protocol.default_viewheight),
    },
  };

  return edict as unknown as ServerEdict;
}

/**
 * A server with one player and one more entity (or several), and its client, over a connection that delivers only what the test says,
 * in the order it says: the real `ServerMessages` and `Server.ReadClientMessage` against the real message parser,
 * `ClientDatagrams` and `ClientInput.SendMove`. Built by {@link withLossyChannel}.
 */
export class LossyChannel {
  /** The number of the first entity that is not the player. */
  static readonly ENTITY_NUMBER = 2;

  readonly server: Server;
  /** The client as the server knows it. */
  readonly client: ServerClient;
  /** Wall-clock seconds of both sides, advanced by {@link LossyChannel.send} and by the test. */
  realtime = 100.0;

  /** The edicts out of the player's view. */
  readonly #hidden = new Set<number>();
  readonly #clientDatagrams: ClientDatagrams;
  readonly #clientMessage: SzBuffer;
  readonly #serverMessage = new SzBuffer(256, 'LossyChannel, to the server');
  /** Every datagram the server sent, whether it was delivered or not. */
  readonly #sent: Uint8Array[] = [];
  /** Every message with a move the client sent, whether it was delivered or not. */
  readonly #sentMoves: Uint8Array[];
  /** What {@link LossyChannel.deliverAcks} and {@link LossyChannel.deliverMoves} hand the server. */
  #toServer: Uint8Array | null = null;

  /**
   * @param clientDatagrams The client's record of the datagrams.
   * @param clientMessage The buffer the client parses messages from.
   * @param sentMoves The messages the client's network sent.
   * @param entityCount How many entities there are besides the player.
   */
  constructor(clientDatagrams: ClientDatagrams, clientMessage: SzBuffer, sentMoves: Uint8Array[], entityCount: number) {
    this.#clientDatagrams = clientDatagrams;
    this.#clientMessage = clientMessage;
    this.#sentMoves = sentMoves;
    this.server = createTestServer({ net: this.#createServerNetwork() });

    const { server, svs } = this.server;

    server.time = 1.0;
    server.clientdataFields = ['health', 'ammo'];
    server.clientdataFieldsBitsWriter = 'writeByte';
    server.clientEntityFields = {
      test: { index: 0, fields: [...GAME_FIELDS.test], bitsWriter: 'writeByte' },
      wide: { index: 1, fields: [...GAME_FIELDS.wide], bitsWriter: 'writeShort' },
    };
    server.edicts = [
      createEdict(0, 'worldspawn', this.#hidden),
      createEdict(1, 'player', this.#hidden),
      ...Array.from({ length: entityCount }, (_unused, index) => createEdict(LossyChannel.ENTITY_NUMBER + index, 'test', this.#hidden)),
    ];
    server.num_edicts = server.edicts.length;
    // Only the fat PVS lookup of the world model is called; the edicts say they are in it.
    server.worldmodel = { getFatPvsByPoint: () => ({}) } as unknown as BrushModel;

    this.client = new ServerClient(0, this.server);
    this.client.state = ServerClient.STATE.SPAWNED;
    // The network above ignores which connection it is handed.
    this.client.netconnection = { address: 'test' } as unknown as QSocket;
    svs.clients = [this.client];
    svs.maxclients = 1;
  }

  /**
   * Finds the server's first entity that is not the player, for the test to change.
   * @returns The entity.
   */
  get serverEntity(): ServerEntity {
    return this.server.server.edicts[LossyChannel.ENTITY_NUMBER].entity!;
  }

  /**
   * Finds the server's player entity.
   * @returns The entity.
   */
  get player(): ServerEntity {
    return this.server.server.edicts[1].entity!;
  }

  /**
   * Lets an entity leave or enter the player's view: out of it, the client is told that it is gone.
   * @param visible Whether the player sees it.
   * @param edictNumber The entity.
   */
  setVisible(visible: boolean, edictNumber = LossyChannel.ENTITY_NUMBER): void {
    if (visible) {
      this.#hidden.delete(edictNumber);
    } else {
      this.#hidden.add(edictNumber);
    }
  }

  /**
   * Whether an entity is in the player's view.
   * @param edictNumber The entity.
   * @returns True when the client is sent it.
   */
  isVisible(edictNumber: number): boolean {
    return !this.#hidden.has(edictNumber);
  }

  /**
   * Finds what the client holds of that entity.
   * @returns The client's entity.
   */
  get clientEntity(): ClientEdict {
    return clientRuntimeState.clientEntities.getEntity(LossyChannel.ENTITY_NUMBER);
  }

  /**
   * Lets the server send the datagrams of the next frames. None arrives before it is delivered.
   * @param count How many.
   * @returns The number of the first one, for {@link LossyChannel.deliver}: 0 for the first of the channel.
   */
  send(count = 1): number {
    const first = this.#sent.length;

    for (let index = 0; index < count; index++) {
      this.realtime += FRAME_TIME;
      this.server.server.time += FRAME_TIME;
      this.server.svs.realtime = this.realtime;
      this.server.messages.sendClientDatagram(this.client);
    }

    return first;
  }

  /**
   * The size of a datagram the server sent.
   * @param number Its number, as {@link LossyChannel.send} returns it.
   * @returns Bytes.
   */
  sizeOf(number: number): number {
    return this.#sent[number].length;
  }

  /** Lets the client start over empty, as `svc.serverdata` does on a new map. */
  restartClient(): void {
    this.#clientDatagrams.restart(this.client.datagrams.nextSequence);
    clientRuntimeState.clientEntities = new ClientEntities();
    clientRuntimeState.turnSerial = null;
    clientRuntimeState.moveSequence = 0;
    clientRuntimeState.movemessages = 0;
  }

  /**
   * Lets the client make the commands of the next frames, one a frame, and send each as it does in the game: none for the
   * first two of a map. None arrives before it is delivered.
   * @param commands What the player does in each frame.
   * @returns The number of the message of the last one, for {@link LossyChannel.deliverMoves}: 0 for the first of the
   * channel, -1 when none was sent yet.
   */
  sendMoves(...commands: Array<{ forwardmove?: number; impulse?: number }>): number {
    for (const { forwardmove = 0, impulse = 0 } of commands) {
      Object.assign(clientRuntimeState.cmd, { forwardmove, impulse });
      ClientInput.SendMove();
    }

    return this.#sentMoves.length - 1;
  }

  /**
   * Hands messages with moves to the server, in this order.
   * @param numbers Their numbers, as {@link LossyChannel.sendMoves} returns them.
   * @returns False when the server refused one and would drop the client.
   */
  deliverMoves(...numbers: number[]): boolean {
    return numbers.every((number) => this.deliverAcks(this.#sentMoves[number]));
  }

  /**
   * The size of a message with a move.
   * @param number Its number, as {@link LossyChannel.sendMoves} returns it.
   * @returns Bytes.
   */
  sizeOfMove(number: number): number {
    return this.#sentMoves[number].length;
  }

  /**
   * Sends a datagram that arrives, and lets its acknowledgement arrive.
   */
  exchange(): void {
    this.deliver(this.send());
    this.deliverAcks(this.writeAcks());
  }

  /**
   * Hands datagrams to the client, in this order.
   * @param numbers Their numbers, as {@link LossyChannel.send} returns them.
   */
  deliver(...numbers: number[]): void {
    for (const number of numbers) {
      this.#clientMessage.clear();
      this.#clientMessage.write(this.#sent[number], this.#sent[number].length);
      parseServerMessage();
    }
  }

  /**
   * Lets the client write the acknowledgements it sends with its next move.
   * @returns Their bytes, for {@link LossyChannel.deliverAcks}; empty when there is nothing to acknowledge.
   */
  writeAcks(): Uint8Array {
    const message = new SzBuffer(ClientDatagrams.MAX_ACKS_SIZE, 'LossyChannel, acknowledgements');

    this.#clientDatagrams.writeAcks(message);

    return new Uint8Array(message.data, 0, message.cursize).slice();
  }

  /**
   * Hands acknowledgements to the server, which reads them as it reads any message of the client.
   * @param acks What {@link LossyChannel.writeAcks} returned.
   * @returns False when the server refused the message and would drop the client.
   */
  deliverAcks(acks: Uint8Array): boolean {
    this.#toServer = acks;

    return this.server.ReadClientMessage(this.client);
  }

  /**
   * Builds the part of the network the server sends its datagrams with and reads the acknowledgements from.
   * @returns The network.
   */
  #createServerNetwork(): ServerDependencies['net'] {
    const message = this.#serverMessage;
    const now = (): number => this.realtime;
    const takePacket = (): Uint8Array | null => {
      const packet = this.#toServer;

      this.#toServer = null;

      return packet;
    };

    return {
      message,
      get time() {
        return now();
      },
      SendUnreliableMessage: (_socket: QSocket | null, data: SzBuffer): number => {
        this.#sent.push(new Uint8Array(data.data, 0, data.cursize).slice());

        return 1;
      },
      GetMessage: (): number => {
        const packet = takePacket();

        if (packet === null) {
          return 0;
        }

        message.clear();
        message.write(packet, packet.length);

        return 2;
      },
    } as unknown as ServerDependencies['net'];
  }
}

/**
 * Runs a test with a {@link LossyChannel}, and puts the client state the parser writes into back afterwards.
 * @param callback The test body.
 * @param entityCount How many entities there are besides the player.
 */
export function withLossyChannel(callback: (channel: LossyChannel) => void, entityCount = 1): void {
  const datagrams = new ClientDatagrams();
  const message = new SzBuffer(0xffff, 'LossyChannel, to the client');
  const sentMoves: Uint8Array[] = [];
  const previousGameModule = GameModule.active;

  withEngineMocks({
    CL: {
      shownet: { value: 0 },
      state: {
        maxclients: 1,
        clientEntityFields: [
          { classname: 'test', fields: [...GAME_FIELDS.test], bitsReader: 'readByte' },
          { classname: 'wide', fields: [...GAME_FIELDS.wide], bitsReader: 'readShort' },
        ],
        viewangles: new Vector(),
        turnSerial: null,
        cmd: new Protocol.UserCmd(),
        moveSequence: 0,
        acknowledgedMoveSequence: 0,
        movemessages: 0,
        clientEntities: new ClientEntities(),
        clientMessages: new ClientMessages(),
        gameAPI: { clientdata: {} },
        scores: [{ ping: 0 }],
      },
      cls: { state: Def.clientConnectionState.connected, signon: 4, demoplayback: false },
      connection: { processingServerDataState: 0, lastServerMessages: [], datagrams },
      PrintLastServerMessages() {},
    },
    Con: { Print() {}, DPrint() {}, PrintWarning() {} },
    Host: { realtime: 0, frametime: 0.016 },
    NET: {
      message,
      SendUnreliableMessage(_socket: QSocket | null, data: SzBuffer): number {
        sentMoves.push(new Uint8Array(data.data, 0, data.cursize).slice());

        return 1;
      },
    },
  }, () => {
    // No key is held; `ClientInput.Init` does this in the game.
    for (let index = 0; index < kbuttons.length; index++) {
      kbuttons[index] = { down: [0, 0], state: 0 };
    }

    // The client asks the game for the handler of each class; this game has none, so every entity gets the default one.
    GameModule.active = createGameModuleStub({ ClientGameAPI: { GetClientEdictHandler: () => null } });

    try {
      clientRuntimeState.clientMessages.clientdataFields = ['health', 'ammo'];
      callback(new LossyChannel(datagrams, message, sentMoves, entityCount));
    } finally {
      GameModule.active = previousGameModule;
    }
  });
}

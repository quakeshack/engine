import ClientDatagrams from '../../source/engine/client/ClientDatagrams.ts';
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

/**
 * Builds an edict with the members the messages read of it: free or not, attachment, visibility and the entity fields.
 * @param num The edict number.
 * @param classname The class of its entity.
 * @returns The edict, at the origin.
 */
function createEdict(num: number, classname: string): ServerEdict {
  const edict = {
    num,
    attachmentParent: null,
    isFree: () => false,
    isInPXS: () => true,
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
 * A server with one player and one more entity, and its client, over a connection that delivers only what the test says,
 * in the order it says: the real `ServerMessages` and `Server.ReadClientMessage` against the real message parser and
 * `ClientDatagrams`. Built by {@link withLossyChannel}.
 */
export class LossyChannel {
  /** The number of the entity that is not the player. */
  static readonly ENTITY_NUMBER = 2;

  readonly server: Server;
  /** The client as the server knows it. */
  readonly client: ServerClient;
  /** Wall-clock seconds of both sides, advanced by {@link LossyChannel.send} and by the test. */
  realtime = 100.0;

  readonly #clientDatagrams: ClientDatagrams;
  readonly #clientMessage: SzBuffer;
  readonly #serverMessage = new SzBuffer(256, 'LossyChannel, to the server');
  /** Every datagram the server sent, whether it was delivered or not. */
  readonly #sent: Uint8Array[] = [];
  /** What {@link LossyChannel.deliverAcks} hands the server. */
  #toServer: Uint8Array | null = null;

  /**
   * @param clientDatagrams The client's record of the datagrams.
   * @param clientMessage The buffer the client parses messages from.
   */
  constructor(clientDatagrams: ClientDatagrams, clientMessage: SzBuffer) {
    this.#clientDatagrams = clientDatagrams;
    this.#clientMessage = clientMessage;
    this.server = createTestServer({ net: this.#createServerNetwork() });

    const { server, svs } = this.server;

    server.time = 1.0;
    server.clientdataFields = ['health'];
    server.clientdataFieldsBitsWriter = 'writeByte';
    server.edicts = [createEdict(0, 'worldspawn'), createEdict(1, 'player'), createEdict(LossyChannel.ENTITY_NUMBER, 'test')];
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
   * Finds the server's entity that is not the player, for the test to change.
   * @returns The entity.
   */
  get serverEntity(): ServerEntity {
    return this.server.server.edicts[LossyChannel.ENTITY_NUMBER].entity!;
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
 */
export function withLossyChannel(callback: (channel: LossyChannel) => void): void {
  const datagrams = new ClientDatagrams();
  const message = new SzBuffer(0xffff, 'LossyChannel, to the client');
  const previousGameModule = GameModule.active;

  withEngineMocks({
    CL: {
      shownet: { value: 0 },
      state: {
        maxclients: 1,
        clientEntityFields: {},
        clientEntities: new ClientEntities(),
        clientMessages: new ClientMessages(),
        gameAPI: { clientdata: {} },
        scores: [{ ping: 0 }],
      },
      cls: { state: Def.clientConnectionState.connected, signon: 4 },
      connection: { processingServerDataState: 0, lastServerMessages: [], datagrams },
      PrintLastServerMessages() {},
    },
    Con: { Print() {}, DPrint() {}, PrintWarning() {} },
    Host: { realtime: 0 },
    NET: { message },
  }, () => {
    // The client asks the game for the handler of each class; this game has none, so every entity gets the default one.
    GameModule.active = createGameModuleStub({ ClientGameAPI: { GetClientEdictHandler: () => null } });

    try {
      clientRuntimeState.clientMessages.clientdataFields = ['health'];
      callback(new LossyChannel(datagrams, message));
    } finally {
      GameModule.active = previousGameModule;
    }
  });
}

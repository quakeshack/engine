import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';

import Cvar from '../../source/engine/common/Cvar.ts';
import type { BrushModel, Visibility } from '../../source/engine/common/model/BSP.ts';
import { SzBuffer } from '../../source/engine/network/MSG.ts';
import type { QSocket } from '../../source/engine/network/NetworkDrivers.ts';
import * as Protocol from '../../source/engine/network/Protocol.ts';
import { VoiceCodec, VoiceMessage, type HeardVoicePacket } from '../../source/engine/network/VoiceMessage.ts';
import { ServerClient } from '../../source/engine/server/Client.ts';
import type { ServerEdict } from '../../source/engine/server/Edict.ts';
import type Server from '../../source/engine/server/Server.ts';
import type { ServerDependencies } from '../../source/engine/server/ServerDependencies.ts';
import ServerVoice from '../../source/engine/server/ServerVoice.ts';
import { voiceReach } from '../../source/shared/Defs.ts';
import type { ServerGameInterface } from '../../source/shared/GameInterfaces.ts';
import Vector from '../../source/shared/Vector.ts';

import { createTestServer } from '../support/fixtures.ts';

const VARIABLES = ['sv_voip', 'sv_voip_proximity', 'sv_voip_echo', 'sv_voip_range'];

/** One unreliable message the server sent. */
interface SentMessage {
  readonly listener: number;
  readonly size: number;
  readonly packets: HeardVoicePacket[];
}

/** A server with players whose messages are handed in and whose voices are recorded. */
class VoiceScene {
  readonly sv: Server;
  readonly sent: SentMessage[] = [];
  /** The leaf each player is in. Only players in the same one hear each other. */
  readonly leaves: number[];

  /**
   * @param players How many players have spawned.
   */
  constructor(players = 3) {
    const message = new SzBuffer(4096, 'to the server');

    this.leaves = new Array<number>(players).fill(1);
    this.sv = createTestServer({
      net: {
        message,
        SendUnreliableMessage: (socket: QSocket, data: SzBuffer): number => {
          this.sent.push(VoiceScene.#read(Number(socket.address), data));

          return 1;
        },
      } as unknown as ServerDependencies['net'],
    });
    this.sv.voice.register();
    this.sv.svs.realtime = 100;
    this.sv.svs.maxclients = players;
    // The two lookups of the potentially hearable set: here it is the leaf itself.
    this.sv.server.worldmodel = {
      getPhsByLeafs: ([leaf]: number[]) => leaf as unknown as Visibility,
      getPhsByPoint: () => assert.fail('the players are in leaves'),
    } as unknown as BrushModel;
    this.sv.server.edicts = [null!, ...this.leaves.map((_leaf, slot) => this.#createEdict(slot))];
    this.sv.svs.clients = this.leaves.map((_leaf, slot) => {
      const client = new ServerClient(slot, this.sv);

      client.state = ServerClient.STATE.SPAWNED;
      client.netconnection = { address: String(slot) } as unknown as QSocket;

      return client;
    });
  }

  /**
   * Sets the game's rule.
   * @param getVoiceReach The hook.
   */
  setRule(getVoiceReach: ServerGameInterface['getVoiceReach']): void {
    this.sv.server.gameAPI = { getVoiceReach } as unknown as ServerGameInterface;
  }

  /**
   * Lets a player's packets arrive.
   * @param slot The player.
   * @param count How many packets.
   * @param size The bytes of sound in each.
   * @returns False when the server refused one.
   */
  talk(slot: number, count = 1, size = 40): boolean {
    let accepted = true;

    for (let sequence = 0; sequence < count; sequence++) {
      const { message } = this.sv.net;

      message.clear();
      VoiceMessage.writeToServer(message, { codec: VoiceCodec.opus, generation: 1, sequence, payload: new Uint8Array(size).fill(slot) });
      message.beginReading();
      message.readByte();
      accepted = this.sv.voice.receive(this.sv.svs.clients[slot]) && accepted;
    }

    return accepted;
  }

  /**
   * Passes on what arrived.
   * @returns Who heard whom, as `speaker>listener`, once per packet.
   */
  pass(): string[] {
    this.sent.length = 0;
    this.sv.voice.send();

    return this.sent.flatMap(({ listener, packets }) => packets.map(({ speaker }) => `${speaker}>${listener}`));
  }

  static #read(listener: number, data: SzBuffer): SentMessage {
    const packets: HeardVoicePacket[] = [];

    data.beginReading();

    while (data.readcount < data.cursize) {
      assert.equal(data.readByte(), Protocol.svc.voicechat);
      packets.push(VoiceMessage.readFromServer(data)!);
    }

    return { listener, size: data.cursize, packets };
  }

  #createEdict(slot: number): ServerEdict {
    const { leaves } = this;

    return {
      num: slot + 1,
      get leafnums() {
        return [leaves[slot]];
      },
      isInPXS: (hearable: unknown) => hearable === leaves[slot],
      entity: { origin: new Vector(slot * 100, 0, 0), view_ofs: new Vector(0, 0, 22) },
    } as unknown as ServerEdict;
  }
}

void describe('ServerVoice', () => {
  let scene: VoiceScene = null!;

  beforeEach(() => {
    scene = new VoiceScene();
  });

  afterEach(() => {
    for (const name of VARIABLES) {
      delete Cvar._vars[name];
    }
  });

  void test('without a rule of the game everybody but the speaker hears a voice, wherever they are', () => {
    scene.leaves[2] = 9;
    scene.talk(0);

    assert.deepEqual(scene.pass(), ['0>1', '0>2']);
    assert.ok(scene.sent.every(({ packets }) => packets[0].origin === null));
  });

  void test('a packet is passed on once', () => {
    scene.talk(0);
    scene.pass();

    assert.deepEqual(scene.pass(), []);
  });

  void test('sv_voip_proximity sends a voice with its position, to those who can hear the place only', () => {
    Cvar.FindVar('sv_voip_proximity')!.set(1);
    scene.leaves[2] = 9;
    scene.talk(1);

    assert.deepEqual(scene.pass(), ['1>0']);
    assert.deepEqual([...scene.sent[0].packets[0].origin!], [100, 0, 22]);
  });

  void test('the game is told what the host has set and may ignore it', () => {
    const hostReaches: voiceReach[] = [];

    Cvar.FindVar('sv_voip_proximity')!.set(1);
    scene.leaves[2] = 9;
    scene.setRule((_speaker, _listener, hostReach) => {
      hostReaches.push(hostReach);

      return voiceReach.global;
    });
    scene.talk(0);

    assert.deepEqual(scene.pass(), ['0>1', '0>2']);
    assert.deepEqual(hostReaches, [voiceReach.proximity, voiceReach.proximity]);
  });

  void test('a listener the game answers none for is not sent a byte', () => {
    scene.setRule((speaker, listener) => (speaker.num === 1 && listener.num === 2 ? voiceReach.none : voiceReach.global));
    scene.talk(0);
    scene.talk(2);

    assert.deepEqual(scene.pass(), ['2>0', '2>1', '0>2']);
  });

  void test('sv_voip_echo sends a voice back to its speaker, without asking the game', () => {
    Cvar.FindVar('sv_voip_echo')!.set(1);
    scene.setRule((speaker, listener) => {
      assert.notEqual(speaker, listener);

      return voiceReach.none;
    });
    scene.talk(0);

    assert.deepEqual(scene.pass(), ['0>0']);
  });

  void test('sv_voip 0 drops the voices, and does not take their sender for broken', () => {
    Cvar.FindVar('sv_voip')!.set(0);

    assert.equal(scene.talk(0), true);
    assert.deepEqual(scene.pass(), []);
  });

  void test('a player who has not spawned is not heard and hears nobody', () => {
    scene.sv.svs.clients[1].state = ServerClient.STATE.CONNECTED;
    scene.talk(0);
    scene.talk(1);

    assert.deepEqual(scene.pass(), ['0>2']);
  });

  void test('a player who left before the voices were passed on is not heard', () => {
    // Their edict is no player any more: the game must not be asked about it.
    scene.talk(0);
    scene.sv.svs.clients[0].clear();

    assert.deepEqual(scene.pass(), []);
  });

  void test('a malformed message is refused', () => {
    const { message } = scene.sv.net;

    message.clear();
    message.writeByte(VoiceCodec.opus << 4);
    message.beginReading();

    assert.equal(scene.sv.voice.receive(scene.sv.svs.clients[0]), false);
  });

  void test('takes a burst, then as many packets as one microphone makes', () => {
    scene.talk(0, ServerVoice.PACKET_BURST + 30, 4);
    assert.equal(scene.pass().filter((pair) => pair === '0>1').length, ServerVoice.PACKET_BURST);

    scene.sv.svs.realtime += 0.2;
    scene.talk(0, 30, 4);
    assert.equal(scene.pass().filter((pair) => pair === '0>1').length, 10); // 0.2 s of 50 a second

    scene.sv.svs.realtime += 3600;
    scene.talk(0, 100, 4);
    assert.equal(scene.pass().filter((pair) => pair === '0>1').length, ServerVoice.PACKET_BURST);
  });

  void test('passes on the end of what piled up in a stall, not the beginning', () => {
    scene.talk(0, ServerVoice.PACKET_BURST + 30, 4);
    scene.pass();

    const sequences = scene.sent.filter(({ listener }) => listener === 1).flatMap(({ packets }) => packets.map(({ sequence }) => sequence));

    assert.deepEqual(sequences, Array.from({ length: ServerVoice.PACKET_BURST }, (_, index) => index + 30));
  });

  void test('packets share messages that stay below the size a network splits up, in order', () => {
    scene.talk(0, 30, 100);
    scene.talk(1, 3, VoiceMessage.MAX_PAYLOAD);
    scene.pass();

    const toThird = scene.sent.filter(({ listener }) => listener === 2);

    assert.ok(toThird.length < 33, 'packets share messages');
    assert.ok(toThird.every(({ size }) => size <= VoiceMessage.MAX_SHARED_SIZE));
    assert.deepEqual(toThird.flatMap(({ packets }) => packets.map(({ sequence }) => sequence)), [...Array(30).keys(), 0, 1, 2]);
  });

  void test('what waits is forgotten when a new map starts', () => {
    scene.talk(0);
    scene.sv.voice.clear();

    assert.deepEqual(scene.pass(), []);
  });

  void test('a paused server passes voices on, also in a frame without a datagram', () => {
    scene.sv.server.paused = true;
    scene.sv.messages.updateToReliableMessages = (): void => {};

    for (const client of scene.sv.svs.clients) {
      client.last_datagram_realtime = scene.sv.svs.realtime;
    }

    scene.talk(0);
    scene.sv.messages.sendClientMessages();

    assert.deepEqual(scene.sent.map(({ listener }) => listener), [1, 2]);
  });

  void test('a client\'s message reaches it through Server.ReadClientMessage', () => {
    const { net } = scene.sv;
    let pending = 1;

    net.GetMessage = (): number => {
      if (pending-- <= 0) {
        return 0;
      }

      net.message.clear();
      VoiceMessage.writeToServer(net.message, { codec: VoiceCodec.opus, generation: 0, sequence: 0, payload: new Uint8Array(3) });
      VoiceMessage.writeToServer(net.message, { codec: VoiceCodec.opus, generation: 0, sequence: 1, payload: new Uint8Array(3) });

      return 2;
    };

    assert.equal(scene.sv.ReadClientMessage(scene.sv.svs.clients[0]), true);
    assert.deepEqual(scene.pass(), ['0>1', '0>1', '0>2', '0>2']);
  });
});

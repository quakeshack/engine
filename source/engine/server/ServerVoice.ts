import type Vector from '../../shared/Vector.ts';
import type { Visibility } from '../common/model/BSP.ts';
import { ServerClient } from './Client.ts';
import type Server from './Server.ts';

import Cvar from '../common/Cvar.ts';
import { voiceReach } from '../../shared/Defs.ts';
import { SzBuffer } from '../network/MSG.ts';
import { VoiceMessage, type HeardVoicePacket, type VoicePacket } from '../network/VoiceMessage.ts';

/** What the server keeps of one player's voice. */
interface SpeakerState {
  /** The packets that arrived since they were last passed on, oldest first. */
  readonly packets: VoicePacket[];
  /** How many more packets are taken now ({@link ServerVoice.PACKETS_PER_SECOND}). */
  budget: number;
  /** Wall-clock seconds at which `budget` was brought up to date. */
  budgetTime: number;
}

/** Where a voice by proximity comes from, worked out once per frame and speaker. */
interface VoiceSource {
  readonly origin: Vector;
  /** Where it can be heard. */
  readonly hearable: Visibility;
}

/**
 * Passes the voices of the players on to those who may hear them. The players are connected to the server only, and the
 * server alone decides who hears whom: it asks the game about every pair (`ServerGameInterface.getVoiceReach`), and a
 * client is never sent a voice it must not hear. It does not decode anything.
 */
export default class ServerVoice {
  /** How many packets a player may send a second: what one microphone makes of them (20 ms each). */
  static readonly PACKETS_PER_SECOND = 50;

  /** How many packets a player may send at once, after a second in which their page or the network stood still. */
  static readonly PACKET_BURST = 50;

  readonly #sv: Server;
  /** By client slot, those who have talked. */
  readonly #speakers = new Map<number, SpeakerState>();
  readonly #message = new SzBuffer(VoiceMessage.MAX_SHARED_SIZE, 'ServerVoice');

  #enabled: Cvar | null = null;
  #proximity: Cvar | null = null;
  #echo: Cvar | null = null;

  /**
   * @param sv The server whose players talk.
   */
  constructor(sv: Server) {
    this.#sv = sv;
  }

  /**
   * Registers the `sv_voip*` variables. The cvar table must exist already.
   */
  register(): void {
    this.#enabled = new Cvar('sv_voip', '1', Cvar.FLAG.SERVER, 'Voice chat on this server: 0 off, 1 on.');
    this.#proximity = new Cvar('sv_voip_proximity', '0', Cvar.FLAG.SERVER, 'How far voices carry, unless the game has a rule of its own: 0 everywhere, 1 by proximity.');
    this.#echo = new Cvar('sv_voip_echo', '0', Cvar.FLAG.SERVER, 'Send every voice back to its speaker too, to test voice chat alone.');
    // Only the clients read it: they do the fading.
    void new Cvar('sv_voip_range', '1000', Cvar.FLAG.SERVER, 'How far a voice by proximity carries, in units.', { min: 1 });
  }

  /**
   * Reads a `clc.voicechat` and keeps its packet until {@link ServerVoice.send}. The packet is dropped while voice chat
   * is off, when the player has not spawned, and beyond what one microphone can produce.
   * @param client The client that sent it.
   * @returns False when the message is malformed.
   */
  receive(client: ServerClient): boolean {
    const packet = VoiceMessage.readFromClient(this.#sv.net.message);

    if (packet === null) {
      return false;
    }

    if (this.#enabled!.value === 0 || client.state !== ServerClient.STATE.SPAWNED) {
      return true;
    }

    const speaker = this.#speakerOf(client);

    // after a stall the end is what the others are waiting for, so it takes the place of the beginning
    if (this.#takeFromBudget(speaker) || speaker.packets.shift() !== undefined) {
      speaker.packets.push(packet);
    }

    return true;
  }

  /**
   * Passes on what arrived since the last call, in unreliable messages of its own for every listener.
   */
  send(): void {
    if (!this.#hasPackets()) {
      return;
    }

    const { gameAPI, time } = this.#sv.server;

    if (gameAPI !== null) {
      gameAPI.time = time;
    }

    const sources = new Map<ServerClient, VoiceSource>();

    for (const listener of this.#sv.svs.iterateSpawnedClients()) {
      this.#sendTo(listener, sources);
    }

    this.clear();
  }

  /**
   * Forgets the packets that wait, for a new map.
   */
  clear(): void {
    for (const speaker of this.#speakers.values()) {
      speaker.packets.length = 0;
    }
  }

  #hasPackets(): boolean {
    for (const speaker of this.#speakers.values()) {
      if (speaker.packets.length > 0) {
        return true;
      }
    }

    return false;
  }

  /**
   * Sends a listener every voice of this frame that reaches them.
   * @param listener The listener.
   * @param sources Where the voices by proximity come from, filled in as they are needed.
   */
  #sendTo(listener: ServerClient, sources: Map<ServerClient, VoiceSource>): void {
    const message = this.#message;

    message.clear();

    for (const client of this.#sv.svs.iterateSpawnedClients()) {
      const packets = this.#speakers.get(client.num)?.packets ?? [];

      if (packets.length === 0) {
        continue;
      }

      const reach = this.#reachOf(client, listener);

      if (reach === voiceReach.none) {
        continue;
      }

      let origin: Vector | null = null;

      if (reach === voiceReach.proximity) {
        const source = this.#sourceOf(client, sources);

        if (!listener.edict.isInPXS(source.hearable)) {
          continue;
        }

        origin = source.origin;
      }

      for (const packet of packets) {
        this.#write(listener, { ...packet, speaker: client.num, origin });
      }
    }

    this.#flush(listener);
  }

  /**
   * Decides how a voice reaches a listener.
   * @param speaker The player who talks.
   * @param listener The player who may hear them.
   * @returns The reach.
   */
  #reachOf(speaker: ServerClient, listener: ServerClient): voiceReach {
    if (speaker === listener) {
      return this.#echo!.value !== 0 ? voiceReach.global : voiceReach.none;
    }

    const hostReach = this.#proximity!.value !== 0 ? voiceReach.proximity : voiceReach.global;

    return this.#sv.server.gameAPI?.getVoiceReach?.(speaker.edict, listener.edict, hostReach) ?? hostReach;
  }

  /**
   * Finds where a speaker's voice comes from: their eyes, and the leaves it can be heard in.
   * @param speaker The player who talks.
   * @param sources What was worked out in this frame already.
   * @returns The source.
   */
  #sourceOf(speaker: ServerClient, sources: Map<ServerClient, VoiceSource>): VoiceSource {
    const known = sources.get(speaker);

    if (known !== undefined) {
      return known;
    }

    const { edict, entity } = speaker;
    const origin = entity.origin.copy().add(entity.view_ofs);
    const source: VoiceSource = { origin, hearable: this.#sv.messages.getHearableSet(edict, origin) };

    sources.set(speaker, source);

    return source;
  }

  /**
   * Adds a packet to the listener's message, and sends what is in there first when it does not fit any more.
   * @param listener The listener.
   * @param packet The packet.
   */
  #write(listener: ServerClient, packet: HeardVoicePacket): void {
    if (!this.#message.hasRoom(VoiceMessage.sizeToClient(packet))) {
      this.#flush(listener);
    }

    VoiceMessage.writeToClient(this.#message, packet);
  }

  /**
   * Sends the message as far as it is written. A connection that is gone is noticed by the next datagram, which drops
   * the client.
   * @param listener The listener.
   */
  #flush(listener: ServerClient): void {
    if (this.#message.cursize === 0) {
      return;
    }

    this.#sv.net.SendUnreliableMessage(listener.netconnection, this.#message);
    this.#message.clear();
  }

  /**
   * Finds what is kept of a player's voice.
   * @param client The player.
   * @returns The state of their slot.
   */
  #speakerOf(client: ServerClient): SpeakerState {
    let speaker = this.#speakers.get(client.num);

    if (speaker === undefined) {
      speaker = { packets: [], budget: ServerVoice.PACKET_BURST, budgetTime: this.#sv.svs.realtime };
      this.#speakers.set(client.num, speaker);
    }

    return speaker;
  }

  /**
   * Takes a packet from what a player may send. The budget fills up with the time and holds a burst at most.
   * @param speaker The player's state.
   * @returns False when nothing is left.
   */
  #takeFromBudget(speaker: SpeakerState): boolean {
    const { realtime } = this.#sv.svs;
    const elapsed = Math.max(0, realtime - speaker.budgetTime);

    speaker.budget = Math.min(ServerVoice.PACKET_BURST, speaker.budget + elapsed * ServerVoice.PACKETS_PER_SECOND);
    speaker.budgetTime = realtime;

    if (speaker.budget < 1) {
      return false;
    }

    speaker.budget--;

    return true;
  }
}

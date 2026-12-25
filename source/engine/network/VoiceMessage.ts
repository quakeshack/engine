import type Vector from '../../shared/Vector.ts';
import type { SzBuffer } from './MSG.ts';
import * as Protocol from './Protocol.ts';

/** How the sound of a voice packet is encoded, with FTE's numbers. Four bits. */
export enum VoiceCodec {
  /** Opus, 48 kHz mono, one packet of 20 ms. */
  opus = 2,
}

/** One voice packet, 20 ms of somebody talking. */
export interface VoicePacket {
  /** How `payload` is encoded, 0 to 15. The server passes on what it does not know. */
  readonly codec: number;
  /** Counts how often the speaker started to talk, 0 to 15 and around: a new one starts the listener afresh. */
  readonly generation: number;
  /** Counts the packets of a generation, 0 to 255 and around. */
  readonly sequence: number;
  /** The encoded sound, 1 to {@link VoiceMessage.MAX_PAYLOAD} bytes. */
  readonly payload: Uint8Array;
}

/** A voice packet as the server hands it to a listener. */
export interface HeardVoicePacket extends VoicePacket {
  /** The slot of the player who talks. */
  readonly speaker: number;
  /** Where the voice comes from, `null` for one that is heard everywhere alike. */
  readonly origin: Vector | null;
}

/**
 * `clc.voicechat` and `svc.voicechat` (protocol 50), in FTE's layout: a byte with the codec (upper half) and the
 * generation, a byte with the sequence, the length as a `uint16` and the encoded sound. To a client the speaker's slot
 * comes first, with its top bit set when a position follows it.
 *
 * Both travel in unreliable messages of their own, never in a datagram (`svc.datagram`): a late datagram is refused
 * whole, a late voice packet may still be in time.
 */
export class VoiceMessage {
  /** The most bytes of encoded sound a packet holds. A longer one makes the message malformed. */
  static readonly MAX_PAYLOAD = 512;

  /** The most bytes {@link VoiceMessage.writeToServer} writes, its `clc` byte included. */
  static readonly MAX_SIZE_TO_SERVER = 5 + VoiceMessage.MAX_PAYLOAD;

  /**
   * The bytes an unreliable message with voice packets stays below in both directions, so that no network on the way
   * splits it up: it would be lost whole when one of its parts is.
   */
  static readonly MAX_SHARED_SIZE = 1100;

  static readonly #HAS_ORIGIN = 0x80;

  /**
   * The bytes {@link VoiceMessage.writeToServer} writes, its `clc` byte included.
   * @param packet The packet.
   * @returns The size.
   */
  static sizeToServer(packet: VoicePacket): number {
    return 5 + packet.payload.length;
  }

  /**
   * The bytes {@link VoiceMessage.writeToClient} writes, its `svc` byte included.
   * @param packet The packet.
   * @returns The size.
   */
  static sizeToClient(packet: HeardVoicePacket): number {
    return 6 + (packet.origin !== null ? 12 : 0) + packet.payload.length;
  }

  /**
   * Writes a whole `clc.voicechat`, its `clc` byte first.
   * @param message Where to write.
   * @param packet The packet.
   */
  static writeToServer(message: SzBuffer, packet: VoicePacket): void {
    message.writeByte(Protocol.clc.voicechat);
    VoiceMessage.#writePacket(message, packet);
  }

  /**
   * Reads a `clc.voicechat` after its `clc` byte.
   * @param message Where to read from.
   * @returns The packet, `null` when the message is malformed.
   */
  static readFromClient(message: SzBuffer): VoicePacket | null {
    return VoiceMessage.#readPacket(message);
  }

  /**
   * Writes a whole `svc.voicechat`, its `svc` byte first.
   * @param message Where to write.
   * @param packet The packet.
   */
  static writeToClient(message: SzBuffer, packet: HeardVoicePacket): void {
    console.assert(packet.speaker >= 0 && packet.speaker < VoiceMessage.#HAS_ORIGIN, 'speaker slot out of range', packet.speaker);

    message.writeByte(Protocol.svc.voicechat);
    message.writeByte(packet.speaker | (packet.origin !== null ? VoiceMessage.#HAS_ORIGIN : 0));

    if (packet.origin !== null) {
      message.writeCoordVector(packet.origin);
    }

    VoiceMessage.#writePacket(message, packet);
  }

  /**
   * Reads a `svc.voicechat` after its `svc` byte.
   * @param message Where to read from.
   * @returns The packet, `null` when the message is malformed.
   */
  static readFromServer(message: SzBuffer): HeardVoicePacket | null {
    const slot = message.readByte();
    const origin = (slot & VoiceMessage.#HAS_ORIGIN) !== 0 ? message.readCoordVector() : null;
    const packet = VoiceMessage.#readPacket(message);

    if (packet === null) {
      return null;
    }

    return { ...packet, speaker: slot & ~VoiceMessage.#HAS_ORIGIN, origin };
  }

  static #writePacket(message: SzBuffer, { codec, generation, sequence, payload }: VoicePacket): void {
    console.assert(codec >= 0 && codec <= 15, 'voice codec out of range', codec);
    console.assert(generation >= 0 && generation <= 15, 'voice generation out of range', generation);
    console.assert(payload.length > 0 && payload.length <= VoiceMessage.MAX_PAYLOAD, 'voice payload out of range', payload.length);

    message.writeByte((codec << 4) | generation);
    message.writeByte(sequence);
    message.writeUint16(payload.length);
    message.write(payload, payload.length);
  }

  static #readPacket(message: SzBuffer): VoicePacket | null {
    const kind = message.readByte();
    const sequence = message.readByte();
    const length = message.readUint16();

    if (message.badread || length === 0 || length > VoiceMessage.MAX_PAYLOAD) {
      return null;
    }

    const payload = message.read(length);

    return message.badread ? null : { codec: kind >> 4, generation: kind & 15, sequence, payload };
  }
}

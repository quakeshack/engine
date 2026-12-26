import type Vector from '../../shared/Vector.ts';
import type { SzBuffer } from './MSG.ts';
import * as Protocol from './Protocol.ts';

/** The bits of the field mask that opens `svc.sound` and `svc.stopsound` (NetQuake's `SND_*`, FTE's and DarkPlaces' `NQSND_*`). */
export enum SoundField {
  /** A volume byte follows; without it the volume is 255. */
  volume = 1 << 0,
  /** An attenuation byte (times 64) follows; without it the attenuation is 1. */
  attenuation = 1 << 1,
  /** The entity goes as a `uint16` and the channel as a byte, instead of both packed into one short. */
  largeEntity = 1 << 3,
}

/** A `svc.sound` message, as the server writes it and the client reads it. */
export interface SoundStart {
  /** The entity the sound plays on, 0 to 65535. */
  readonly entity: number;
  /** The entity's channel, 0 to 255. */
  readonly channel: number;
  /** The entry in the sound list, 1 to 255. */
  readonly soundIndex: number;
  /** Where the sound starts. */
  readonly origin: Vector;
  /** 0 to 255. */
  readonly volume: number;
  /** 0 to 4 (sent in steps of 1/64). */
  readonly attenuation: number;
}

/** A `svc.stopsound` message, as the server writes it and the client reads it. */
export interface SoundStop {
  /** The entity whose sound stops, 0 to 65535. */
  readonly entity: number;
  /** The entity's channel, 0 to 255. */
  readonly channel: number;
}

/**
 * `svc.sound` and `svc.stopsound`. Both open with a field mask byte; the entity and the channel then go packed into
 * one `uint16` (`entity << 3 | channel`) while they fit, entities up to 8191 and channels up to 7, otherwise with
 * {@link SoundField.largeEntity} as a `uint16` entity and a byte channel (protocol 48). `svc.sound` has FTE's and
 * DarkPlaces' shape; `svc.stopsound` is a short in those engines and in protocol 47, and has no large form there, so it
 * takes the field mask of `svc.sound` here. Until protocol 48 the packed short was read signed: an entity from 4096 on
 * played or stopped its sounds on a wrong, negative entity.
 */
export class SoundMessage {
  static readonly #MAX_PACKED_ENTITY = 0x1fff;
  static readonly #MAX_PACKED_CHANNEL = 0x7;

  /** The most bytes {@link SoundMessage.writeStart} writes, its `svc` byte included. */
  static readonly MAX_START_SIZE = 20;

  /** The most bytes {@link SoundMessage.writeStop} writes, its `svc` byte included. */
  static readonly MAX_STOP_SIZE = 5;

  /**
   * Writes a whole `svc.sound`, its `svc` byte first.
   * @param message Where to write.
   * @param sound What to play.
   */
  static writeStart(message: SzBuffer, sound: SoundStart): void {
    console.assert(sound.soundIndex >= 1 && sound.soundIndex <= 255, 'sound index out of range', sound.soundIndex);

    let fieldMask = SoundMessage.#entityField(sound.entity, sound.channel);

    if (sound.volume !== 255) {
      fieldMask |= SoundField.volume;
    }
    if (sound.attenuation !== 1.0) {
      fieldMask |= SoundField.attenuation;
    }

    message.writeByte(Protocol.svc.sound);
    message.writeByte(fieldMask);
    if ((fieldMask & SoundField.volume) !== 0) {
      message.writeByte(sound.volume);
    }
    if ((fieldMask & SoundField.attenuation) !== 0) {
      message.writeByte(Math.floor(sound.attenuation * 64.0));
    }
    SoundMessage.#writeEntity(message, fieldMask, sound.entity, sound.channel);
    message.writeByte(sound.soundIndex);
    message.writeCoordVector(sound.origin);
  }

  /**
   * Reads a `svc.sound` after its `svc` byte.
   * @param message Where to read from.
   * @returns What to play.
   */
  static readStart(message: SzBuffer): SoundStart {
    const fieldMask = message.readByte();
    const volume = (fieldMask & SoundField.volume) !== 0 ? message.readByte() : 255;
    const attenuation = (fieldMask & SoundField.attenuation) !== 0 ? message.readByte() / 64.0 : 1.0;
    const { entity, channel } = SoundMessage.#readEntity(message, fieldMask);
    const soundIndex = message.readByte();
    const origin = message.readCoordVector();

    return { entity, channel, soundIndex, origin, volume, attenuation };
  }

  /**
   * Writes a whole `svc.stopsound`, its `svc` byte first.
   * @param message Where to write.
   * @param entity The entity whose sound stops.
   * @param channel Its channel.
   */
  static writeStop(message: SzBuffer, entity: number, channel: number): void {
    const fieldMask = SoundMessage.#entityField(entity, channel);

    message.writeByte(Protocol.svc.stopsound);
    message.writeByte(fieldMask);
    SoundMessage.#writeEntity(message, fieldMask, entity, channel);
  }

  /**
   * Reads a `svc.stopsound` after its `svc` byte.
   * @param message Where to read from.
   * @returns The entity and channel whose sound stops.
   */
  static readStop(message: SzBuffer): SoundStop {
    return SoundMessage.#readEntity(message, message.readByte());
  }

  static #entityField(entity: number, channel: number): number {
    console.assert(entity >= 0 && entity <= 0xffff, 'sound entity out of range', entity);
    console.assert(channel >= 0 && channel <= 0xff, 'sound channel out of range', channel);

    if (entity > SoundMessage.#MAX_PACKED_ENTITY || channel > SoundMessage.#MAX_PACKED_CHANNEL) {
      return SoundField.largeEntity;
    }

    return 0;
  }

  static #writeEntity(message: SzBuffer, fieldMask: number, entity: number, channel: number): void {
    if ((fieldMask & SoundField.largeEntity) !== 0) {
      message.writeUint16(entity);
      message.writeByte(channel);
      return;
    }

    message.writeUint16((entity << 3) | channel);
  }

  static #readEntity(message: SzBuffer, fieldMask: number): SoundStop {
    if ((fieldMask & SoundField.largeEntity) !== 0) {
      const entity = message.readUint16();

      return { entity, channel: message.readByte() };
    }

    const packed = message.readUint16();

    return { entity: packed >> 3, channel: packed & 7 };
  }
}

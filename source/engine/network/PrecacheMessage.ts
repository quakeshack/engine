import { HostError } from '../common/Errors.ts';
import { ModelPrecacheFlags } from '../../shared/ModelPrecacheFlags.ts';
import type { SzBuffer } from './MSG.ts';
import * as Protocol from './Protocol.ts';

/** What a `svc.precache` message announces, in the top two bits of its index (FTE's and DarkPlaces' `PC_*`). */
export enum PrecacheKind {
  model = 0x0000,
  sound = 0x8000,
}

/** A `svc.precache` message as the client reads it. */
export interface ReceivedPrecache {
  readonly kind: PrecacheKind;
  /** The entry in the model or sound list, 1 to 255. */
  readonly index: number;
  readonly name: string;
  /** The hints of a model, as `serverdata` carries them; `none` for a sound. */
  readonly flags: ModelPrecacheFlags;
}

/**
 * `svc.precache`, the model or sound a server precaches while its map runs, sent reliably to every connected client
 * (protocol 47). The shape of FTE's `svcfte_precache` and DarkPlaces' `svcdp_precache`: a short holding the index
 * with the kind in its top two bits, then the name; a model is followed by one byte of {@link ModelPrecacheFlags},
 * which those engines do not have. A client that connects later gets the entry in `serverdata` instead.
 */
export class PrecacheMessage {
  static readonly #KIND_MASK = 0xc000;

  /** The highest index the entity updates and sound messages can carry, which send it as a byte. */
  static readonly MAX_INDEX = 255;

  /**
   * Writes the whole message, its `svc` byte first.
   * @param message Where to write.
   * @param kind A model or a sound.
   * @param index Its entry in the server's list, 1 to {@link PrecacheMessage.MAX_INDEX}.
   * @param name The file name.
   * @param flags The hints of a model; ignored for a sound.
   */
  static write(message: SzBuffer, kind: PrecacheKind, index: number, name: string, flags: ModelPrecacheFlags = ModelPrecacheFlags.none): void {
    console.assert(index >= 1 && index <= PrecacheMessage.MAX_INDEX, 'precache index out of range', index);

    message.writeByte(Protocol.svc.precache);
    message.writeUint16(index | kind);
    message.writeString(name);

    if (kind === PrecacheKind.model) {
      message.writeByte(flags);
    }
  }

  /**
   * Reads the message after its `svc` byte.
   * @param message Where to read from.
   * @returns What was announced.
   * @throws HostError for a kind this engine does not know (FTE's particles) and for an index out of range.
   */
  static read(message: SzBuffer): ReceivedPrecache {
    const code = message.readUint16();
    const name = message.readString();
    const index = code & ~PrecacheMessage.#KIND_MASK;
    const kind = (code & PrecacheMessage.#KIND_MASK) as PrecacheKind;

    switch (kind) {
      case PrecacheKind.model:
        return { kind, index: PrecacheMessage.#checkIndex(index, name), name, flags: message.readByte() };

      case PrecacheKind.sound:
        return { kind, index: PrecacheMessage.#checkIndex(index, name), name, flags: ModelPrecacheFlags.none };

      default:
        throw new HostError(`svc.precache: unknown kind 0x${(code & PrecacheMessage.#KIND_MASK).toString(16)} for ${name}`);
    }
  }

  static #checkIndex(index: number, name: string): number {
    if (index < 1 || index > PrecacheMessage.MAX_INDEX) {
      throw new HostError(`svc.precache: index ${index} of ${name} out of range`);
    }

    return index;
  }
}

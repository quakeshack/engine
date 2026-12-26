import Vector from '../../shared/Vector.ts';
import { DatagramContents, EntityDeltaFields } from './DatagramContents.ts';
import type { DatagramOutcome } from './DatagramLog.ts';

/**
 * What a client has to be sent again because the datagram that carried it was lost: FTE's resend bits. Only which fields
 * is kept, not their values: what goes out is the state of the moment it does. A client that acknowledges nothing (a page
 * in the background, on a connection that loses nothing) is not repeated anything: the fields are collected and go out
 * once it is heard again.
 */
export class PendingResends implements DatagramOutcome {
  /** By edict number, the fields lost and not written since. */
  readonly #entities = new Map<number, EntityDeltaFields>();
  /** The `clientdata` fields lost and not written since. */
  #clientdataFields = 0;
  /** Whether the client is silent. */
  #paused = false;

  /** Where the client has to look, `null` once a datagram that said so arrived. */
  #turnAngles: Vector | null = null;
  /** Names the last turn, a byte: the client takes each once, however often it is sent. */
  #turnSerial = 0;

  /**
   * The fields of an entity to write even though the client is taken to hold them.
   * @param edictNumber The entity.
   * @returns The fields, `null` when there are none, or none for now.
   */
  getEntity(edictNumber: number): Readonly<EntityDeltaFields> | null {
    return this.#paused ? null : this.#entities.get(edictNumber) ?? null;
  }

  /**
   * Notes that the fields {@link PendingResends.getEntity} names were written into a datagram, or are of no use any more.
   * @param edictNumber The entity.
   */
  settleEntity(edictNumber: number): void {
    if (!this.#paused) {
      this.#entities.delete(edictNumber);
    }
  }

  /**
   * Takes the `clientdata` fields to write even though the client is taken to hold them. They count as written.
   * @returns A bit for each of `clientdataFields`.
   */
  takeClientdataFields(): number {
    if (this.#paused) {
      return 0;
    }

    const fields = this.#clientdataFields;

    this.#clientdataFields = 0;

    return fields;
  }

  /**
   * Turns the client's view. The turn is part of every datagram until one of them arrived.
   * @param angles Where to look; copied.
   */
  turn(angles: Vector): void {
    this.#turnAngles = angles.copy();
    this.#turnSerial = (this.#turnSerial + 1) & 0xff;
  }

  /**
   * Where the client has to look.
   * @returns The angles, `null` when it already knows.
   */
  get turnAngles(): Readonly<Vector> | null {
    return this.#turnAngles;
  }

  /**
   * The name of the last turn, sent with its angles.
   * @returns A byte.
   */
  get turnSerial(): number {
    return this.#turnSerial;
  }

  /** Notes that the last turn reached the client, or will: it went into a reliable message. */
  settleTurn(): void {
    this.#turnAngles = null;
  }

  datagramArrived(contents: DatagramContents): void {
    if (contents.turnSerial === this.#turnSerial) {
      this.settleTurn();
    }
  }

  datagramLost(contents: DatagramContents): void {
    this.#clientdataFields |= contents.clientdataFields;

    contents.forEachEntity((edictNumber, bits, sequenceFields, gameFields) => {
      let fields = this.#entities.get(edictNumber);

      if (fields === undefined) {
        fields = new EntityDeltaFields();
        this.#entities.set(edictNumber, fields);
      }

      fields.bits |= bits;
      fields.sequenceFields |= sequenceFields;
      fields.gameFields |= gameFields;
    });
  }

  clientSilent(): void {
    this.#paused = true;
  }

  clientHeard(): void {
    this.#paused = false;
  }

  /** Forgets everything, for a client that starts over. The serial of the turns goes on. */
  clear(): void {
    this.#entities.clear();
    this.#clientdataFields = 0;
    this.#paused = false;
    this.#turnAngles = null;
  }
}

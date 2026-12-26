import type { SzBuffer } from './MSG.ts';
import * as Protocol from './Protocol.ts';

/** A `clc.ack` message, as the client writes it and the server reads it. */
export interface DatagramAck {
  /** The newest datagram the client took. */
  readonly newest: number;
  /** Which of the 32 datagrams before it the client took: bit 0 for the one right before it, bit 31 for the oldest. */
  readonly arrived: number;
}

/**
 * `svc.datagram` and `clc.ack`: how a datagram to a client is numbered and how the client says which ones it took
 * (protocol 49). Every datagram opens with `svc.datagram` and a `uint16` sequence, counted per connection; it wraps, so
 * two of them are only ever compared with {@link DatagramAcks.distance}. Each datagram is named in many
 * acknowledgements, so a lost acknowledgement costs nothing.
 */
export class DatagramAcks {
  /** The bytes {@link DatagramAcks.writeHeader} writes, its `svc` byte included. */
  static readonly HEADER_SIZE = 3;

  /** The bytes {@link DatagramAcks.writeAck} writes, its `clc` byte included. */
  static readonly ACK_SIZE = 7;

  /** How many datagrams before the newest one an acknowledgement names. */
  static readonly ARRIVED_BITS = 32;

  /**
   * The sequence after another one.
   * @param sequence A sequence.
   * @param steps How many datagrams further, negative for earlier ones.
   * @returns The sequence, wrapped into 16 bits.
   */
  static advance(sequence: number, steps = 1): number {
    return (sequence + steps) & 0xffff;
  }

  /**
   * How many datagrams lie between two sequences, across the wrap.
   * @param sequence A sequence.
   * @param reference The sequence to measure from.
   * @returns Positive when `sequence` is newer than `reference`, 0 for the same one, negative when it is older.
   */
  static distance(sequence: number, reference: number): number {
    return ((sequence - reference) << 16) >> 16;
  }

  /**
   * Whether an acknowledgement says that a datagram was taken.
   * @param ack The acknowledgement.
   * @param sequence The datagram.
   * @returns False for one it says was not taken, and for one it says nothing about (newer, or too old).
   */
  static isNamed(ack: DatagramAck, sequence: number): boolean {
    const age = DatagramAcks.distance(ack.newest, sequence);

    if (age === 0) {
      return true;
    }

    return age > 0 && age <= DatagramAcks.ARRIVED_BITS && ((ack.arrived >>> (age - 1)) & 1) === 1;
  }

  /**
   * Writes a whole `svc.datagram`, its `svc` byte first. It has to be the first message of the datagram.
   * @param message The datagram.
   * @param sequence Its sequence.
   */
  static writeHeader(message: SzBuffer, sequence: number): void {
    message.writeByte(Protocol.svc.datagram);
    message.writeUint16(sequence);
  }

  /**
   * Reads a `svc.datagram` after its `svc` byte.
   * @param message Where to read from.
   * @returns The sequence of the datagram.
   */
  static readHeader(message: SzBuffer): number {
    return message.readUint16();
  }

  /**
   * Writes a whole `clc.ack`, its `clc` byte first.
   * @param message Where to write.
   * @param ack What the client took.
   */
  static writeAck(message: SzBuffer, ack: DatagramAck): void {
    message.writeByte(Protocol.clc.ack);
    message.writeUint16(ack.newest);
    message.writeUint32(ack.arrived);
  }

  /**
   * Reads a `clc.ack` after its `clc` byte.
   * @param message Where to read from.
   * @returns What the client took.
   */
  static readAck(message: SzBuffer): DatagramAck {
    const newest = message.readUint16();

    return { newest, arrived: message.readUint32() };
  }
}

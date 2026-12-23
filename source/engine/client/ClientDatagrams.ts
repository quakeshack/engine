import type { SzBuffer } from '../network/MSG.ts';
import { DatagramAcks, type DatagramAck } from '../network/DatagramAcks.ts';
import * as Protocol from '../network/Protocol.ts';

/**
 * Which datagrams of the server this client took, and what of that the server has not been told yet. One per
 * connection; `svc.serverdata` starts it over with the sequence the next datagram will have.
 */
export default class ClientDatagrams {
  /**
   * The most `clc.ack` messages one call writes. Each covers at least 33 datagrams, so this many reach further back than
   * the server remembers; a page that was in the background for longer would only name datagrams it counts as lost.
   */
  static readonly #MAX_ACKS = Math.ceil(Protocol.update_backup / (DatagramAcks.ARRIVED_BITS + 1)) + 1;

  /** The most bytes {@link ClientDatagrams.writeAcks} writes. */
  static readonly MAX_ACKS_SIZE = ClientDatagrams.#MAX_ACKS * DatagramAcks.ACK_SIZE;

  /** The newest datagram taken, or the one before the first when none was taken since the last start. */
  #newest = DatagramAcks.advance(0, -1);
  /** Whether a datagram was taken since the last start. */
  #started = false;
  /** Which of the 32 before it were taken, as `DatagramAck.arrived` says it. */
  #arrived = 0;
  /** The oldest datagram taken that no written acknowledgement names, `null` when there is none. */
  #oldestUnnamed: number | null = null;
  /** Acknowledgements that are complete because a newer datagram no longer fits into them, oldest first. */
  readonly #complete: DatagramAck[] = [];

  /**
   * Starts over: nothing before a sequence is of interest any more.
   * @param nextSequence The sequence the next datagram will have.
   */
  restart(nextSequence: number): void {
    this.#newest = DatagramAcks.advance(nextSequence, -1);
    this.#started = false;
    this.#arrived = 0;
    this.#oldestUnnamed = null;
    this.#complete.length = 0;
  }

  /**
   * Whether a datagram is not newer than the newest one taken, or from before the last start. It must not be applied:
   * what it says is older than what the client holds, and the server sends it again.
   * @param sequence The sequence of the datagram.
   * @returns True when it is late.
   */
  isLate(sequence: number): boolean {
    return DatagramAcks.distance(sequence, this.#newest) <= 0;
  }

  /**
   * Notes that a datagram is applied. A late one never is, and is never acknowledged.
   * @param sequence The sequence of the datagram.
   */
  take(sequence: number): void {
    if (this.isLate(sequence)) {
      return;
    }

    const ahead = DatagramAcks.distance(sequence, this.#newest);

    if (this.#oldestUnnamed !== null && DatagramAcks.distance(sequence, this.#oldestUnnamed) > DatagramAcks.ARRIVED_BITS) {
      this.#complete.push({ newest: this.#newest, arrived: this.#arrived });
      this.#oldestUnnamed = null;

      if (this.#complete.length >= ClientDatagrams.#MAX_ACKS) {
        this.#complete.shift();
      }
    }

    if (ahead > DatagramAcks.ARRIVED_BITS) {
      this.#arrived = 0;
    } else {
      // A shift by 32 is a shift by 0 in JavaScript.
      const earlier = ahead === 32 ? 0 : this.#arrived << ahead;
      const previous = this.#started ? 1 << (ahead - 1) : 0;

      this.#arrived = (earlier | previous) >>> 0;
    }

    this.#newest = sequence;
    this.#started = true;
    this.#oldestUnnamed ??= sequence;
  }

  /**
   * Writes the acknowledgements of every datagram taken since the last call, oldest first; nothing when there is none.
   * @param message Where to write, with room for {@link ClientDatagrams.MAX_ACKS_SIZE} bytes.
   */
  writeAcks(message: SzBuffer): void {
    if (this.#oldestUnnamed === null) {
      return;
    }

    for (const ack of this.#complete) {
      DatagramAcks.writeAck(message, ack);
    }

    DatagramAcks.writeAck(message, { newest: this.#newest, arrived: this.#arrived });

    this.#oldestUnnamed = null;
    this.#complete.length = 0;
  }
}

import { DatagramAcks, type DatagramAck } from '../network/DatagramAcks.ts';
import * as Protocol from '../network/Protocol.ts';
import { DatagramContents } from './DatagramContents.ts';

/** Who is told what became of the datagrams of a {@link DatagramLog} and what they carried. */
export interface DatagramOutcome {
  /** The client applied the datagram. `contents` is only valid during the call. */
  datagramArrived(contents: DatagramContents): void;
  /** The client did not apply the datagram, or it is not known whether it did. `contents` is only valid during the call. */
  datagramLost(contents: DatagramContents): void;
  /** The client has acknowledged nothing for as many datagrams as are remembered. */
  clientSilent(): void;
  /** The client acknowledged something. */
  clientHeard(): void;
}

/** What the server remembers of a datagram it sent. */
interface DatagramRecord {
  sequence: number;
  /** Wall-clock seconds at which it was sent. */
  sentAt: number;
  /** Whether it is still open if the datagram arrived. */
  outstanding: boolean;
  /** What it carried that has to be sent again if it is lost. */
  readonly contents: DatagramContents;
}

/**
 * The datagrams a client was sent, and what became of them: the last `Protocol.update_backup` are remembered until an
 * acknowledgement settles them as arrived or lost. One whose place is needed again before that counts as lost, as in
 * FTE (`SV_ReplaceEntityFrame`). The ping and the loss of the client come from here, and what was lost is handed on to be
 * sent again (`PendingResends`).
 */
export class DatagramLog {
  /** How many round trips the ping is averaged over. */
  static readonly #PING_SAMPLES = 16;

  /** How many settled datagrams the loss is counted over. */
  static readonly #LOSS_SAMPLES = 64;

  readonly #records: DatagramRecord[] = Array.from({ length: Protocol.update_backup }, (): DatagramRecord => ({
    sequence: 0,
    sentAt: 0.0,
    outstanding: false,
    contents: new DatagramContents(),
  }));
  readonly #outcome: DatagramOutcome | null;
  #nextSequence = 0;

  /** Round trips in seconds, a ring once it is full. */
  readonly #roundTrips: number[] = [];
  #roundTripCount = 0;

  /** Whether each of the last settled datagrams was lost, a ring once it is full. */
  readonly #losses: boolean[] = [];
  #settledCount = 0;

  /**
   * @param outcome Who is told what became of each datagram, `null` when only the ping and the loss matter.
   */
  constructor(outcome: DatagramOutcome | null = null) {
    this.#outcome = outcome;
  }

  /**
   * The sequence the next datagram will have. It goes on over map changes and over the clients of a slot.
   * @returns The sequence.
   */
  get nextSequence(): number {
    return this.#nextSequence;
  }

  /**
   * The mean time from sending a datagram to its acknowledgement.
   * @returns Seconds, 0 before the first acknowledgement.
   */
  get ping(): number {
    if (this.#roundTrips.length === 0) {
      return 0.0;
    }

    return this.#roundTrips.reduce((sum, roundTrip) => sum + roundTrip, 0.0) / this.#roundTrips.length;
  }

  /**
   * The share of the last settled datagrams that were lost.
   * @returns 0 to 1.
   */
  get loss(): number {
    if (this.#losses.length === 0) {
      return 0.0;
    }

    return this.#losses.filter((lost) => lost).length / this.#losses.length;
  }

  /**
   * Starts the datagram with {@link DatagramLog.nextSequence}, before anything is written into it: the one whose place it
   * takes is settled, so what that one lost can already go into this one.
   * @returns Where to note what the datagram carries, empty.
   */
  open(): DatagramContents {
    const record = this.#recordOf(this.#nextSequence);

    this.#vacate(record);
    record.contents.clear();

    return record.contents;
  }

  /**
   * Notes that the datagram with {@link DatagramLog.nextSequence} was sent, with the contents noted since
   * {@link DatagramLog.open}.
   * @param now Wall-clock seconds.
   */
  record(now: number): void {
    const record = this.#recordOf(this.#nextSequence);

    this.#vacate(record);
    record.sequence = this.#nextSequence;
    record.sentAt = now;
    record.outstanding = true;

    this.#nextSequence = DatagramAcks.advance(this.#nextSequence);
  }

  /**
   * Settles every datagram up to the newest one an acknowledgement names: those it names arrived, the others are lost.
   * A datagram that is settled stays so, whatever an older or repeated acknowledgement says.
   * @param ack What the client says it took.
   * @param now Wall-clock seconds.
   */
  acknowledge(ack: DatagramAck, now: number): void {
    if (DatagramAcks.distance(ack.newest, this.#nextSequence) >= 0) {
      return; // never sent
    }

    this.#outcome?.clientHeard();

    for (let age = this.#records.length; age > 0; age--) {
      const record = this.#recordOf(DatagramAcks.advance(this.#nextSequence, -age));

      if (!record.outstanding || DatagramAcks.distance(record.sequence, ack.newest) > 0) {
        continue;
      }

      // Only the newest one was acknowledged at once: the others waited for this acknowledgement when one got lost, or
      // for the client's next frame when it took several.
      if (record.sequence === ack.newest) {
        this.#roundTrips[this.#roundTripCount++ % DatagramLog.#PING_SAMPLES] = now - record.sentAt;
      }

      this.#settle(record, !DatagramAcks.isNamed(ack, record.sequence));
    }
  }

  /**
   * Forgets the datagrams still under way, for a client that starts over on another map: whether they arrive no longer
   * matters. Its ping and loss stay.
   */
  forgetOutstanding(): void {
    for (const record of this.#records) {
      record.outstanding = false;
      record.contents.clear();
    }
  }

  /**
   * Forgets everything about the client, for the next one in its slot. The sequence goes on.
   */
  clear(): void {
    this.forgetOutstanding();
    this.#roundTrips.length = 0;
    this.#roundTripCount = 0;
    this.#losses.length = 0;
    this.#settledCount = 0;
  }

  #recordOf(sequence: number): DatagramRecord {
    return this.#records[sequence & Protocol.update_mask];
  }

  /**
   * Makes room for the next datagram. One that is still open there has seen no acknowledgement of anything newer either.
   * @param record The place.
   */
  #vacate(record: DatagramRecord): void {
    if (!record.outstanding) {
      return;
    }

    this.#settle(record, true);
    this.#outcome?.clientSilent();
  }

  #settle(record: DatagramRecord, lost: boolean): void {
    record.outstanding = false;
    this.#losses[this.#settledCount++ % DatagramLog.#LOSS_SAMPLES] = lost;

    if (lost) {
      this.#outcome?.datagramLost(record.contents);
    } else {
      this.#outcome?.datagramArrived(record.contents);
    }

    record.contents.clear();
  }
}

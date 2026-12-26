import type { VoicePacket } from '../../network/VoiceMessage.ts';
import { VOICE_FRAME_SECONDS, VOICE_SAMPLE_RATE } from './VoiceFormat.ts';

/** A voice packet that is ready to be decoded. */
export interface DueVoicePacket {
  /** The encoded sound. */
  readonly payload: Uint8Array;
  /** When it has to be heard, on the clock `now` comes from. */
  readonly time: number;
}

/**
 * Puts the packets of one speaker in order and says when each is heard. It knows nothing about audio: times are seconds
 * on whatever clock the caller uses.
 *
 * The first packet of a sentence is heard a little after it came ({@link VoiceJitterBuffer.START_DELAY}), and every other
 * one as many packets later as its sequence number says, so the network may take that much longer for a packet before it
 * is missed. A packet that comes later than that moves the rest of the sentence back. Nothing moves it back further than
 * {@link VoiceJitterBuffer.MAX_DELAY}: after a stall, when a pile of packets comes at once, only the end of the pile is heard.
 */
export default class VoiceJitterBuffer {
  /** Seconds between the arrival of a sentence and its sound, as long as no packet came too late. */
  static readonly START_DELAY = 0.06;

  /** The most seconds the newest packet waits for its turn. */
  static readonly MAX_DELAY = 0.2;

  /** A packet that is due sooner than this cannot be decoded in time and counts as late. */
  static readonly #SHORTEST_NOTICE = 0.01;

  /** How far ahead a late packet is put, so that the next one, as late as it, still is in time. */
  static readonly #NOTICE_AFTER_LATE = 0.03;

  /** How long before its turn a missing packet is given up. The caller asks once per frame, so it has to be more than one. */
  static readonly #GIVE_UP_NOTICE = 0.04;

  /** After this many seconds without a packet the next one starts a sentence, whatever its generation. */
  static readonly #SILENCE = 1.0;

  /** The generation of the current sentence, `null` before the first. */
  #generation: number | null = null;

  /** When the packet with index 0 is heard. Always on a sample, so that packets join without a seam. */
  #start = 0;

  /** The delay the next sentence begins with. */
  #delay = VoiceJitterBuffer.START_DELAY;

  /** The index of the packet that is handed out next. */
  #next = 0;

  /** The highest index taken so far. */
  #newest = 0;

  /** The sequence number of the newest packet. */
  #newestSequence = 0;

  /** When the last packet was kept. */
  #lastTaken = -Infinity;

  /** Until when there is sound already. */
  #filledUntil = -Infinity;

  /** The packets that wait for a missing one before them or for {@link VoiceJitterBuffer.release}, by index. */
  readonly #waiting = new Map<number, Uint8Array>();

  /** @returns Whether there are packets that were not handed out yet. */
  get isWaiting(): boolean {
    return this.#waiting.size > 0;
  }

  /**
   * Takes a packet from the network. One that comes twice, too late to be heard or from a sentence that is over is dropped.
   * @param packet The packet.
   * @param now The time.
   */
  take({ generation, sequence, payload }: VoicePacket, now: number): void {
    if (this.#startsSentence(generation, now)) {
      this.#beginSentence(generation, sequence, now);
    } else if (generation !== this.#generation) {
      return;
    }

    // the nearest index with that sequence number: 255 is followed by 0
    const ahead = ((sequence - this.#newestSequence + 128) & 255) - 128;
    const index = this.#newest + ahead;

    if (index < this.#next) {
      return;
    }

    // not for a dropped one: when the numbers have run away from ours, the silence has to end the sentence
    this.#lastTaken = now;
    this.#waiting.set(index, payload);

    if (ahead > 0) {
      this.#newest = index;
      this.#newestSequence = sequence;
    }
  }

  /**
   * Hands out the packets that can be decoded now, in order. To be called once per frame, after the frame's packets were
   * taken: what came in one pile has to be judged as one.
   * @param now The time.
   * @returns The packets and when they are heard, each once.
   */
  release(now: number): DueVoicePacket[] {
    const due: DueVoicePacket[] = [];

    if (this.#waiting.size === 0) {
      return due;
    }

    this.#adjustDelay(now);

    while (this.#waiting.size > 0) {
      const payload = this.#waiting.get(this.#next);
      const time = this.#timeOf(this.#next);

      if (payload === undefined && time - now > VoiceJitterBuffer.#GIVE_UP_NOTICE) {
        break; // it may come yet
      }

      this.#waiting.delete(this.#next);
      this.#next++;

      // half a sample of tolerance: the times are sums
      const isFree = time >= Math.max(now, this.#filledUntil) - 0.5 / VOICE_SAMPLE_RATE;

      if (payload !== undefined && isFree) {
        this.#filledUntil = time + VOICE_FRAME_SECONDS;
        due.push({ payload, time });
      }
    }

    return due;
  }

  /**
   * Whether a packet is the first of a sentence.
   * @param generation Its generation.
   * @param now The time.
   * @returns False also for a packet of an earlier sentence that was overtaken.
   */
  #startsSentence(generation: number, now: number): boolean {
    if (this.#generation === null || now - this.#lastTaken > VoiceJitterBuffer.#SILENCE) {
      return true;
    }

    const ahead = (generation - this.#generation) & 15;

    return ahead > 0 && ahead < 8;
  }

  #beginSentence(generation: number, sequence: number, now: number): void {
    this.#waiting.clear();
    this.#generation = generation;
    this.#next = 0;
    this.#newest = 0;
    this.#newestSequence = sequence;
    this.#setStart(now + this.#delay);

    // a connection that was bad a moment ago probably still is, but one stall must not count forever
    this.#delay = (this.#delay + VoiceJitterBuffer.START_DELAY) / 2;
  }

  /**
   * Moves the sentence back when a packet came too late, and forward when more waits than ever should.
   * @param now The time.
   */
  #adjustDelay(now: number): void {
    const oldest = this.#timeOf(Math.min(...this.#waiting.keys()));

    if (oldest - now < VoiceJitterBuffer.#SHORTEST_NOTICE) {
      const back = now + VoiceJitterBuffer.#NOTICE_AFTER_LATE - oldest;

      this.#setStart(this.#start + back);
      this.#delay = Math.min(this.#delay + back, VoiceJitterBuffer.MAX_DELAY);
    }

    const excess = this.#timeOf(this.#newest) - (now + VoiceJitterBuffer.MAX_DELAY);

    if (excess > 0) {
      this.#setStart(this.#start - excess);
    }
  }

  #timeOf(index: number): number {
    return this.#start + index * VOICE_FRAME_SECONDS;
  }

  #setStart(time: number): void {
    this.#start = Math.round(time * VOICE_SAMPLE_RATE) / VOICE_SAMPLE_RATE;
  }
}

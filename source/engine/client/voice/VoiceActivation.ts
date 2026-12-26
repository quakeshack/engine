import { VOICE_FRAME_SECONDS } from './VoiceFormat.ts';

/** How voice activation is set. */
export interface VoiceActivationSettings {
  /** Whether a voice opens the microphone on its own. The keys work either way. */
  readonly byLevel: boolean;
  /** The level that opens it, on the scale of {@link VoiceActivation.measure}. */
  readonly threshold: number;
  /** Seconds it stays open after the last sound above the threshold, so that the end of a word is not cut off. */
  readonly delay: number;
}

/** The quietest sound with a level above 0, in decibels below full scale. */
const QUIETEST = -60;

/**
 * Decides whether what the microphone hears is sent: while a key is held, or while it is loud enough. Plain logic,
 * without audio.
 */
export default class VoiceActivation {
  /** The keys that hold the microphone open. Two keys can be bound to talking, and it is over when both are up. */
  readonly #keys = new Set<string>();

  /** For how many seconds a voice keeps the microphone open. */
  #remaining = 0;

  /** @returns Whether what the microphone hears right now is meant for the others. */
  get isOpen(): boolean {
    return this.#keys.size > 0 || this.#remaining > 0;
  }

  /** @returns Whether a key is held. */
  get isHeld(): boolean {
    return this.#keys.size > 0;
  }

  /**
   * How loud a piece of sound is, about as an ear takes it: equal steps for equal ratios.
   * @param samples The sound.
   * @returns 0 for silence to 100 for the loudest there is.
   */
  static measure(samples: Float32Array): number {
    let sum = 0;

    for (const sample of samples) {
      sum += sample * sample;
    }

    const decibels = 10 * Math.log10(sum / samples.length);

    return Math.max(0, Math.min(100, 100 * (1 - decibels / QUIETEST)));
  }

  /**
   * Takes notice of the next frame of the microphone. Whether that frame is sent is what {@link VoiceActivation.isOpen}
   * says afterwards.
   * @param level How loud it is.
   * @param settings The player's settings.
   */
  hear(level: number, { byLevel, threshold, delay }: VoiceActivationSettings): void {
    if (!byLevel) {
      this.#remaining = 0;
    } else if (level >= threshold) {
      // the frame itself, and the delay after it
      this.#remaining = VOICE_FRAME_SECONDS + delay;
    } else {
      this.#remaining = Math.max(0, this.#remaining - VOICE_FRAME_SECONDS);
    }
  }

  /**
   * A talk key went down.
   * @param key Which one, any name that {@link VoiceActivation.release} is given as well.
   */
  press(key: string): void {
    this.#keys.add(key);
  }

  /**
   * A talk key went up.
   * @param key Which one.
   */
  release(key: string): void {
    this.#keys.delete(key);
  }

  /** Lets go of every key, for when nobody can say any more whether they are held. */
  releaseAll(): void {
    this.#keys.clear();
  }

  /** Forgets keys and voice, for when the microphone is gone. */
  reset(): void {
    this.#keys.clear();
    this.#remaining = 0;
  }
}

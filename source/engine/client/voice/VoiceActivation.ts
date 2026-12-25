/**
 * Decides whether what the microphone hears is sent. Plain logic, without audio.
 */
export default class VoiceActivation {
  /** The keys that hold the microphone open. Two keys can be bound to talking, and it is over when both are up. */
  readonly #keys = new Set<string>();

  /** @returns Whether what the microphone hears right now is meant for the others. */
  get isOpen(): boolean {
    return this.#keys.size > 0;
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
}

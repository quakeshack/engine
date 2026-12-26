import type { ScoreSlot } from '../ClientState.ts';

/**
 * The players one does not want to hear, by slot. A mute lasts until that player leaves, over renaming and map changes.
 */
export default class VoiceMutes {
  /** The slot of each muted player and the name they had when they were last seen in it. */
  readonly #names = new Map<number, string>();

  /** The slots somebody else may have taken over unseen, while a map was loaded. */
  readonly #unsure = new Set<number>();

  /**
   * Whether a player is muted.
   * @param slot Their slot.
   * @returns True when their voice is to be dropped.
   */
  has(slot: number): boolean {
    return this.#names.has(slot);
  }

  /**
   * Mutes a player or takes that back.
   * @param player Their score slot.
   * @param muted Whether they are to be muted.
   */
  set(player: ScoreSlot, muted: boolean): void {
    if (muted && player.isActive) {
      this.#names.set(player.index, player.name);
      this.#unsure.delete(player.index);
    } else {
      this.#forget(player.index);
    }
  }

  /**
   * Forgets the players who left. Called once per frame.
   * @param scores The players, `null` while the map loads and nobody can tell who is there.
   */
  update(scores: readonly ScoreSlot[] | null): void {
    if (scores === null) {
      for (const slot of this.#names.keys()) {
        this.#unsure.add(slot);
      }

      return;
    }

    for (const [slot, name] of this.#names) {
      const player = scores[slot];

      if (player === undefined || !player.isActive) {
        this.#forget(slot);
        continue;
      }

      if (this.#unsure.has(slot)) {
        // on a new map a player has the server's name for the slot (`ServerClient.name`) until they have loaded it as well
        if (player.name === `client #${slot}`) {
          continue;
        }

        this.#unsure.delete(slot);

        // somebody else in the slot is not the one who was muted
        if (player.name !== name) {
          this.#forget(slot);
          continue;
        }
      }

      // while the game runs a new name is the same player's: one who leaves empties the slot first
      this.#names.set(slot, player.name);
    }
  }

  /** Forgets everybody. */
  clear(): void {
    this.#names.clear();
    this.#unsure.clear();
  }

  #forget(slot: number): void {
    this.#names.delete(slot);
    this.#unsure.delete(slot);
  }
}

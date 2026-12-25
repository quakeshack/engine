import type { ScoreSlot } from '../ClientState.ts';

/**
 * The players one does not want to hear, by slot. A mute lasts until that player leaves, over renaming and map changes.
 */
export default class VoiceMutes {
  /** The slot of each muted player and the name they had when they were last seen in it. */
  readonly #names = new Map<number, string>();

  /** Whether the player was in the game at the last {@link VoiceMutes.update}, so that nobody can have taken over a slot unseen. */
  #hasWatched = false;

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
    } else {
      this.#names.delete(player.index);
    }
  }

  /**
   * Forgets the players who left. Called once per frame.
   * @param scores The players, `null` while the map loads and nobody can tell who is there.
   */
  update(scores: readonly ScoreSlot[] | null): void {
    if (scores === null) {
      this.#hasWatched = false;
      return;
    }

    for (const [slot, name] of this.#names) {
      const player = scores[slot];

      // Somebody else in the slot after a map change is not the one who was muted. While the game runs a new name is the
      // same player's: one who leaves empties the slot first.
      if (player === undefined || !player.isActive || (!this.#hasWatched && player.name !== name)) {
        this.#names.delete(slot);
      } else {
        this.#names.set(slot, player.name);
      }
    }

    this.#hasWatched = true;
  }

  /** Forgets everybody. */
  clear(): void {
    this.#names.clear();
    this.#hasWatched = false;
  }
}

/** One kept bake of a probe. */
interface Variant<T> {
  readonly signature: string;
  readonly value: T;

  /** Made before the last {@link EnvProbeVariantCache.invalidate}: never found again, the first to be handed back. */
  stale: boolean;
}

/** What {@link EnvProbeVariantCache.spare} hands back. */
export interface SpareVariants<T> {
  /** A value to bake the next variant into, `null` when the caller has to make a new one. */
  reuse: T | null;

  /** Values that are over the limit and are not kept; the caller frees them. */
  discard: T[];
}

/**
 * Keeps the last few bakes of every reflection probe by the state they show (the signature of
 * `EnvProbeSchedule`), so a light that is switched or cycles through a few states shows a bake it already has instead
 * of baking again. Least recently used first out. Knows nothing of GL: the values are whatever holds a bake.
 */
export class EnvProbeVariantCache<T> {
  readonly #variants = new Map<number, Variant<T>[]>();

  /**
   * @yields Every kept value.
   */
  *values(): Generator<T, void, void> {
    for (const list of this.#variants.values()) {
      for (const variant of list) {
        yield variant.value;
      }
    }
  }

  /**
   * Looks up a bake and counts it as used.
   * @param probe Index of a probe.
   * @param signature The state wanted.
   * @returns The bake, `null` when there is none.
   */
  find(probe: number, signature: string): T | null {
    const list = this.#variants.get(probe);
    const index = list?.findIndex((variant) => !variant.stale && variant.signature === signature) ?? -1;

    if (list === undefined || index < 0) {
      return null;
    }

    const [variant] = list.splice(index, 1);

    list.push(variant);

    return variant.value;
  }

  /**
   * Whether a value is kept for a probe under a signature it can be found by again: a stale one is not worth keeping a
   * copy of. Does not count as a use.
   * @param probe Index of a probe.
   * @param value The value.
   * @returns True when it is kept and not stale.
   */
  contains(probe: number, value: T): boolean {
    return this.#variants.get(probe)?.some((variant) => !variant.stale && variant.value === value) ?? false;
  }

  /**
   * Keeps a bake as the most recently used one of its probe.
   * @param probe Index of a probe.
   * @param signature The state it shows.
   * @param value The bake.
   * @returns A different value that was kept for the same state and is now unused, the caller frees it; else `null`.
   */
  store(probe: number, signature: string, value: T): T | null {
    const list = this.#variants.get(probe) ?? [];
    const index = list.findIndex((variant) => !variant.stale && variant.signature === signature);
    let replaced: T | null = null;

    if (index >= 0) {
      const [old] = list.splice(index, 1);

      replaced = old.value === value ? null : old.value;
    }

    list.push({ signature, value, stale: false });
    this.#variants.set(probe, list);

    return replaced;
  }

  /**
   * Makes room for one more bake of a probe, to be {@link EnvProbeVariantCache.store}d after it is made. Takes the stale
   * bakes out first, whatever the limit, the shown one before the others; then the least recently used bakes until the
   * probe has fewer than `limit`. The first taken out is handed back to be baked over. The bake that is shown is the
   * last to go unless it is stale: when it is handed back, the bake replaces it in place (a bake is written to its
   * texture in one go, so it is never seen half done).
   * @param probe Index of a probe.
   * @param shown The value the probe shows right now, `null` for none.
   * @param limit Most bakes kept per probe, at least 1.
   * @returns What to bake into, and what to free.
   */
  spare(probe: number, shown: T | null, limit: number): SpareVariants<T> {
    const list = this.#variants.get(probe) ?? [];
    const result: SpareVariants<T> = { reuse: null, discard: [] };
    const staleShown = list.findIndex((variant) => variant.stale && variant.value === shown);

    if (staleShown >= 0) {
      EnvProbeVariantCache.#handBack(list, staleShown, result);
    }

    let stale = list.findIndex((variant) => variant.stale);

    while (stale >= 0) {
      EnvProbeVariantCache.#handBack(list, stale, result);
      stale = list.findIndex((variant) => variant.stale);
    }

    while (list.length >= Math.max(1, limit)) {
      let index = list.findIndex((variant) => variant.value !== shown);

      if (index < 0) {
        if (result.reuse !== null) {
          break;
        }

        index = 0;
      }

      EnvProbeVariantCache.#handBack(list, index, result);
    }

    return result;
  }

  /**
   * Takes a variant out of its probe's list: the first one taken is baked over, the others are freed.
   * @param list The probe's variants.
   * @param index The one to take.
   * @param result Where it goes.
   */
  static #handBack<T>(list: Variant<T>[], index: number, result: SpareVariants<T>): void {
    const [variant] = list.splice(index, 1);

    if (result.reuse === null) {
      result.reuse = variant.value;
    } else {
      result.discard.push(variant.value);
    }
  }

  /**
   * Makes every kept bake unfindable, because what a bake is made of changed. The values stay until
   * {@link EnvProbeVariantCache.spare} hands them back, before anything new is made.
   */
  invalidate(): void {
    for (const list of this.#variants.values()) {
      for (const variant of list) {
        variant.stale = true;
      }
    }
  }

  /**
   * Forgets everything kept; the caller frees {@link EnvProbeVariantCache.values} first.
   */
  clear(): void {
    this.#variants.clear();
  }
}

export default EnvProbeVariantCache;

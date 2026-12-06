/** Slots the client has lightstyles for. */
const LIGHTSTYLE_COUNT = 64;

/**
 * Seconds a probe waits after one of its styles changed before it is baked again, so that a mod animating a light by
 * sending new strings bakes it once the light settled, not at every step.
 */
export const ENV_PROBE_SETTLE_TIME = 0.25;

/** What is known of one probe. */
interface ProbeState {
  /** The brightness of the styles the probe sees, as one string: what the probe has to show right now. */
  signature: string;
  dirty: boolean;

  /** The time from which a dirty probe may be baked. */
  dueAt: number;
}

/**
 * Decides which reflection probe has to be baked again and when, without touching GL. A probe is dirty when a lightstyle
 * it sees changed the brightness it is baked at, or when everything is marked. What a probe shows is identified by its
 * {@link EnvProbeSchedule.signatureOf | signature}, so a caller that kept the bake of an earlier state can show it again
 * instead of baking.
 *
 * A style is baked at the mean brightness of its string (`LightStyles.BakedValue`), so a flickering light that keeps
 * its string, and a new string with the same mean, change nothing.
 */
export class EnvProbeSchedule {
  readonly #masks: readonly Uint32Array[];
  readonly #bakeValue: (style: string) => number;
  readonly #states: ProbeState[];
  readonly #strings: (string | null)[] = new Array<string | null>(LIGHTSTYLE_COUNT).fill(null);
  readonly #values = new Int16Array(LIGHTSTYLE_COUNT);
  readonly #changedSlots: number[] = [];
  readonly #changedProbes: number[] = [];

  /**
   * @param styleMasks Per probe the 64 style bits it sees, in two words.
   * @param bakeValue The brightness a style string is baked at.
   */
  constructor(styleMasks: readonly Uint32Array[], bakeValue: (style: string) => number) {
    this.#masks = styleMasks;
    this.#bakeValue = bakeValue;
    this.#states = styleMasks.map(() => ({ signature: '', dirty: true, dueAt: -Infinity }));
  }

  /**
   * @param probe Index of a probe.
   * @returns What the probe has to show: the baked brightness of every style it sees. Equal signatures mean equal bakes.
   */
  signatureOf(probe: number): string {
    return this.#states[probe].signature;
  }

  /**
   * @param probe Index of a probe.
   * @returns Whether the probe is not showing what it has to.
   */
  isDirty(probe: number): boolean {
    return this.#states[probe].dirty;
  }

  /**
   * Marks every probe dirty and due at once (a new map, a setting changed what a bake is made of).
   */
  markAll(): void {
    for (const state of this.#states) {
      state.dirty = true;
      state.dueAt = -Infinity;
    }
  }

  /**
   * Compares the lightstyles with the ones seen last and marks the probes that see a style whose baked brightness changed.
   * The first call only learns the styles: the probes are dirty from the start anyway.
   * @param styles The style strings of the 64 slots.
   * @param now The client time.
   * @returns The probes whose signature changed, valid until the next call. They are dirty and due after the settle
   * time; a caller that has the bake of the new signature shows it and calls {@link EnvProbeSchedule.clean}.
   */
  noteLightstyles(styles: readonly string[], now: number): readonly number[] {
    const first = this.#strings[0] === null;
    const slots = this.#changedSlots;

    slots.length = 0;
    this.#changedProbes.length = 0;

    for (let slot = 0; slot < LIGHTSTYLE_COUNT; slot++) {
      const style = styles[slot] ?? '';

      if (style === this.#strings[slot]) {
        continue;
      }

      this.#strings[slot] = style;

      const value = this.#bakeValue(style);

      if (value !== this.#values[slot] || first) {
        this.#values[slot] = value;
        slots.push(slot);
      }
    }

    if (slots.length === 0) {
      return this.#changedProbes;
    }

    for (let probe = 0; probe < this.#states.length; probe++) {
      if (this.#sees(probe, slots)) {
        this.#update(probe, now, first);
      }
    }

    return this.#changedProbes;
  }

  /**
   * Says that a probe shows what it has to, without a bake (the bake of the signature was kept).
   * @param probe Index of a probe.
   */
  clean(probe: number): void {
    this.#states[probe].dirty = false;
  }

  /**
   * The dirty probe to bake next.
   * @param now The client time.
   * @param priority Ranks a probe, the lowest value goes first.
   * @returns The probe, `null` when none is dirty and settled.
   */
  next(now: number, priority: (probe: number) => number): number | null {
    let best: number | null = null;
    let bestRank = Infinity;

    for (let probe = 0; probe < this.#states.length; probe++) {
      const state = this.#states[probe];

      if (!state.dirty || state.dueAt > now) {
        continue;
      }

      const rank = priority(probe);

      if (best === null || rank < bestRank) {
        best = probe;
        bestRank = rank;
      }
    }

    return best;
  }

  /**
   * Says that a probe was baked for a signature. It stays dirty when its styles changed while it was baked.
   * @param probe Index of a probe.
   * @param signature The signature the bake was started for.
   */
  finished(probe: number, signature: string): void {
    const state = this.#states[probe];

    if (state.signature === signature) {
      state.dirty = false;
    }
  }

  /**
   * @param probe Index of a probe.
   * @param slots Changed style slots.
   * @returns Whether the probe sees one of them.
   */
  #sees(probe: number, slots: readonly number[]): boolean {
    const mask = this.#masks[probe];

    return slots.some((slot) => ((mask[slot >> 5] >>> (slot & 31)) & 1) !== 0);
  }

  /**
   * Recomputes the signature of a probe after a style changed.
   * @param probe Index of a probe.
   * @param now The client time.
   * @param first Whether this is the first look at the styles.
   */
  #update(probe: number, now: number, first: boolean): void {
    const state = this.#states[probe];
    const mask = this.#masks[probe];
    const parts: number[] = [];

    for (let slot = 0; slot < LIGHTSTYLE_COUNT; slot++) {
      if (((mask[slot >> 5] >>> (slot & 31)) & 1) !== 0) {
        parts.push(this.#values[slot]);
      }
    }

    const signature = parts.join(',');

    if (signature === state.signature) {
      return;
    }

    state.signature = signature;

    if (!first) {
      state.dirty = true;
      state.dueAt = now + ENV_PROBE_SETTLE_TIME;
      this.#changedProbes.push(probe);
    }
  }
}

export default EnvProbeSchedule;

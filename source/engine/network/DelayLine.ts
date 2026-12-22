interface DelayedCallback {
  /** When the callback is due, in `Date.now()` milliseconds. */
  readonly dueAt: number;
  readonly callback: () => void;
}

/**
 * Holds callbacks back by a simulated latency (the `net_delay_*` console variables) without
 * reordering them: a callback is never due before one scheduled ahead of it, so jitter varies the
 * latency only, as it does on a stream such as a WebSocket. A single timer runs at a time, for the
 * head of the queue. Owned by one socket and direction, which calls `clear()` when it ends.
 */
export class DelayLine {
  readonly #queue: DelayedCallback[] = [];
  #timer: ReturnType<typeof setTimeout> | null = null;

  /** @returns Whether no callback is waiting. */
  get isEmpty(): boolean {
    return this.#queue.length === 0;
  }

  /**
   * Runs `callback` after `delay` milliseconds, give or take half of `jitter`, and never before a
   * callback scheduled earlier.
   * @param delay Mean latency in milliseconds.
   * @param jitter Width of the random spread around `delay`, in milliseconds.
   * @param callback What to run once due.
   */
  schedule(delay: number, jitter: number, callback: () => void): void {
    const now = Date.now();
    const earliest = this.#queue.at(-1)?.dueAt ?? now;
    const dueAt = Math.max(earliest, now + delay + (Math.random() - 0.5) * jitter);

    this.#queue.push({ dueAt, callback });

    if (this.#timer === null) {
      this.#arm(now);
    }
  }

  /** Drops every waiting callback and stops the timer. */
  clear(): void {
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }

    this.#queue.length = 0;
  }

  #arm(now: number): void {
    this.#timer = setTimeout(() => { this.#release(); }, this.#queue[0].dueAt - now);
  }

  #release(): void {
    this.#timer = null;
    const now = Date.now();

    while (this.#queue.length > 0 && this.#queue[0].dueAt <= now) {
      this.#queue.shift()!.callback();
    }

    // A callback may have scheduled another one, which armed the timer already.
    if (this.#queue.length > 0 && this.#timer === null) {
      this.#arm(now);
    }
  }
}

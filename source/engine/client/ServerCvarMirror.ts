import type { CvarDescription } from '../common/ServerWorkerProtocol.ts';

import { eventBus } from '../common/EventBus.ts';
import Cvar from '../common/Cvar.ts';

/**
 * The console's end of keeping variables in step with a server that has a realm of its own.
 *
 * Whoever registers a variable owns it: one only the server has is mirrored here as an ordinary
 * `Cvar`, so completion, `cvarlist`, `set`, `toggle` and the configuration file see it, and the
 * server decides its value. One both sides register is shared, and the value of this side counts
 * when the two meet. Changes travel in both directions, a change that came from the other side is
 * never sent back.
 *
 * A latched variable (`LATCH`) latches here by this side's own state; the value it keeps for the next
 * map is sent as an ordinary change, the server latches it under its own rules and answers with both
 * values, which this side's copy takes as they are.
 */
export default class ServerCvarMirror {
  readonly #send: (name: string, value: string) => void;
  readonly #mirrored = new Set<string>();
  readonly #shared = new Set<string>();
  /** The variables that `markInactive` made read-only, which were not before. */
  readonly #lockedByMirror = new Set<string>();
  #unsubscribe: (() => void) | null = null;
  #applying = false;

  constructor(send: (name: string, value: string) => void) {
    this.#send = send;
  }

  /**
   * Starts mirroring. Call after every variable of this side was registered, because shared ones keep this side's value.
   * @param cvars The variables the server has.
   */
  attach(cvars: readonly CvarDescription[]): void {
    if (this.#unsubscribe === null) {
      const unsubscribeChanged = eventBus.subscribe('cvar.changed', (name: string) => { this.#onLocalChange(name); });
      const unsubscribeLatched = eventBus.subscribe('cvar.latched', (name: string) => { this.#onLocalChange(name); });

      this.#unsubscribe = () => {
        unsubscribeChanged();
        unsubscribeLatched();
      };
    }

    for (const description of cvars) {
      this.register(description);
    }
  }

  /**
   * Takes over a variable the server registered.
   * @param description What the server registered.
   */
  register(description: CvarDescription): void {
    const { name } = description;

    if (this.#mirrored.has(name) || this.#shared.has(name)) {
      return;
    }

    const own = Cvar.FindVar(name);

    if (own === null) {
      this.#mirrored.add(name);
      this.#applying = true;

      try {
        const cvar = new Cvar(name, description.value, description.flags, description.description, {
          min: description.min ?? undefined,
          max: description.max ?? undefined,
          integer: description.integer,
        });

        if (description.pending !== null) {
          cvar.mirror(description.value, description.pending);
        }
      } finally {
        this.#applying = false;
      }

      return;
    }

    // Both sides know it, this side's value counts.
    this.#shared.add(name);

    if (own.string !== description.value) {
      this.#send(name, own.string);
    }
  }

  /**
   * Applies the values the server reports, as they are: the server owns them and already applied its range and latch.
   * @param name Name of the variable.
   * @param value Its value on the server.
   * @param pending The value waiting for the server's next map, `null` for none.
   */
  remoteChanged(name: string, value: string, pending: string | null): void {
    const cvar = Cvar.FindVar(name);

    if (cvar === null || !(this.#mirrored.has(name) || this.#shared.has(name))) {
      return;
    }

    this.#applying = true;

    try {
      cvar.mirror(value, pending);
    } finally {
      this.#applying = false;
    }
  }

  /**
   * The server is gone: its variables stay, with the values they had, but cannot be changed any more.
   */
  markInactive(): void {
    for (const name of this.#mirrored) {
      const cvar = Cvar.FindVar(name);

      if (cvar !== null && (cvar.flags & Cvar.FLAG.READONLY) === 0) {
        cvar.flags |= Cvar.FLAG.READONLY;
        this.#lockedByMirror.add(name);
      }
    }
  }

  /**
   * Lets go of the variables this mirror took over, for a server that is replaced by a new one: they stay, with the
   * values they had, and can be changed again. The mirror that takes over finds them registered and treats them as
   * variables both sides know, so the values they have now are what the new server is given.
   */
  release(): void {
    for (const name of this.#lockedByMirror) {
      const cvar = Cvar.FindVar(name);

      if (cvar !== null) {
        cvar.flags &= ~Cvar.FLAG.READONLY;
      }
    }

    this.#lockedByMirror.clear();
    this.#mirrored.clear();
    this.#shared.clear();
    this.stop();
  }

  /**
   * Stops sending changes.
   */
  stop(): void {
    this.#unsubscribe?.();
    this.#unsubscribe = null;
  }

  #onLocalChange(name: string): void {
    if (this.#applying || !(this.#mirrored.has(name) || this.#shared.has(name))) {
      return;
    }

    const cvar = Cvar.FindVar(name);

    if (cvar !== null) {
      // A latched change is forwarded as the value it waits with; one that was dropped as the value in effect.
      this.#send(name, cvar.pending ?? cvar.string);
    }
  }
}

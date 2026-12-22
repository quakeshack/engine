import { eventBus } from './EventBus.ts';
import Con from './Console.ts';
import Cmd from './Cmd.ts';
import Q from '../../shared/Q.ts';
import { cvarFlags } from '../../shared/Defs.ts';

type CvarValue = number | string | boolean;
type CvarFilter = (variable: Cvar) => boolean;

/** What a variable may declare beyond its name, value, flags and description. */
export interface CvarOptions {
  /** Smallest value the variable keeps: `set()` raises a smaller one to it. */
  readonly min?: number;
  /** Largest value the variable keeps: `set()` lowers a larger one to it. */
  readonly max?: number;
  /** Whether the variable keeps whole numbers only: `set()` drops the fraction, toward zero. */
  readonly integer?: boolean;
  /**
   * Called by `set()` once the value changed, before `cvar.changed` and `cvar.changed.<name>` are published. Meant for
   * the code that owns the variable; everyone else listens on the event bus.
   */
  readonly onChange?: (cvar: Cvar) => void;
}

/** What a realm tells the variables about the server it talks to and the map it runs: the cheat rule and the latch need it. */
export interface CvarRealmState {
  /** Whether a server is running that this realm is part of or connected to. */
  isServerActive(): boolean;
  /** The value of `sv_cheats` as the server this realm is connected to reports it, `undefined` when this realm knows no other than its own. */
  reportedCheats(): string | undefined;
  /** Whether this realm runs a map now: a server that is active, a client that has a world (a demo counts). A variable with `LATCH` then keeps a new value for the next map. */
  isMapRunning(): boolean;
}

/**
 * Console Variable.
 *
 * A variable that declares `min`, `max` or `integer` (see {@link CvarOptions}) is numeric: every `set()` keeps it a
 * number within its range, whoever calls it (console, configuration, code, the worker sync, a savegame).
 *
 * A variable with {@link Cvar.FLAG}`.LATCH` is read when a map starts: while its realm runs a map, `set()` keeps the
 * new value as {@link Cvar.pending} and the value in effect stays until {@link Cvar.ApplyLatched} at the next map.
 */
export default class Cvar {
  static _vars: Record<string, Cvar> = {};

  /**
   * Tells the cheat rule about the server this realm talks to and the latch whether a map runs. Installed by the
   * composition root of the realm: a client reads its server controller and its world, a server reads itself. Without
   * it nothing is treated as a cheat and nothing latches.
   */
  static realmState: CvarRealmState | null = null;

  static FLAG = cvarFlags;

  #currentValue: string;
  #numberValue: number;
  #originalValue: string;
  #pending: string | null = null;
  #name: string;
  readonly #min: number | null;
  readonly #max: number | null;
  readonly #integer: boolean;
  readonly #onChange: ((cvar: Cvar) => void) | null;

  flags: number;
  readonly description: string | null;

  get name(): string {
    return this.#name;
  }

  get string(): string {
    return this.#currentValue;
  }

  get value(): number {
    return this.#numberValue;
  }

  /** @returns The value waiting for the next map (see {@link Cvar.FLAG}`.LATCH`), `null` when none waits. */
  get pending(): string | null {
    return this.#pending;
  }

  /** @returns The smallest value the variable keeps, `null` when it has no lower limit. */
  get min(): number | null {
    return this.#min;
  }

  /** @returns The largest value the variable keeps, `null` when it has no upper limit. */
  get max(): number | null {
    return this.#max;
  }

  /** @returns Whether the variable keeps whole numbers only. */
  get integer(): boolean {
    return this.#integer;
  }

  /** @returns Whether the variable is numeric: it declares a range or whole numbers, and `set()` refuses anything else. */
  get numeric(): boolean {
    return this.#min !== null || this.#max !== null || this.#integer;
  }

  /**
   * @param name Name, unique in the realm.
   * @param value The registration value, what `reset` restores. A numeric variable's must lie in its own range.
   * @param flags Any of {@link Cvar.FLAG}.
   * @param description Shown by the console.
   * @param options Range and the owner's change callback.
   */
  constructor(name: string, value: string, flags: number = Cvar.FLAG.NONE, description: string | null = null, options: CvarOptions = {}) {
    // making sure these fields are out of reach
    this.#name = name;
    this.#currentValue = value;
    this.#originalValue = value;
    this.flags = flags;
    this.description = description;
    this.#numberValue = value === '' ? 0 : Q.atof(value);
    this.#min = options.min ?? null;
    this.#max = options.max ?? null;
    this.#integer = options.integer ?? false;
    this.#onChange = options.onChange ?? null;

    console.assert(name.length > 0, 'Cvar name must be at least 1 character long', name);
    console.assert(!Cvar._vars[name], 'Cvar name must not be used already', name);
    console.assert(this.#min === null || this.#max === null || this.#min <= this.#max, 'Cvar range must not be empty', name);
    console.assert(!this.numeric || this.#constrain(value) === String(Q.atof(value)), 'Cvar registration value must be a number in its range', name, value);

    Cvar._vars[name] = this;

    eventBus.publish('cvar.registered', name);
  }

  get archive(): boolean {
    return (this.flags & Cvar.FLAG.ARCHIVE) !== 0;
  }

  get server(): boolean {
    return (this.flags & Cvar.FLAG.SERVER) !== 0;
  }

  free(): void {
    delete Cvar._vars[this.name];
  }

  static FindVar(name: string): Cvar | null {
    return Cvar._vars[name] ?? null;
  }

  static GetVariableNames(): string[] {
    return Object.keys(Cvar._vars);
  }

  static CompleteVariable(partial: string): string | null {
    if (!partial.length) {
      return null;
    }

    return Cvar.GetVariableNames().find((name) => name.startsWith(partial)) ?? null;
  }

  /**
   * Changes the value. A numeric variable keeps whole numbers if it declares so and stays within its range, and
   * refuses a value that is not a finite number (the value stays). Quiet: the console warns about what it typed itself.
   * When the value changed, the owner's `onChange` is called, then `cvar.changed` and `cvar.changed.<name>` are
   * published.
   *
   * A variable with `LATCH` whose realm runs a map keeps the value as {@link Cvar.pending} instead (none when it equals
   * the value in effect) and publishes `cvar.latched` when that changed; {@link Cvar.ApplyLatched} applies it. Without a
   * map, a value set directly replaces whatever waited.
   * @returns This variable.
   */
  set(value: CvarValue): this {
    const nextValue = this.#constrain(Cvar.#stringOf(value));

    if (nextValue === null) {
      return this;
    }

    if (this.#latches()) {
      this.#latch(nextValue);
    } else {
      this.#apply(nextValue);
    }

    return this;
  }

  /**
   * Puts the value and the pending value the owner of this variable decided on in another realm, as they are: no
   * range, no latch. Meant for a mirror of a variable another realm owns (`ServerCvarMirror`). Announces a change of
   * the value as `set()` does, a change of the pending value alone with `cvar.latched`.
   * @param value The value in effect.
   * @param pending The value waiting for the next map, `null` for none.
   */
  mirror(value: string, pending: string | null): void {
    const pendingChanged = pending !== this.#pending;

    this.#pending = pending;

    if (value !== this.#currentValue) {
      this.#store(value);
    } else if (pendingChanged) {
      eventBus.publish('cvar.latched', this.name);
    }
  }

  /** @returns Whether `set()` keeps a new value for the next map now. */
  #latches(): boolean {
    return (this.flags & Cvar.FLAG.LATCH) !== 0 && (Cvar.realmState?.isMapRunning() ?? false);
  }

  /**
   * Keeps a value for the next map.
   * @param value The constrained value.
   */
  #latch(value: string): void {
    const pending = value === this.#currentValue ? null : value;

    if (pending === this.#pending) {
      return;
    }

    this.#pending = pending;
    eventBus.publish('cvar.latched', this.name);
  }

  /**
   * Puts a value in effect, which replaces any that waited for the next map.
   * @param value The constrained value.
   */
  #apply(value: string): void {
    const hadPending = this.#pending !== null;

    this.#pending = null;

    if (value !== this.#currentValue) {
      this.#store(value);
    } else if (hadPending) {
      eventBus.publish('cvar.latched', this.name);
    }
  }

  /**
   * Stores a new value in effect and announces it: the owner's `onChange`, then the bus.
   * @param value A value that differs from the one in effect.
   */
  #store(value: string): void {
    this.#currentValue = value;
    this.#numberValue = value === '' ? 0 : Q.atof(value);

    this.#onChange?.(this);
    eventBus.publish('cvar.changed', this.name);
    eventBus.publish(`cvar.changed.${this.name}`, this);
  }

  /**
   * Applies every value waiting for the next map, as ordinary changes (owners' `onChange` and `cvar.changed` fire).
   * Each realm calls it when its next map starts: the server first thing in `SpawnServer`, the client on the server
   * data, before the renderer sets up the map. When both share one table, the first call applies everything.
   */
  static ApplyLatched(): void {
    for (const variable of Object.values(Cvar._vars)) {
      if (variable.#pending !== null) {
        variable.#apply(variable.#pending);
      }
    }
  }

  /**
   * Describes the range in words, for the console.
   * @returns For example `10 to 170, whole numbers`, `at least 0`, `whole numbers`; `null` for a variable that is not numeric.
   */
  describeRange(): string | null {
    const parts: string[] = [];

    if (this.#min !== null && this.#max !== null) {
      parts.push(`${this.#min} to ${this.#max}`);
    } else if (this.#min !== null) {
      parts.push(`at least ${this.#min}`);
    } else if (this.#max !== null) {
      parts.push(`at most ${this.#max}`);
    }

    if (this.#integer) {
      parts.push('whole numbers');
    }

    return parts.length > 0 ? parts.join(', ') : null;
  }

  /**
   * Applies the declared range to a value.
   * @returns The value the variable keeps, `null` when a numeric variable is given something that is not a finite number.
   */
  #constrain(value: string): string | null {
    if (!this.numeric) {
      return value;
    }

    let number = Q.atof(value);

    if (!Number.isFinite(number)) {
      return null;
    }

    if (this.#integer) {
      number = Math.trunc(number);
    }

    if (this.#min !== null && number < this.#min) {
      number = this.#min;
    }

    if (this.#max !== null && number > this.#max) {
      number = this.#max;
    }

    return String(number);
  }

  static #stringOf(value: CvarValue): string {
    switch (typeof value) {
      case 'boolean':
        return value ? '1' : '0';
      case 'string':
        return value.trim();
      case 'number':
        return value.toString();
      default:
        console.assert(false, 'invalid type of value', value);
        return '';
    }
  }

  /** @returns The value this variable was registered with, what `reset` restores. */
  get defaultString(): string {
    return this.#originalValue;
  }

  reset(): this {
    this.set(this.#originalValue);
    return this;
  }

  toString(): string {
    return this.#currentValue;
  }

  static Set(name: string, value: CvarValue): Cvar | null {
    const variable = Cvar._vars[name];

    console.assert(variable !== undefined, 'variable must be registered', name);

    if (!variable) {
      return null;
    }

    variable.set(value);
    return variable;
  }

  static Command_f(name: string, value?: string): boolean {
    const variable = Cvar.FindVar(name);

    if (variable === null) {
      return false;
    }

    if (value === undefined) {
      const pending = variable.pending !== null ? `, "${variable.pending}" on the next map` : '';

      Con.Print(`"${variable.name}" is "${variable.string}"${pending}\n`);
      Con.DPrint(`... "${variable.string}" is ${variable.value} as a numeric value\n`);

      if (variable.description) {
        Con.Print(`> ${variable.description}\n`);
      }

      const range = variable.describeRange();

      if (range !== null) {
        Con.Print(`- Takes ${range}.\n`);
      }

      if (variable.flags & Cvar.FLAG.READONLY) {
        Con.Print('- Cannot be changed.\n');
      }

      if (variable.flags & Cvar.FLAG.ARCHIVE) {
        Con.Print('- Will be saved to the configuration file.\n');
      }

      if (variable.flags & Cvar.FLAG.SERVER) {
        Con.Print('- Is a server variable.\n');
      }

      if (variable.flags & Cvar.FLAG.GAME) {
        Con.Print('- Is a game variable.\n');
      }

      if (variable.flags & Cvar.FLAG.LATCH) {
        Con.Print('- New values wait for the next map.\n');
      }

      if (variable.flags & Cvar.FLAG.CHEAT) {
        Con.Print('- Cheat.\n');
      }

      if ((variable.flags & Cvar.FLAG.SECRET) && (variable.flags & Cvar.FLAG.SERVER)) {
        Con.Print('- Changed value will not be broadcasted, sensitive information.\n');
      }

      return true;
    }

    switch (Cvar.GetChangeBlock(variable)) {
      case 'readonly':
        Con.PrintWarning(`"${variable.name}" is read-only\n`);
        return true;

      case 'cheat':
        Con.Print('Cheats are not enabled on this server.\n');
        return true;

      default:
        break;
    }

    variable.set(value);
    Cvar.#warnIfConstrained(variable, value);
    return true;
  }

  /**
   * Tells the console when a numeric variable did not take what was typed as it was. A latched value is compared by
   * what waits for the next map, which is what was set.
   * @param variable The variable after `set()`.
   * @param typed What was typed.
   */
  static #warnIfConstrained(variable: Cvar, typed: string): void {
    if (!variable.numeric) {
      return;
    }

    const number = Q.atof(typed);
    const kept = variable.pending ?? variable.string;

    if (!Number.isFinite(number)) {
      Con.PrintWarning(`"${variable.name}" takes a number, stays "${kept}"\n`);
      return;
    }

    if (number !== Q.atof(kept)) {
      Con.PrintWarning(`"${variable.name}" set to "${kept}", it takes ${variable.describeRange()}\n`);
    }
  }

  /** @returns What the console adds to a value it reports when the value waits for the next map. */
  static #nextMapNote(variable: Cvar): string {
    return variable.pending !== null ? ' on the next map' : '';
  }

  /**
   * Tells why a variable may not be changed right now.
   * @returns `readonly` for a read-only variable, `cheat` for a cheat variable while a server without cheats runs, `null` when it may be changed.
   */
  static GetChangeBlock(variable: Cvar): 'readonly' | 'cheat' | null {
    if (variable.flags & Cvar.FLAG.READONLY) {
      return 'readonly';
    }

    if (!(variable.flags & Cvar.FLAG.CHEAT)) {
      return null;
    }

    return Cvar.CheatsAllowed() ? null : 'cheat';
  }

  /**
   * The cheat rule of this realm, for cheat variables and for cheat commands that act on this realm alone (a command
   * that acts on the server is forwarded and checked there).
   * @returns False while a server without `sv_cheats 1` runs that this realm is part of or connected to, true otherwise.
   */
  static CheatsAllowed(): boolean {
    const realmState = Cvar.realmState;

    if (realmState === null || !realmState.isServerActive()) {
      return true;
    }

    // A client knows the cheats of the server it is connected to, a server knows its own.
    const cheats = realmState.reportedCheats() ?? Cvar.FindVar('sv_cheats')?.string;

    return cheats === '1';
  }

  /**
   * Writes the archived variables as console lines for the configuration file. A value waiting for the next map is
   * written instead of the one in effect, so a restart before that map keeps it.
   * @returns One `seta` line per archived variable.
   */
  static WriteVariables(): string {
    return Object.values(Cvar._vars)
        .filter((variable) => (variable.flags & Cvar.FLAG.ARCHIVE) !== 0)
        .map((variable) => `seta "${variable.name}" "${variable.pending ?? variable.string}"\n`)
        .join('');
  }

  /**
   * Walks the registered variables that `compareFn` accepts. The walk is lazy: collect it with `Array.from` before
   * registering or removing a variable in the loop.
   * @yields Each accepted variable.
   */
  static *IterateMatching(compareFn: CvarFilter): Generator<Cvar, void, undefined> {
    for (const variable of Object.values(Cvar._vars)) {
      if (compareFn(variable)) {
        yield variable;
      }
    }
  }

  static Set_f(this: void, name?: string, value?: string): void {
    if (name === undefined) {
      Con.Print('Usage: set <name> <value>\n');
      return;
    }

    if (!Cvar.Command_f(name, value)) {
      Con.PrintWarning(`Unknown variable "${name}"\n`);
    }
  }

  static Seta_f(this: void, name?: string, value?: string): void {
    if (name === undefined) {
      Con.Print('Usage: seta <name> <value>\n');
      return;
    }

    const variable = Cvar.FindVar(name);

    if (variable === null) {
      Con.PrintWarning(`Unknown variable "${name}"\n`);
      return;
    }

    if ((variable.flags & (Cvar.FLAG.ARCHIVE | Cvar.FLAG.READONLY)) === 0) {
      variable.flags |= Cvar.FLAG.ARCHIVE;
      Con.DPrint(`"${name}" flagged as archive variable\n`);
    }

    if (!Cvar.Command_f(name, value)) {
      Con.PrintWarning(`Unknown variable "${name}"\n`);
    }
  }

  static Toggle_f(this: void, name?: string): void {
    if (name === undefined) {
      Con.Print('Usage: toggle <name>\n');
      return;
    }

    const variable = Cvar.FindVar(name);

    if (variable === null) {
      Con.PrintWarning(`Unknown variable "${name}"\n`);
      return;
    }

    if (variable.flags & Cvar.FLAG.READONLY) {
      Con.PrintWarning(`"${name}" is read-only\n`);
      return;
    }

    // A latched variable toggles what it will be, not what it is.
    const current = variable.pending !== null ? Q.atof(variable.pending) : variable.value;

    variable.set(current === 0 ? 1 : 0);
    Con.Print(`"${name}" toggled to "${variable.pending ?? variable.string}"${Cvar.#nextMapNote(variable)}\n`);
  }

  /**
   * Turns a glob into a matcher for variable names. `*` matches any run of characters, `?` exactly one; matching is
   * case-insensitive and covers the whole name.
   * @returns The matcher.
   */
  static GlobToRegExp(pattern: string): RegExp {
    const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
    return new RegExp(`^${escaped}$`, 'i');
  }

  /**
   * Finds the variables whose names match any of the given globs (see {@link Cvar.GlobToRegExp}).
   * @returns The matching variables, sorted by name, each once.
   */
  static MatchingVariables(...patterns: string[]): Cvar[] {
    const matchers = patterns.map((pattern) => Cvar.GlobToRegExp(pattern));

    return Cvar.GetVariableNames()
      .filter((name) => matchers.some((matcher) => matcher.test(name)))
      .sort()
      .map((name) => Cvar._vars[name]);
  }

  /**
   * Resets every variable matching one of the given names or globs (`reset r_*`) to the value it was registered with.
   * Read-only variables and cheat variables that are currently blocked are skipped.
   */
  static Reset_f(this: void, ...patterns: string[]): void {
    if (patterns.length === 0) {
      Con.Print('Usage: reset <name or glob> [...]\n');
      return;
    }

    for (const pattern of patterns) {
      const matches = Cvar.MatchingVariables(pattern);

      if (matches.length === 0) {
        Con.PrintWarning(`No variable matches "${pattern}"\n`);
        continue;
      }

      for (const variable of matches) {
        if (Cvar.GetChangeBlock(variable) !== null) {
          Con.PrintWarning(`"${variable.name}" cannot be changed, skipped\n`);
          continue;
        }

        if ((variable.pending ?? variable.string) === variable.defaultString) {
          continue;
        }

        variable.reset();
        Con.Print(`"${variable.name}" reset to "${variable.pending ?? variable.string}"${Cvar.#nextMapNote(variable)}\n`);
      }
    }
  }

  /**
   * Lists variables with their flags, values and descriptions: all of them, or those matching any of the given
   * prefixes or globs (`cvarlist r_`, `cvarlist *bloom* sv_`). A pattern without `*` or `?` is a prefix. A value
   * waiting for the next map follows the one in effect (`128 -> 64`).
   */
  static Cvarlist_f(this: void, ...patterns: string[]): void {
    const globs = patterns.length === 0 ? ['*'] : patterns.map((pattern) => /[*?]/.test(pattern) ? pattern : `${pattern}*`);
    const variables = Cvar.MatchingVariables(...globs);

    if (variables.length === 0) {
      Con.PrintWarning(`No variable matches "${patterns.join('", "')}"\n`);
      return;
    }

    for (const variable of variables) {
      const flags = new Array(6).fill(' ');

      if (variable.flags & Cvar.FLAG.ARCHIVE) {
        flags[0] = 'A';
      }

      if (variable.flags & Cvar.FLAG.GAME) {
        flags[1] = 'G';
      }

      if (variable.flags & Cvar.FLAG.SERVER) {
        flags[2] = 'S';
      }

      if (variable.flags & Cvar.FLAG.READONLY) {
        flags[3] = 'R';
      }

      if (variable.flags & Cvar.FLAG.CHEAT) {
        flags[4] = 'C';
      }

      if (variable.flags & Cvar.FLAG.LATCH) {
        flags[5] = 'L';
      }

      const value = variable.pending !== null ? `${variable.string} -> ${variable.pending}` : variable.string;

      Con.Print(`${variable.name.padEnd(24)} | ${flags.join('')} | ${value.padEnd(16)} | ${variable.description ?? ''}\n`);
    }
  }

  static Init(): void {
    Cmd.AddCommand('set', Cvar.Set_f);
    Cmd.AddCommand('seta', Cvar.Seta_f);
    Cmd.AddCommand('toggle', Cvar.Toggle_f);
    Cmd.AddCommand('reset', Cvar.Reset_f);
    Cmd.AddCommand('cvarlist', Cvar.Cvarlist_f);
  }

  static Shutdown(): void {
    Cvar._vars = {};
  }
}

import Cvar from '../common/Cvar.ts';
import type Server from './Server.ts';

/** The parts of a server frame that `sv_speeds` times, in the order a frame runs them. */
export enum ServerFrameSection {
  /** Reading the clients' messages, which queues their usercmds (`Server.RunClients`). */
  messages = 0,
  /** The players' thinks and movement, every queued usercmd through pmove (`ServerClientPhysics.physicsClient`). */
  players = 1,
  /** The game's frame and every other entity's physics and thinks (the rest of `ServerPhysics.physics`). */
  physics = 2,
  /** Building and sending the clients' datagrams and reliable messages (`ServerMessages.sendClientMessages`). */
  sends = 3,
  /** The rest: new connections, the cheats and commands waiting for the frame. */
  other = 4,
}

/** What one server frame cost, as {@link ServerSpeeds} measured it. */
export interface ServerFrameCost {
  /** Milliseconds per section, indexed by {@link ServerFrameSection}. */
  readonly sections: Float64Array;
  /** Milliseconds of the whole frame. */
  total: number;
  /** Datagrams sent to clients. */
  datagrams: number;
  /** Bytes of those datagrams, summed over the clients. */
  datagramBytes: number;
}

/**
 * The server's frame timers (`sv_speeds`): with the variable on, a server frame is timed by section, and once a second
 * the averages are printed with the edict count, the bytes per client datagram, the entity updates left waiting and the
 * navigation requests. With it off, the calls return at once. `host_speeds` keeps its meaning (a `console.profile` of the
 * frame); this is the numbers.
 */
export default class ServerSpeeds {
  static readonly #SECTION_NAMES = ['messages', 'players', 'physics', 'sends', 'other'] as const;

  /** The cost of the last frame timed; a benchmark reads it after every frame. */
  readonly lastFrame: ServerFrameCost = { sections: new Float64Array(ServerSpeeds.#SECTION_NAMES.length), total: 0, datagrams: 0, datagramBytes: 0 };

  readonly #sv: Server;
  readonly #sums = new Float64Array(ServerSpeeds.#SECTION_NAMES.length);
  #cvar: Cvar | null = null;
  #timing = false;
  #frameStart = 0;
  #sectionStart = 0;
  #frames = 0;
  #totalSum = 0;
  #datagrams = 0;
  #datagramBytes = 0;
  #lastPrint: number | null = null;
  #pathRequests = 0;
  #pathAnswers = 0;

  constructor(sv: Server) {
    this.#sv = sv;
  }

  /**
   * Registers `sv_speeds`. The cvar table must exist already.
   */
  register(): void {
    this.#cvar = new Cvar('sv_speeds', '0', Cvar.FLAG.NONE, 'Print the cost of the server frame by section once a second.');
  }

  /**
   * Starts a frame: reads the variable once for the whole frame.
   */
  beginFrame(): void {
    this.#timing = this.#cvar !== null && this.#cvar.value !== 0;

    if (!this.#timing) {
      return;
    }

    this.lastFrame.sections.fill(0);
    this.lastFrame.datagrams = 0;
    this.lastFrame.datagramBytes = 0;
    this.#frameStart = performance.now();
    this.#sectionStart = this.#frameStart;
  }

  /**
   * Ends a section: the time since the previous section ended (or the frame began) is the section's.
   * @param section The section that just ran.
   */
  endSection(section: ServerFrameSection): void {
    if (!this.#timing) {
      return;
    }

    const now = performance.now();
    this.lastFrame.sections[section] += now - this.#sectionStart;
    this.#sectionStart = now;
  }

  /**
   * Counts a datagram sent to a client.
   * @param bytes Its size.
   */
  countDatagram(bytes: number): void {
    if (!this.#timing) {
      return;
    }

    this.lastFrame.datagrams++;
    this.lastFrame.datagramBytes += bytes;
  }

  /**
   * Ends a frame and prints the averages once a second has passed since the last print.
   * @param realtime Wall-clock seconds, the frame's.
   */
  endFrame(realtime: number): void {
    if (!this.#timing) {
      this.#lastPrint = null;
      return;
    }

    this.lastFrame.total = performance.now() - this.#frameStart;

    for (let section = 0; section < this.#sums.length; section++) {
      this.#sums[section] += this.lastFrame.sections[section];
    }

    this.#totalSum += this.lastFrame.total;
    this.#datagrams += this.lastFrame.datagrams;
    this.#datagramBytes += this.lastFrame.datagramBytes;
    this.#frames++;

    if (this.#lastPrint === null) {
      this.#startPeriod(realtime);
      return;
    }

    if (realtime - this.#lastPrint < 1.0) {
      return;
    }

    this.#sv.con.Print(this.#describePeriod(realtime - this.#lastPrint));
    this.#startPeriod(realtime);
  }

  /**
   * Clears the sums for the next period.
   */
  #startPeriod(realtime: number): void {
    const navigation = this.#sv.server.navigation;

    this.#sums.fill(0);
    this.#totalSum = 0;
    this.#datagrams = 0;
    this.#datagramBytes = 0;
    this.#frames = 0;
    this.#lastPrint = realtime;
    this.#pathRequests = navigation?.pathRequestCount ?? 0;
    this.#pathAnswers = navigation?.pathAnswerCount ?? 0;
  }

  /**
   * Describes the period that ends now.
   * @param seconds How long it was.
   * @returns The lines to print.
   */
  #describePeriod(seconds: number): string {
    const frames = this.#frames;
    const sections = ServerSpeeds.#SECTION_NAMES.map((name, section) => `${name} ${(this.#sums[section] / frames).toFixed(2)}`).join(', ');
    const { inUse, allocated } = this.#countEdicts();
    const perDatagram = this.#datagrams > 0 ? Math.round(this.#datagramBytes / this.#datagrams) : 0;
    const navigation = this.#sv.server.navigation;
    const lines = [
      `sv_speeds: ${frames} frames, ${(this.#totalSum / frames).toFixed(2)} ms per frame (${sections})`,
      `  edicts ${inUse} in use of ${allocated}, ${perDatagram} bytes per client datagram, ${this.#countWaitingUpdates()} entity updates waiting`,
    ];

    if (navigation !== null) {
      const requested = (navigation.pathRequestCount - this.#pathRequests) / seconds;
      const answered = (navigation.pathAnswerCount - this.#pathAnswers) / seconds;
      lines.push(`  paths ${requested.toFixed(1)} asked and ${answered.toFixed(1)} answered per second, ${navigation.openPathRequestCount} open`);
    }

    return `${lines.join('\n')}\n`;
  }

  /**
   * Counts the edicts that hold an entity.
   * @returns Those in use, and the edicts allocated so far (`num_edicts`).
   */
  #countEdicts(): { inUse: number, allocated: number } {
    const { edicts, num_edicts: allocated } = this.#sv.server;
    let inUse = 0;

    for (let index = 0; index < allocated; index++) {
      if (!edicts[index].isFree()) {
        inUse++;
      }
    }

    return { inUse, allocated };
  }

  /**
   * Sums the entity updates the last datagrams of the spawned clients had no room for.
   * @returns The count.
   */
  #countWaitingUpdates(): number {
    let waiting = 0;

    for (const client of this.#sv.svs.iterateSpawnedClients()) {
      waiting += client.entityUpdatesPending;
    }

    return waiting;
  }
}

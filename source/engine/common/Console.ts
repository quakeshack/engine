import Vector from '../../shared/Vector.ts';
import { eventBus } from './EventBus.ts';
import Cvar from './Cvar.ts';
import W from './W.ts';
import type { ConsoleCapture, ConsoleOutput } from './Services.ts';
import type { ConsoleSeverity } from '../../shared/EngineEvents.ts';
import { CharacterCode } from '../../shared/CharacterCodes.ts';

/**
 * Codes a message can start with to change how its line is shown: Quake's two colors and QuakeShack's line that
 * stays out of the notify lines. The code itself is not printed.
 */
const enum LegacyColorCode {
  /** Quake's chat color (palette index 47). */
  CHAT = 1,
  /** Quake's highlight color (palette index 95), as on the level name. */
  HIGHLIGHT = 2,
  /** The line is not shown among the notify lines at the top of the screen (QuakeShack only). */
  NO_NOTIFY = 3,
}

/** How severities rank: a line takes the most serious of the calls that wrote it. */
const SEVERITY_RANK: Readonly<Record<ConsoleSeverity, number>> = { info: 0, warning: 1, error: 2 };

/** A single line entry in the console text buffer. */
export interface ConsoleLine {
  text: string;
  time: number;
  color: Vector;
  doNotNotify: boolean;
  /** The most serious of the calls that wrote to this line. */
  severity: ConsoleSeverity;
}

/** What the console needs from the realm it runs in. */
export interface ConsoleDependencies {
  /** The clock lines are stamped with, in seconds. */
  readonly clock: () => number;
  /** Whether `developer` is on, which is when `DPrint` prints. */
  readonly developer: () => boolean;
}

/**
 * Console output: the text buffer everything prints to, and capturing of what a command prints so it
 * can be sent back to a remote player. One instance per realm, the default export of this module, which
 * the composition root of the realm hands its dependencies through `Init()`.
 *
 * Showing the buffer (the drop-down console, notifications) is the client's business, see
 * `client/ConsoleOverlay.ts`.
 */
export class Console {
  backscroll = 0;
  current = 0;
  text: ConsoleLine[] = [];
  captureBuffer: string[] | null = null;

  /** Console notification display time. Exists in every realm, so a configuration file that sets it is understood everywhere. */
  notifytime: Cvar | null = null;

  /** Where output goes instead of the text buffer, in a realm that has no screen of its own (a server worker). */
  #delegate: (ConsoleOutput & ConsoleCapture) | null = null;
  #clock: ConsoleDependencies['clock'] = () => 0;
  #developer: ConsoleDependencies['developer'] = () => false;

  /**
   * Hands all output over to another console, which is what a realm does whose output is shown elsewhere:
   * everything printed in a server worker is sent to the console of the page.
   * @param delegate The console to print to and capture from, `null` to print to the text buffer again.
   */
  useDelegate(delegate: (ConsoleOutput & ConsoleCapture) | null): void {
    this.#delegate = delegate;
  }

  Init(dependencies: ConsoleDependencies): void {
    this.#clock = dependencies.clock;
    this.#developer = dependencies.developer;

    this.notifytime = new Cvar('con_notifytime', '3', Cvar.FLAG.ARCHIVE, 'How long to display console messages.');

    this.DPrint('Console initialized.\n');
  }

  /**
   * Empties the text buffer.
   */
  Clear(): void {
    this.backscroll = 0;
    this.current = 0;
    this.text = [];
  }

  /**
   * Makes the last notification lines count as old, so they are not shown any more.
   */
  ClearNotify(): void {
    for (let i = Math.max(0, this.text.length - 4); i < this.text.length; i++) {
      this.text[i].time = 0.0;
    }
  }

  StartCapturing(): void {
    if (this.#delegate !== null) {
      this.#delegate.StartCapturing();
      return;
    }

    this.captureBuffer = [];
  }

  StopCapturing(): string {
    if (this.#delegate !== null) {
      return this.#delegate.StopCapturing();
    }

    const data = this.captureBuffer!.join('\n') + '\n';
    this.captureBuffer = null;
    return data;
  }

  Print(msg: string, color?: Vector): void {
    if (this.#delegate !== null) {
      this.#delegate.Print(msg, color);
      return;
    }

    this.#print(msg, color, 'info');
  }

  /**
   * Writes text to the buffer and publishes every line it finishes as `console.print-line`.
   * @param msg The text, which may start with a legacy color code.
   * @param color The color of a line this text starts.
   * @param severity How serious the text is: the line it ends in takes the most serious of the texts written to it.
   */
  #print(msg: string, color: Vector | undefined, severity: ConsoleSeverity): void {
    let lineColor = color ?? new Vector(1.0, 1.0, 1.0);
    let doNotNotify = false;
    let text = msg;

    this.backscroll = 0;

    switch (msg.charCodeAt(0) as LegacyColorCode) {
      case LegacyColorCode.CHAT:
        lineColor = new Vector(...Console.#paletteColor(47));
        text = msg.substring(1);
        break;
      case LegacyColorCode.HIGHLIGHT:
        lineColor = new Vector(...Console.#paletteColor(95));
        text = msg.substring(1);
        break;
      case LegacyColorCode.NO_NOTIFY:
        doNotNotify = true;
        text = msg.substring(1);
        break;
      default:
        break;
    }

    for (let i = 0; i < text.length; i++) {
      if (!this.text[this.current]) {
        this.text[this.current] = { text: '', time: this.#clock() || 0, color: lineColor, doNotNotify, severity };
      }
      const currentLine = this.text[this.current];
      if (SEVERITY_RANK[severity] > SEVERITY_RANK[currentLine.severity]) {
        currentLine.severity = severity;
      }
      if ((text.charCodeAt(i) as CharacterCode) === CharacterCode.LINE_FEED) {
        const line = currentLine.text;
        if (this.captureBuffer !== null) {
          this.captureBuffer.push(line);
        }
        eventBus.publish('console.print-line', line, currentLine.severity);
        if (this.text.length >= 1024) {
          this.text = this.text.slice(-512);
          this.current = this.text.length;
        } else {
          this.current++;
        }
        continue;
      }
      currentLine.text += text[i];
    }
  }

  DPrint(msg: string): void {
    if (this.#delegate !== null) {
      this.#delegate.DPrint(msg);
      return;
    }

    if (!this.#developer()) {
      return;
    }

    this.Print(msg, new Vector(0.7, 0.7, 1.0));
  }

  PrintWarning(msg: string): void {
    if (this.#delegate !== null) {
      this.#delegate.PrintWarning(msg);
      return;
    }

    this.#print(msg, new Vector(1.0, 1.0, 0.3), 'warning');
  }

  PrintError(msg: string): void {
    if (this.#delegate !== null) {
      this.#delegate.PrintError(msg);
      return;
    }

    this.#print(msg, new Vector(1.0, 0.3, 0.3), 'error');
  }

  PrintSuccess(msg: string): void {
    if (this.#delegate !== null) {
      this.#delegate.PrintSuccess(msg);
      return;
    }

    this.Print(msg, new Vector(0.3, 1.0, 0.3));
  }

  /**
   * Looks a color of the game palette up, which is what the legacy color codes at the start of a message select.
   * @returns The color with components in the range 0 to 1.
   */
  static #paletteColor(index: number): [number, number, number] {
    return [
      W.d_8to24table_u8[index * 3] / 256,
      W.d_8to24table_u8[index * 3 + 1] / 256,
      W.d_8to24table_u8[index * 3 + 2] / 256,
    ];
  }
}

export default new Console();

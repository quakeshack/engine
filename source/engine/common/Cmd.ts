import type { ServerClient } from '../server/Client.ts';
import { CharacterCode } from '../../shared/CharacterCodes.ts';

import COM from './Com.ts';
import Con from './Console.ts';
import Cvar from './Cvar.ts';

/** The files and command line the `exec` and `stuffcmds` commands read. */
export interface CommandFiles {
  /** The command line arguments the process was started with. */
  readonly argv: readonly string[];
  /**
   * Reads a script from the game's search path.
   * @returns The script's text, `null` when it does not exist.
   */
  LoadTextFile(filename: string): Promise<string | null>;
}

type CommandFunction = (this: ConsoleCommand, ...args: string[]) => void | Promise<void>;
type CommandConstructor = new () => ConsoleCommand;
type CommandRegistration = CommandConstructor | CommandFunction;
type CommandEntry = {
  name: string;
  command: CommandConstructor;
};
type AliasEntry = {
  name: string;
  value: string;
};

/** @returns {boolean} True when the registration is a ConsoleCommand subclass. */
function isConsoleCommandClass(command: CommandRegistration): command is CommandConstructor {
  return typeof command === 'function' && command.prototype instanceof ConsoleCommand;
}

/**
 * Console Command.
 */
export class ConsoleCommand {
  client: ServerClient | null = null;
  command: string | null = null;
  args: string | null = null;
  argv: string[] = [];

  run(..._args: string[]): void | Promise<void> {
    console.assert(false, 'ConsoleCommand.run() must be overridden');
  }

  // Forwards a console command to the server.
  // To forward a console command, use `this.forward();`.
  // NOTE: Forwarded commands must be allowlisted in `SV.ReadClientMessage`.
  forward(): boolean {
    if (this.client !== null) {
      return false;
    }

    // A server in a realm of its own has no client to send the command from, it runs it as the local player.
    if (Cmd.forwardLocal !== null) {
      return Cmd.forwardLocal(this);
    }

    // A realm that has a server to send commands to installs how; a dedicated server has none and swallows them.
    return Cmd.forwardToServer?.(this) ?? true;
  }
}

class ForwardCommand extends ConsoleCommand {
  override run(): void {
    this.forward();
  }
}

class ExecSlot {
  filename: string;
  content: string | null = null;
  isReady = false;

  constructor(filename: string) {
    this.filename = filename;
  }
}

export default class Cmd {
  static alias: AliasEntry[] = [];
  static functions: CommandEntry[] = [];
  static text = '';
  static wait = false;

  /**
   * Runs a command that asks to be forwarded as the player of a local server. Set by a server realm
   * that has no client of its own to forward from.
   * @returns True, the command is taken care of.
   */
  static forwardLocal: ((command: ConsoleCommand) => boolean) | null = null;

  /**
   * Sends a command that asks to be forwarded to the server this realm is connected to, in behalf of the
   * local player. Set by the client; a realm without one has no server to forward to.
   * @returns True, the command is taken care of.
   */
  static forwardToServer: ((command: ConsoleCommand) => boolean) | null = null;

  /** Where `exec` and `stuffcmds` read from. Set by the composition root of the realm. */
  static files: CommandFiles | null = null;

  static #execSlots: ExecSlot[] = [];

  static HasPendingCommands(): boolean {
    return this.wait || this.text.length > 0 || this.#execSlots.length > 0;
  }

  static Wait_f(this: void): void {
    Cmd.wait = true;
  }

  /**
   * Runs the command buffer until it is empty, a `wait` asks for the next frame, or an `exec` has to read its file.
   * The commands of an executed file run before whatever followed the `exec`, as in Quake, so a script can rely on
   * the files it executes earlier having run (a boot script runs `stuffcmds` after the saved configuration).
   */
  static Execute(): void {
    // The files arrive asynchronously, but in the order they were executed.
    let executedText = '';

    while (Cmd.#execSlots.length > 0) {
      const slot = Cmd.#execSlots[0];

      if (!slot.isReady) {
        break;
      }

      if (slot.content !== null) {
        Con.DPrint(`execing ${slot.filename}\n`);
        executedText += `${slot.content}\n`;
      } else {
        Con.PrintWarning(`couldn't exec ${slot.filename}\n`);
      }

      Cmd.#execSlots.shift();
    }

    Cmd.text = `${executedText}${Cmd.text}`;

    if (Cmd.#execSlots.length > 0) {
      // the first file is still being read: nothing may run before its commands
      return;
    }

    let line = '';
    let quotes = false;

    while (Cmd.text.length !== 0) {
      const character = Cmd.text[0];
      Cmd.text = Cmd.text.substring(1);

      if (character === '"') {
        quotes = !quotes;
        line += '"';
        continue;
      }

      if ((!quotes && character === ';') || character === '\n') {
        if (line.length === 0) {
          continue;
        }

        void Cmd.ExecuteString(line);

        if (Cmd.wait) {
          Cmd.wait = false;
          return;
        }

        if (Cmd.#execSlots.length > 0) {
          // an exec: the rest of the buffer waits for its file
          return;
        }

        line = '';
        continue;
      }

      line += character;
    }

    Cmd.text = '';
  }

  /**
   * Executes all console commands passed by the command line.
   */
  static StuffCmds_f(this: void): void {
    let readingCommand = false;
    let build = '';

    for (let index = 0; index < Cmd.files!.argv.length; index++) {
      const firstCharacter = Cmd.files!.argv[index][0];

      if (readingCommand) {
        if (firstCharacter === '+') {
          build += `\n${Cmd.files!.argv[index].substring(1)} `;
          continue;
        }

        if (firstCharacter === '-') {
          readingCommand = false;
          build += '\n';
          continue;
        }

        build += `${Cmd.files!.argv[index]} `;
        continue;
      }

      if (firstCharacter === '+') {
        readingCommand = true;
        build += `${Cmd.files!.argv[index].substring(1)} `;
      }
    }

    if (build.length !== 0) {
      Cmd.text = `${build}\n${Cmd.text}`;
    }
  }

  static Exec_f = class ExecConsoleCommand extends ConsoleCommand {
    override async run(filename?: string): Promise<void> {
      if (!filename) {
        Con.Print('exec <filename> : execute a script file\n');
        return;
      }

      const slot = new ExecSlot(filename);
      Cmd.#execSlots.push(slot);
      slot.content = await Cmd.files!.LoadTextFile(filename);
      slot.isReady = true;
    }
  };

  static Echo_f = class EchoConsoleCommand extends ConsoleCommand {
    override run(): void {
      const args = this.args ?? '';
      Con.Print(`${args.substring(this.argv[0].length + 1)}\n`);
    }
  };

  static Alias_f(this: void, ...argv: string[]): void {
    if (argv.length === 0) {
      Con.Print('Current alias commands:\n');

      for (const alias of Cmd.alias) {
        Con.Print(`${alias.name} : ${alias.value}\n`);
      }

      return;
    }

    const aliasName = argv[0].toLowerCase();
    const value = `${argv.slice(1).join(' ')}\n`;

    for (const alias of Cmd.alias) {
      if (alias.name === aliasName) {
        alias.value = value;
        return;
      }
    }

    Cmd.alias.push({ name: aliasName, value });
  }

  static Init(): void {
    Cmd.functions.length = 0;

    Cmd.AddCommand('stuffcmds', Cmd.StuffCmds_f);
    Cmd.AddCommand('exec', Cmd.Exec_f);
    Cmd.AddCommand('echo', Cmd.Echo_f);
    Cmd.AddCommand('alias', Cmd.Alias_f);
    Cmd.AddCommand('cmd', ForwardCommand);
    Cmd.AddCommand('wait', Cmd.Wait_f);
  }

  /**
   * Drops the commands still waiting in the buffer and a pending `wait`, so none of them runs: the rest of a line
   * that quits, for example. Files an `exec` is still reading stay; their commands are not in the buffer yet.
   */
  static ClearBuffer(): void {
    Cmd.text = '';
    Cmd.wait = false;
  }

  static Shutdown(): void {
    Cmd.functions.length = 0;
    Cmd.ClearBuffer();
    Cmd.#execSlots.length = 0;
  }

  static TokenizeString(text: string): string[] {
    const argv: string[] = [];

    while (true) {
      let index = 0;
      let character = CharacterCode.NUL;

      for (; index < text.length; index++) {
        character = text.charCodeAt(index) as CharacterCode;

        if (character > CharacterCode.SPACE || character === CharacterCode.LINE_FEED) {
          break;
        }
      }

      if ((text.charCodeAt(index) as CharacterCode) === CharacterCode.LINE_FEED || index >= text.length) {
        break;
      }

      const parsed = COM.Parse(text);

      if (parsed.data === null) {
        break;
      }

      text = parsed.data;
      argv.push(parsed.token);
    }

    return argv;
  }

  static HasCommand(name: string): boolean {
    return Cmd.GetCommandNames().includes(name);
  }

  static GetCommandNames(): string[] {
    return Cmd.functions.map((entry) => entry.name);
  }

  static AddCommand(name: string, command: CommandRegistration): void {
    console.assert(Cvar.FindVar(name) === null, 'command name must not be taken by a cvar', name);

    if (Cmd.HasCommand(name)) {
      console.assert(false, `Cmd.AddCommand: ${name} already exists`);
      return;
    }

    if (isConsoleCommandClass(command)) {
      Cmd.functions.push({ name, command });
      return;
    }

    Cmd.functions.push({
      name,
      command: class extends ConsoleCommand {
        // if the command is a function, wrap it into a ConsoleCommand
        override run(...args: string[]): void | Promise<void> {
          return command.apply(this, args);
        }
      },
    });
  }

  static RemoveCommand(name: string): void {
    const index = Cmd.functions.findIndex((entry) => entry.name === name);

    console.assert(index !== -1, `Cmd.RemoveCommand: ${name} doesn't exist`);

    if (index === -1) {
      return;
    }

    Cmd.functions.splice(index, 1);
  }

  static CompleteCommand(partial: string): string | null {
    if (!partial) {
      return null;
    }

    return Cmd.GetCommandNames().find((name) => name.startsWith(partial)) ?? null;
  }

  static ExecuteString(text: string, client: ServerClient | null = null): void | Promise<void> {
    const argv = Cmd.TokenizeString(text);

    if (argv.length === 0) {
      return undefined;
    }

    const commandName = argv[0].toLowerCase();
    const commandArgs = argv.slice(1);

    // check commands
    for (const entry of Cmd.functions) {
      if (entry.name !== commandName) {
        continue;
      }

      const handler = new entry.command();
      handler.client = client;
      handler.args = text;
      handler.command = commandName;
      handler.argv = argv;

      const run = handler.run.bind(handler) as (...args: string[]) => void | Promise<void>;
      const result = run(...commandArgs);

      if (result instanceof Promise) {
        return result.catch((error: Error | string | null | undefined) => {
          const message = error instanceof Error ? error.message : error;
          Con.PrintError(`Error executing command "${commandName}":\n${message}\n`);
        });
      }

      return result;
    }

    for (const alias of Cmd.alias) {
      if (alias.name !== commandName) {
        continue;
      }

      Cmd.text = alias.value + Cmd.text;
      return undefined;
    }

    // ask Cvar, if it knows more
    if (Cvar.Command_f(argv[0], argv[1])) {
      return undefined;
    }

    Con.Print(`Unknown command "${commandName}"\n`);

    return undefined;
  }
}

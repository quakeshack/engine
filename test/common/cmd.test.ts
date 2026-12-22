import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import Cmd, { type CommandFiles } from '../../source/engine/common/Cmd.ts';
import COM from '../../source/engine/common/Com.ts';
import Cvar from '../../source/engine/common/Cvar.ts';
import { defaultMockEngine, withMockEngine, type MockEngineConfig } from '../support/fixtures.ts';
import type { ServerClient } from '../../source/engine/server/Client.ts';
import '../support/consoleBridge.ts';
import { engineMocks } from '../support/engineMocks.ts';

/** A console that keeps what it is asked to print, by how loud it is. */
interface ConsoleCapture {
  prints: string[];
  warnings: string[];
  errors: string[];
  dprints: string[];
  Print: (message: string) => void;
  PrintWarning: (message: string) => void;
  PrintError: (message: string) => void;
  DPrint: (message: string) => void;
}

/** @returns captured console methods */
function createConsoleCapture(): ConsoleCapture {
  return {
    prints: [],
    warnings: [],
    errors: [],
    dprints: [],
    Print(this: ConsoleCapture, message: string) {
      this.prints.push(message);
    },
    PrintWarning(this: ConsoleCapture, message: string) {
      this.warnings.push(message);
    },
    PrintError(this: ConsoleCapture, message: string) {
      this.errors.push(message);
    },
    DPrint(this: ConsoleCapture, message: string) {
      this.dprints.push(message);
    },
  };
}

/**
 * Reset Cmd and Cvar globals between tests.
 */
function resetCommandState() {
  Cmd.Shutdown();
  Cmd.alias.length = 0;
  Cvar.Shutdown();
}

/**
 * @param consoleCapture captured console sinks
 * @param [hostOverrides] host registry overrides
 * @returns mock registry config
 */
function createMockEngineConfig(consoleCapture: ConsoleCapture, hostOverrides: { frametime?: number } = {}): MockEngineConfig & { Host: { frametime: number } } {
  return {
    ...defaultMockEngine({}, null),
    COM,
    Con: consoleCapture,
    Host: {
      frametime: 0.1,
      ...hostOverrides,
    },
  };
}

/**
 * Runs the command buffer one frame at a time, letting the files `exec` reads arrive in between, until it is empty.
 */
async function runCommandBufferToEnd(): Promise<void> {
  // Each exec takes one frame to read its file; a boot script needs a handful.
  for (let frame = 0; frame < 20 && Cmd.HasPendingCommands(); frame++) {
    Cmd.Execute();
    await new Promise((resolve) => { setImmediate(resolve); });
  }

  assert.equal(Cmd.HasPendingCommands(), false, 'the command buffer never ran empty');
}

/**
 * @param argv the command line of the process
 * @param files the scripts `exec` can read, by name
 * @returns the files `exec` and `stuffcmds` read
 */
function createCommandFiles(argv: string[], files: Record<string, string>): CommandFiles {
  return {
    argv,
    LoadTextFile(filename: string): Promise<string | null> {
      return Promise.resolve(files[filename] ?? null);
    },
  };
}

/**
 * Runs a test of the command buffer with fresh commands and variables and the given files for `exec` and `stuffcmds`.
 * @param consoleCapture where the console prints to
 * @param files what `exec` and `stuffcmds` read
 * @param callback the test
 */
async function withCommandFiles(consoleCapture: ConsoleCapture, files: CommandFiles, callback: () => void | Promise<void>): Promise<void> {
  const savedFiles = Cmd.files;

  await withMockEngine(createMockEngineConfig(consoleCapture), async () => {
    resetCommandState();
    Cmd.Init();
    Cvar.Init();
    Cmd.files = files;

    try {
      await callback();
    } finally {
      // eslint-disable-next-line require-atomic-updates -- sequential test cleanup, not a real race
      Cmd.files = savedFiles;
      resetCommandState();
    }
  });
}

void describe('Cmd', () => {
  void test('lists aliases without creating a broken alias entry and overwrites existing aliases by name', async () => {
    const consoleCapture = createConsoleCapture();

    await withMockEngine(createMockEngineConfig(consoleCapture), async () => {
      resetCommandState();
      Cmd.Init();

      try {
        await Cmd.ExecuteString('alias');
        assert.deepEqual(Cmd.alias, []);
        assert.deepEqual(consoleCapture.prints, ['Current alias commands:\n']);

        await Cmd.ExecuteString('alias greet echo first');
        assert.deepEqual(Cmd.alias, [{ name: 'greet', value: 'echo first\n' }]);

        await Cmd.ExecuteString('alias GREET echo second');
        assert.deepEqual(Cmd.alias, [{ name: 'greet', value: 'echo second\n' }]);

        await Cmd.ExecuteString('greet');
        assert.equal(Cmd.text, 'echo second\n');
      } finally {
        resetCommandState();
      }
    });
  });

  void test('exposes public command and variable name lists for completion', () => {
    const consoleCapture = createConsoleCapture();

    withMockEngine(createMockEngineConfig(consoleCapture), () => {
      resetCommandState();
      Cmd.Init();

      try {
        Cmd.AddCommand('customcommand', () => {});
        new Cvar('skill', '1');
        new Cvar('deathmatch', '0');

        assert.equal(Cmd.GetCommandNames().includes('alias'), true);
        assert.equal(Cmd.GetCommandNames().includes('customcommand'), true);
        assert.deepEqual(Cvar.GetVariableNames(), ['skill', 'deathmatch']);
      } finally {
        resetCommandState();
      }
    });
  });

  void test('captures rejected promises from wrapped async function commands without mutating Host', async () => {
    const consoleCapture = createConsoleCapture();
    // The command only passes its client through.
    const invokingClient = { name: 'player' } as unknown as ServerClient;

    await withMockEngine(createMockEngineConfig(consoleCapture), async () => {
      resetCommandState();
      Cmd.Init();

      try {
        Cmd.AddCommand('asyncplain', async function (arg) {
          assert.equal(arg, 'payload');
          assert.equal(this.client, invokingClient);
          assert.equal(this.command, 'asyncplain');
          assert.equal(this.args, 'asyncplain payload');
          assert.deepEqual(this.argv, ['asyncplain', 'payload']);
          assert.equal(Object.hasOwn(engineMocks.Host as object, 'client'), false);

          await Promise.resolve();

          throw new Error('boom');
        });

        await Cmd.ExecuteString('asyncplain payload', invokingClient);

        assert.equal(Object.hasOwn(engineMocks.Host as object, 'client'), false);
        assert.deepEqual(consoleCapture.errors, ['Error executing command "asyncplain":\nboom\n']);
      } finally {
        resetCommandState();
      }
    });
  });
  void describe('exec', () => {
    void test('runs the commands after an exec only once the file\'s own commands ran', async () => {
      const consoleCapture = createConsoleCapture();
      const files = createCommandFiles([], { 'first.cfg': 'echo first\nexec second.cfg\necho third\n', 'second.cfg': 'echo second\n' });

      await withCommandFiles(consoleCapture, files, async () => {
        Cmd.text = 'exec first.cfg\necho fourth\n';
        await runCommandBufferToEnd();

        assert.deepEqual(consoleCapture.prints, ['first\n', 'second\n', 'third\n', 'fourth\n']);
      });
    });

    // G1 bug 6: the boot script execs the saved configuration and then runs `stuffcmds`, but `stuffcmds` ran before
    // the configuration arrived, whose `seta "sv_rcon_password" ""` then undid `+sv_rcon_password` of the command line.
    void test('a + argument of the command line wins over the saved configuration the boot script execs before it', async () => {
      const files = createCommandFiles(['+sv_rcon_password', 'testpw', '+hostname', 'test'], {
        'better-quake.rc': 'exec config.cfg\nexec autoexec.cfg\n\nstuffcmds\n',
        'config.cfg': 'seta "sv_rcon_password" ""\nseta "hostname" "saved"\n',
      });

      await withCommandFiles(createConsoleCapture(), files, async () => {
        const password = new Cvar('sv_rcon_password', '', Cvar.FLAG.ARCHIVE);
        const hostname = new Cvar('hostname', 'UNNAMED', Cvar.FLAG.ARCHIVE);

        Cmd.text = 'exec better-quake.rc\n';
        await runCommandBufferToEnd();

        assert.equal(password.string, 'testpw');
        assert.equal(hostname.string, 'test');
      });
    });
  });

  void describe('ClearBuffer', () => {
    // `quit` typed in the console: the `-jump` of the Enter key's release came after it, ran against the commands the
    // shutdown had removed ("Unknown command") and, still pending, kept the configuration from being written.
    void test('a command that clears the buffer keeps the rest of it from running', async () => {
      const consoleCapture = createConsoleCapture();

      await withCommandFiles(consoleCapture, createCommandFiles([], {}), () => {
        Cmd.AddCommand('leave', () => { Cmd.ClearBuffer(); });
        Cmd.text = 'echo before\nleave; echo same line\nwait\necho after\n';
        Cmd.Execute();

        assert.deepEqual(consoleCapture.prints, ['before\n']);
        assert.equal(Cmd.HasPendingCommands(), false);
      });
    });
  });
});

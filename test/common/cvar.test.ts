import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import Cvar from '../../source/engine/common/Cvar.ts';
import { defaultMockEngine, withMockEngine } from '../support/fixtures.ts';
import '../support/consoleBridge.ts';

/** @returns captured console methods */
function createConsoleCapture(): { prints: string[], warnings: string[], dprints: string[], Print: (message: string) => void, PrintWarning: (message: string) => void, DPrint: (message: string) => void } {
  return {
    prints: [],
    warnings: [],
    dprints: [],
    Print(message) {
      this.prints.push(message);
    },
    PrintWarning(message) {
      this.warnings.push(message);
    },
    DPrint(message) {
      this.dprints.push(message);
    },
  };
}

/**
 * Reset the global Cvar registry between tests.
 */
function resetCvarState() {
  Cvar.Shutdown();
}

void describe('Cvar', () => {
  void test('coerces values and completes variable names', () => {
    const consoleCapture = createConsoleCapture();

    withMockEngine({
      ...defaultMockEngine({ server: { active: false } }, null),
      Con: consoleCapture,
    }, () => {
      resetCvarState();

      try {
        const skill = new Cvar('skill', '1');
        new Cvar('deathmatch', '0');

        skill.set(' 2 ');
        assert.equal(skill.string, '2');
        assert.equal(skill.value, 2);

        skill.set(true);
        assert.equal(skill.string, '1');
        assert.equal(skill.value, 1);

        assert.deepEqual(Cvar.GetVariableNames(), ['skill', 'deathmatch']);
        assert.equal(Cvar.CompleteVariable('dea'), 'deathmatch');
      } finally {
        resetCvarState();
      }
    });
  });

  void test('reports variable metadata and blocks readonly changes', () => {
    const consoleCapture = createConsoleCapture();

    withMockEngine({
      ...defaultMockEngine({ server: { active: false } }, null),
      Con: consoleCapture,
    }, () => {
      resetCvarState();

      try {
        const registered = new Cvar('registered', '0', Cvar.FLAG.READONLY | Cvar.FLAG.ARCHIVE, 'Shareware marker.');

        assert.equal(Cvar.Command_f('registered'), true);
        assert.deepEqual(consoleCapture.prints, [
          '"registered" is "0"\n',
          '> Shareware marker.\n',
          '- Cannot be changed.\n',
          '- Will be saved to the configuration file.\n',
        ]);

        assert.equal(Cvar.Command_f('registered', '1'), true);
        assert.equal(registered.string, '0');
        assert.deepEqual(consoleCapture.warnings, ['"registered" is read-only\n']);
      } finally {
        resetCvarState();
      }
    });
  });

  void test('marks archive variables and serializes them to config commands', () => {
    const consoleCapture = createConsoleCapture();

    withMockEngine({
      ...defaultMockEngine({ server: { active: false } }, null),
      Con: consoleCapture,
    }, () => {
      resetCvarState();

      try {
        const crosshair = new Cvar('crosshair', '0');
        new Cvar('name', 'player');

        Cvar.Seta_f('crosshair', '1');

        assert.equal((crosshair.flags & Cvar.FLAG.ARCHIVE) !== 0, true);
        assert.equal(crosshair.string, '1');
        assert.equal(Cvar.WriteVariables(), 'seta "crosshair" "1"\n');
      } finally {
        resetCvarState();
      }
    });
  });

  void describe('cheat variables', () => {
    /**
     * Tries to change a cheat variable.
     * @param options what the world looks like
     * @returns the value afterwards and what was printed
     */
    function changeCheatVariable({ serverActive = false, cheatsOnServer = '0', viaController = false }): { value: string, warnings: string[], prints: string[] } {
      const consoleCapture = createConsoleCapture();
      const sv = { server: { active: serverActive } };
      // A client asks its controller, which is how a server in a worker is seen; a dedicated server has no client.
      const cl = viaController
        ? { cls: { serverInfo: { sv_cheats: cheatsOnServer } }, serverController: { state: { active: serverActive } } }
        : null;
      let value = '';

      withMockEngine({ ...defaultMockEngine(sv, cl), Con: consoleCapture }, () => {
        resetCvarState();

        try {
          const cheat = new Cvar('test_cheat', '0', Cvar.FLAG.CHEAT);

          Cvar.Command_f('test_cheat', '1');
          value = cheat.string;
        } finally {
          resetCvarState();
        }
      });

      return { value, warnings: consoleCapture.warnings, prints: consoleCapture.prints };
    }

    void test('can be changed while no server is running', () => {
      assert.equal(changeCheatVariable({ serverActive: false }).value, '1');
    });

    void test('are refused by a running server in this thread that does not allow cheats', () => {
      const result = changeCheatVariable({ serverActive: true });

      assert.equal(result.value, '0');
      assert.deepEqual(result.prints, ['Cheats are not enabled on this server.\n']);
    });

    void test('are refused by a running server in a worker, which the client only knows from its controller', () => {
      const result = changeCheatVariable({ serverActive: true, viaController: true });

      assert.equal(result.value, '0');
      assert.deepEqual(result.prints, ['Cheats are not enabled on this server.\n']);
    });

    void test('can be changed on a server that allows cheats', () => {
      assert.equal(changeCheatVariable({ serverActive: true, cheatsOnServer: '1', viaController: true }).value, '1');
    });

    void test('do not need an in-thread server to be asked about at all', () => {
      const consoleCapture = createConsoleCapture();
      const cl = { cls: { serverInfo: {} }, serverController: { state: { active: false } } };
      let value = '';

      // The server of a client with a worker is not in the registry.
      withMockEngine({ ...defaultMockEngine(undefined, cl), SV: undefined, Con: consoleCapture }, () => {
        resetCvarState();

        try {
          const cheat = new Cvar('test_cheat', '0', Cvar.FLAG.CHEAT);

          Cvar.Command_f('test_cheat', '1');
          value = cheat.string;
        } finally {
          resetCvarState();
        }
      });

      assert.equal(value, '1');
    });
  });

  void describe('reset command', () => {
    void test('restores defaults for globbed names and skips blocked variables', () => {
      const consoleCapture = createConsoleCapture();

      withMockEngine({
        ...defaultMockEngine({ server: { active: false } }, null),
        Con: consoleCapture,
      }, () => {
        resetCvarState();

        try {
          const ssr = new Cvar('r_ssr', '1');
          const bloom = new Cvar('r_bloom', '0.5');
          const other = new Cvar('rate', '100');
          const locked = new Cvar('r_locked', '3', Cvar.FLAG.READONLY);

          ssr.set('0');
          bloom.set('9');
          other.set('5');

          Cvar.Reset_f('r_*');

          assert.equal(ssr.string, '1');
          assert.equal(bloom.string, '0.5');
          assert.equal(other.string, '5', 'rate does not match r_*');
          assert.equal(locked.string, '3');
          assert.equal(consoleCapture.warnings.length, 1, 'read-only variable is reported');

          Cvar.Reset_f('r_s?r', 'RATE');
          assert.equal(other.string, '100', 'names match case-insensitively');

          Cvar.Reset_f('nothing_*');
          assert.equal(consoleCapture.warnings.length, 2);
        } finally {
          resetCvarState();
        }
      });
    });

    void test('glob characters are not treated as regular expressions', () => {
      assert.ok(Cvar.GlobToRegExp('a.b').test('a.b'));
      assert.ok(!Cvar.GlobToRegExp('a.b').test('axb'));
      assert.ok(!Cvar.GlobToRegExp('r_*').test('xr_ssr'));
    });
  });

  void describe('cvarlist command', () => {
    /**
     * Runs cvarlist on a fixed set of variables.
     * @returns The names of the listed variables in printed order, and the warnings.
     */
    function listNames(...patterns: string[]): { names: string[], warnings: string[] } {
      const consoleCapture = createConsoleCapture();

      withMockEngine({
        ...defaultMockEngine({ server: { active: false } }, null),
        Con: consoleCapture,
      }, () => {
        resetCvarState();

        try {
          for (const name of ['r_ssr', 'r_bloom', 'sv_gravity', 'cl_bloomscale', 'rate']) {
            new Cvar(name, '1');
          }

          Cvar.Cvarlist_f(...patterns);
        } finally {
          resetCvarState();
        }
      });

      return { names: consoleCapture.prints.map((line) => line.split(' ')[0]), warnings: consoleCapture.warnings };
    }

    void test('lists every variable in name order without a pattern', () => {
      assert.deepEqual(listNames().names, ['cl_bloomscale', 'r_bloom', 'r_ssr', 'rate', 'sv_gravity']);
    });

    void test('treats a pattern without glob characters as a prefix', () => {
      assert.deepEqual(listNames('r_').names, ['r_bloom', 'r_ssr']);
    });

    void test('lists the union of several globs once each, in name order', () => {
      assert.deepEqual(listNames('*BLOOM*', 'r_?sr', 'r_*').names, ['cl_bloomscale', 'r_bloom', 'r_ssr']);
    });

    void test('warns when nothing matches', () => {
      const { names, warnings } = listNames('nothing_*');

      assert.deepEqual(names, []);
      assert.equal(warnings.length, 1);
    });
  });
});

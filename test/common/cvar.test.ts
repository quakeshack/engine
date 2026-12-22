import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import Cvar from '../../source/engine/common/Cvar.ts';
import { eventBus } from '../../source/engine/common/EventBus.ts';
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

  void describe('declared range', () => {
    /**
     * Runs a callback with a console capture and a fresh variable table.
     * @param callback test body
     * @returns what was printed
     */
    function withConsole(callback: () => void): ReturnType<typeof createConsoleCapture> {
      const consoleCapture = createConsoleCapture();

      withMockEngine({ ...defaultMockEngine({ server: { active: false } }, null), Con: consoleCapture }, () => {
        resetCvarState();

        try {
          callback();
        } finally {
          resetCvarState();
        }
      });

      return consoleCapture;
    }

    void test('keeps every value within it, whoever sets it', () => {
      withConsole(() => {
        const fov = new Cvar('fov', '90', Cvar.FLAG.NONE, null, { min: 10, max: 170 });

        fov.set(200);
        assert.equal(fov.string, '170');
        assert.equal(fov.value, 170);

        Cvar.Set('fov', '-5');
        assert.equal(fov.string, '10');

        Cvar.Command_f('fov', '1e3');
        assert.equal(fov.string, '170');

        Cvar.Toggle_f('fov');
        assert.equal(fov.string, '10', 'toggling to 0 ends at the lower limit');
      });
    });

    void test('drops the fraction toward zero for a whole-number variable', () => {
      withConsole(() => {
        const skill = new Cvar('skill', '1', Cvar.FLAG.NONE, null, { min: 0, max: 3, integer: true });
        const offset = new Cvar('offset', '0', Cvar.FLAG.NONE, null, { integer: true });

        skill.set('2.9');
        assert.equal(skill.string, '2');

        offset.set('-1.5');
        assert.equal(offset.string, '-1');
      });
    });

    void test('refuses something that is not a number and keeps the value', () => {
      const consoleCapture = withConsole(() => {
        const downsample = new Cvar('r_bloom_downsample', '2', Cvar.FLAG.NONE, null, { min: 1, max: 8, integer: true });
        let changes = 0;
        const unsubscribe = eventBus.subscribe('cvar.changed', () => { changes++; });

        downsample.set('foo');
        Cvar.Command_f('r_bloom_downsample', '');
        unsubscribe();

        assert.equal(downsample.string, '2');
        assert.equal(changes, 0);
      });

      assert.deepEqual(consoleCapture.warnings, ['"r_bloom_downsample" takes a number, stays "2"\n']);
    });

    void test('warns about typed input it changed, and only about that', () => {
      const consoleCapture = withConsole(() => {
        const volume = new Cvar('volume', '0.7', Cvar.FLAG.NONE, null, { min: 0, max: 1 });

        volume.set(5);
        Cvar.Command_f('volume', '0.50');
        Cvar.Command_f('volume', '3');
      });

      assert.deepEqual(consoleCapture.warnings, ['"volume" set to "1", it takes 0 to 1\n']);
    });

    void test('is listed with the variable', () => {
      const consoleCapture = withConsole(() => {
        new Cvar('r_planar_reflections', '1', Cvar.FLAG.NONE, null, { min: 0, max: 4, integer: true });
        new Cvar('r_refraction', '1', Cvar.FLAG.NONE, null, { min: 0 });

        Cvar.Command_f('r_planar_reflections');
        Cvar.Command_f('r_refraction');
      });

      assert.deepEqual(consoleCapture.prints, [
        '"r_planar_reflections" is "1"\n',
        '- Takes 0 to 4, whole numbers.\n',
        '"r_refraction" is "1"\n',
        '- Takes at least 0.\n',
      ]);
    });

    void test('leaves a variable without one free-form', () => {
      withConsole(() => {
        const hostname = new Cvar('hostname', 'UNNAMED');

        hostname.set(' my server ');
        assert.equal(hostname.string, 'my server');
        assert.equal(hostname.numeric, false);
      });
    });
  });

  void describe('onChange', () => {
    void test('is called once per change, with the value stored, before the bus hears of it', () => {
      const order: string[] = [];

      withMockEngine({ ...defaultMockEngine({ server: { active: false } }, null), Con: createConsoleCapture() }, () => {
        resetCvarState();

        try {
          const unsubscribe = eventBus.subscribe('cvar.changed', (name: string) => { order.push(`bus ${name}`); });
          const clear = new Cvar('gl_clear', '0', Cvar.FLAG.NONE, null, {
            onChange: (cvar: Cvar) => { order.push(`owner ${cvar.string}`); },
          });

          clear.set('1');
          clear.set('1');
          clear.reset();
          unsubscribe();
        } finally {
          resetCvarState();
        }
      });

      assert.deepEqual(order, ['owner 1', 'bus gl_clear', 'owner 0', 'bus gl_clear']);
    });

    void test('is not called when a value is refused or clamped to the value already in effect', () => {
      let calls = 0;

      withMockEngine({ ...defaultMockEngine({ server: { active: false } }, null), Con: createConsoleCapture() }, () => {
        resetCvarState();

        try {
          const gamma = new Cvar('gamma', '1', Cvar.FLAG.NONE, null, { min: 0.5, max: 1, onChange: () => { calls++; } });

          gamma.set('2');
          gamma.set('bright');
        } finally {
          resetCvarState();
        }
      });

      assert.equal(calls, 0);
    });
  });

  void describe('latch', () => {
    /** What a latch test sees: the console and the events of the bus. */
    interface LatchRun {
      console: ReturnType<typeof createConsoleCapture>;
      /** `changed <name>` and `latched <name>`, in the order they were published. */
      events: string[];
    }

    /**
     * Runs a callback in a realm whose map state the test controls, with a fresh variable table.
     * @param map Whether the realm runs a map; the test may flip `active` while it runs.
     * @param map.active Whether a map runs.
     * @param callback test body
     * @returns what was printed and published
     */
    function withMap(map: { active: boolean }, callback: () => void): LatchRun {
      const run: LatchRun = { console: createConsoleCapture(), events: [] };

      withMockEngine({ ...defaultMockEngine({ server: map }, null), Con: run.console }, () => {
        resetCvarState();

        const unsubscribeChanged = eventBus.subscribe('cvar.changed', (name: string) => { run.events.push(`changed ${name}`); });
        const unsubscribeLatched = eventBus.subscribe('cvar.latched', (name: string) => { run.events.push(`latched ${name}`); });

        try {
          callback();
        } finally {
          unsubscribeChanged();
          unsubscribeLatched();
          resetCvarState();
        }
      });

      return run;
    }

    /**
     * @param [options] range and callback
     * @returns a latched variable like `r_envprobe_max`
     */
    function createProbeMax(options: ConstructorParameters<typeof Cvar>[4] = {}): Cvar {
      return new Cvar('r_envprobe_max', '128', Cvar.FLAG.LATCH | Cvar.FLAG.ARCHIVE, null, options);
    }

    void test('keeps a value set while a map runs for the next map, announced as latched, not as changed', () => {
      let owner = 0;
      const { events } = withMap({ active: true }, () => {
        const probeMax = createProbeMax({ onChange: () => { owner++; } });

        probeMax.set('64');

        assert.equal(probeMax.string, '128');
        assert.equal(probeMax.value, 128);
        assert.equal(probeMax.pending, '64');
      });

      assert.deepEqual(events, ['latched r_envprobe_max']);
      assert.equal(owner, 0);
    });

    void test('drops what waits when the value in effect is set again, and says nothing when nothing waits', () => {
      const { events } = withMap({ active: true }, () => {
        const probeMax = createProbeMax();

        probeMax.set('64');
        probeMax.set('64');
        probeMax.set('128');
        probeMax.set('128');

        assert.equal(probeMax.pending, null);
      });

      assert.deepEqual(events, ['latched r_envprobe_max', 'latched r_envprobe_max']);
    });

    void test('keeps a latched value within the declared range', () => {
      withMap({ active: true }, () => {
        const probeMax = createProbeMax({ min: 0, max: 256, integer: true });

        probeMax.set('1000.5');
        assert.equal(probeMax.pending, '256');

        probeMax.set('nonsense');
        assert.equal(probeMax.pending, '256', 'a refused value leaves what waits');
      });
    });

    void test('ApplyLatched puts what waits in effect as an ordinary change, once', () => {
      const order: string[] = [];
      const { events } = withMap({ active: true }, () => {
        const probeMax = createProbeMax({ onChange: (cvar: Cvar) => { order.push(`owner ${cvar.string}`); } });
        const other = new Cvar('r_envprobe_spacing', '512', Cvar.FLAG.LATCH);

        probeMax.set('64');
        Cvar.ApplyLatched();
        Cvar.ApplyLatched();

        assert.equal(probeMax.string, '64');
        assert.equal(probeMax.pending, null);
        assert.equal(other.string, '512', 'a variable with nothing waiting stays');
      });

      assert.deepEqual(order, ['owner 64']);
      assert.deepEqual(events, ['latched r_envprobe_max', 'changed r_envprobe_max']);
    });

    void test('applies at once while no map runs, and when the realm installed no state', () => {
      withMap({ active: false }, () => {
        const probeMax = createProbeMax();

        probeMax.set('64');
        assert.equal(probeMax.string, '64');
        assert.equal(probeMax.pending, null);

        Cvar.realmState = null;
        probeMax.set('32');
        assert.equal(probeMax.string, '32');
      });
    });

    void test('a value set once the map is gone replaces the one that waited', () => {
      const map = { active: true };
      const { events } = withMap(map, () => {
        const probeMax = createProbeMax();

        probeMax.set('64');
        map.active = false;
        probeMax.set('32');

        assert.equal(probeMax.string, '32');
        assert.equal(probeMax.pending, null);

        Cvar.ApplyLatched();
        assert.equal(probeMax.string, '32', 'nothing old is applied later');
      });

      assert.deepEqual(events, ['latched r_envprobe_max', 'changed r_envprobe_max']);
    });

    void test('a value that waited is dropped, and said so, when the map is gone and the value in effect is set', () => {
      const map = { active: true };
      const { events } = withMap(map, () => {
        const probeMax = createProbeMax();

        probeMax.set('64');
        map.active = false;
        probeMax.set('128');

        assert.equal(probeMax.pending, null);
      });

      // The configuration must hear of it: it was written with 64.
      assert.deepEqual(events, ['latched r_envprobe_max', 'latched r_envprobe_max']);
    });

    void test('the configuration keeps the value that waits, so a restart before the next map keeps it', () => {
      withMap({ active: true }, () => {
        createProbeMax().set('64');

        assert.equal(Cvar.WriteVariables(), 'seta "r_envprobe_max" "64"\n');
      });
    });

    void test('the console shows both values and the flag', () => {
      const { console } = withMap({ active: true }, () => {
        createProbeMax().set('64');
        Cvar.Command_f('r_envprobe_max');
      });

      assert.deepEqual(console.prints, [
        '"r_envprobe_max" is "128", "64" on the next map\n',
        '- Will be saved to the configuration file.\n',
        '- New values wait for the next map.\n',
      ]);
    });

    void test('the console warns about a clamped latched value by the value that waits', () => {
      const { console } = withMap({ active: true }, () => {
        createProbeMax({ min: 0, max: 256 });

        Cvar.Command_f('r_envprobe_max', '64');
        Cvar.Command_f('r_envprobe_max', '300');
      });

      assert.deepEqual(console.warnings, ['"r_envprobe_max" set to "256", it takes 0 to 256\n']);
    });

    void test('toggle and reset act on what waits', () => {
      const { console } = withMap({ active: true }, () => {
        const blend = new Cvar('r_envprobe_blend', '1', Cvar.FLAG.LATCH);

        Cvar.Toggle_f('r_envprobe_blend');
        assert.equal(blend.pending, '0');
        Cvar.Toggle_f('r_envprobe_blend');
        assert.equal(blend.pending, null, 'toggled back to the value in effect');

        Cvar.Toggle_f('r_envprobe_blend');
        Cvar.Reset_f('r_envprobe_blend');
        assert.equal(blend.pending, null, 'the registration value is in effect, so nothing waits');
        assert.equal(blend.string, '1');
      });

      assert.deepEqual(console.prints, [
        '"r_envprobe_blend" toggled to "0" on the next map\n',
        '"r_envprobe_blend" toggled to "1"\n',
        '"r_envprobe_blend" toggled to "0" on the next map\n',
        '"r_envprobe_blend" reset to "1"\n',
      ]);
    });

    void test('cvarlist marks the flag and shows the value that waits after the one in effect', () => {
      const { console } = withMap({ active: true }, () => {
        createProbeMax().set('64');
        Cvar.Cvarlist_f('r_envprobe_max');
      });

      assert.deepEqual(console.prints, [`${'r_envprobe_max'.padEnd(24)} | A    L | ${'128 -> 64'.padEnd(16)} | \n`]);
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

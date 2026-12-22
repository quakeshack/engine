import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import Vector from '../../source/shared/Vector.ts';
import { Console } from '../../source/engine/common/Console.ts';
import W from '../../source/engine/common/W.ts';
import type { ConsoleCapture, ConsoleOutput } from '../../source/engine/common/Services.ts';
import { eventBus } from '../../source/engine/common/EventBus.ts';
import type { ConsoleSeverity } from '../../source/shared/EngineEvents.ts';

/**
 * Builds a console of its own with a clock and developer switch the test controls.
 * @param options What to replace.
 * @param options.realtime The time lines are stamped with.
 * @param options.developer Whether `developer` is on.
 * @returns The console.
 */
function createConsole({ realtime = 0, developer = false } = {}): Console {
  const con = new Console();

  con.Init({ clock: () => realtime, developer: () => developer });
  con.Clear();

  return con;
}

void describe('Console', () => {
  void describe('Print', () => {
    void test('appends text to the current line and advances on newline', () => {
      const con = createConsole({ realtime: 1.5 });

      con.Print('hello\n');

      assert.equal(con.text.length, 1);
      assert.equal(con.text[0].text, 'hello');
      assert.equal(con.text[0].time, 1.5);
      assert.equal(con.current, 1);
    });

    void test('handles multiple lines in a single Print call', () => {
      const con = createConsole();

      con.Print('line1\nline2\nline3\n');

      assert.deepEqual(con.text.map((line) => line.text), ['line1', 'line2', 'line3']);
      assert.equal(con.current, 3);
    });

    void test('trims buffer when it exceeds 1024 lines', () => {
      const con = createConsole();

      for (let i = 0; i < 1024; i++) {
        con.Print(`line${i}\n`);
      }

      // after crossing 1024, the buffer is sliced to the last 512
      assert.ok(con.text.length <= 512 + 1, `expected <= 513, got ${con.text.length}`);
    });

    void test('legacy color code 3 sets doNotNotify', () => {
      const con = createConsole();

      con.Print('\x03silent\n');

      assert.equal(con.text[0].doNotNotify, true);
      assert.equal(con.text[0].text, 'silent');
    });

    void test('legacy color code 2 colors the line from the palette and leaves the color handed in alone', () => {
      const con = createConsole();
      const red = new Vector(1, 0, 0);
      const saved = W.d_8to24table_u8.slice(95 * 3, 95 * 3 + 3);

      try {
        W.d_8to24table_u8.set([128, 64, 32], 95 * 3);

        con.Print('\x02title\n', red);

        assert.equal(con.text[0].text, 'title');
        assert.deepEqual([...con.text[0].color], [0.5, 0.25, 0.125]);
        // Before, the code wrote the palette color into the caller's vector.
        assert.deepEqual([...red], [1, 0, 0]);
      } finally {
        W.d_8to24table_u8.set(saved, 95 * 3);
      }
    });

    void test('a message that starts with an ordinary character keeps it', () => {
      const con = createConsole();

      con.Print('\x04x\n');

      assert.equal(con.text[0].text, '\x04x');
    });

    void test('works before it was initialized, stamping lines with time 0', () => {
      const con = new Console();

      con.Print('early\n');

      assert.equal(con.text[0].time, 0);
    });

    void test('resets the scroll position', () => {
      const con = createConsole();

      con.backscroll = 5;
      con.Print('new line\n');

      assert.equal(con.backscroll, 0);
    });
  });

  void describe('console.print-line', () => {
    /**
     * Runs a callback and records every line the console publishes meanwhile.
     * @param callback What prints.
     * @returns The published lines with their severity.
     */
    function recordPublishedLines(callback: () => void): [line: string, severity: ConsoleSeverity][] {
      const published: [line: string, severity: ConsoleSeverity][] = [];
      const unsubscribe = eventBus.subscribe('console.print-line', (line: string, severity: ConsoleSeverity) => {
        published.push([line, severity]);
      });

      try {
        callback();
      } finally {
        unsubscribe();
      }

      return published;
    }

    void test('publishes warnings and errors with their severity and everything else as info', () => {
      const con = createConsole({ developer: true });

      const published = recordPublishedLines(() => {
        con.Print('plain\n');
        con.PrintSuccess('success\n');
        con.DPrint('debug\n');
        con.PrintWarning('warning\n');
        con.PrintError('error\n');
      });

      assert.deepEqual(published, [
        ['plain', 'info'],
        ['success', 'info'],
        ['debug', 'info'],
        ['warning', 'warning'],
        ['error', 'error'],
      ]);
    });

    void test('a line written by several calls takes the most serious of them, whichever ends it', () => {
      const con = createConsole();

      const published = recordPublishedLines(() => {
        con.Print('loading map: ');
        con.PrintError('failed');
        con.Print('\n');
        con.PrintWarning('missing texture: ');
        con.Print('sky1\n');
      });

      assert.deepEqual(published, [
        ['loading map: failed', 'error'],
        ['missing texture: sky1', 'warning'],
      ]);
    });

    void test('a warning does not carry over to the next line', () => {
      const con = createConsole();

      const published = recordPublishedLines(() => {
        con.PrintWarning('first\nsecond');
        con.Print(' line\nthird\n');
      });

      assert.deepEqual(published, [
        ['first', 'warning'],
        ['second line', 'warning'],
        ['third', 'info'],
      ]);
    });
  });

  void describe('DPrint', () => {
    void test('suppresses output when developer is off', () => {
      const con = createConsole({ developer: false });

      con.DPrint('debug only\n');

      assert.equal(con.text.length, 0);
    });

    void test('prints when developer is on', () => {
      const con = createConsole({ developer: true });

      con.DPrint('debug msg\n');

      assert.equal(con.text.length, 1);
      assert.equal(con.text[0].text, 'debug msg');
    });
  });

  void describe('capture', () => {
    void test('captures printed lines between start and stop', () => {
      const con = createConsole();

      con.StartCapturing();
      con.Print('captured1\n');
      con.Print('captured2\n');

      assert.equal(con.StopCapturing(), 'captured1\ncaptured2\n');
      assert.equal(con.captureBuffer, null);
    });
  });

  void describe('Clear', () => {
    void test('resets text buffer and scroll position', () => {
      const con = createConsole();

      con.Print('something\n');
      con.backscroll = 5;
      con.Clear();

      assert.equal(con.text.length, 0);
      assert.equal(con.current, 0);
      assert.equal(con.backscroll, 0);
    });
  });

  void describe('ClearNotify', () => {
    void test('zeroes time on the last 4 lines', () => {
      const con = createConsole({ realtime: 10 });

      for (let i = 0; i < 6; i++) {
        con.Print(`line${i}\n`);
      }

      con.ClearNotify();

      // first two lines should keep their time, the last four are old
      assert.deepEqual(con.text.map((line) => line.time), [10, 10, 0, 0, 0, 0]);
    });
  });

  void describe('delegate', () => {
    interface Call { readonly method: string; readonly text?: string; readonly color?: unknown }

    /**
     * Builds a console that records what it is asked to print.
     * @returns The console and the recorded calls.
     */
    function createRecordingDelegate(): { delegate: ConsoleOutput & ConsoleCapture; calls: Call[] } {
      const calls: Call[] = [];
      const record = (method: string) => (text: string, color?: unknown) => { calls.push({ method, text, color }); };

      return {
        calls,
        delegate: {
          Print: record('Print'),
          DPrint: record('DPrint'),
          PrintWarning: record('PrintWarning'),
          PrintError: record('PrintError'),
          PrintSuccess: record('PrintSuccess'),
          StartCapturing: () => { calls.push({ method: 'StartCapturing' }); },
          StopCapturing: () => { calls.push({ method: 'StopCapturing' }); return 'captured'; },
        },
      };
    }

    void test('hands every kind of output over and keeps the text buffer empty', () => {
      const con = createConsole({ developer: true });
      const { delegate, calls } = createRecordingDelegate();

      con.useDelegate(delegate);
      con.Print('a');
      con.PrintSuccess('b');
      con.PrintWarning('c');
      con.PrintError('d');
      con.DPrint('e');

      assert.deepEqual(calls, [
        { method: 'Print', text: 'a', color: undefined },
        { method: 'PrintSuccess', text: 'b', color: undefined },
        { method: 'PrintWarning', text: 'c', color: undefined },
        { method: 'PrintError', text: 'd', color: undefined },
        { method: 'DPrint', text: 'e', color: undefined },
      ]);
      assert.equal(con.text.length, 0);
    });

    void test('hands the color of a line along, and none when there is none', () => {
      const con = createConsole();
      const { delegate, calls } = createRecordingDelegate();
      const red = new Vector(1, 0, 0);

      con.useDelegate(delegate);
      con.Print('plain');
      con.Print('red', red);

      assert.equal(calls[0].color, undefined);
      assert.equal(calls[1].color, red);
    });

    void test('lets the delegate capture', () => {
      const con = createConsole();
      const { delegate, calls } = createRecordingDelegate();

      con.useDelegate(delegate);
      con.StartCapturing();

      assert.equal(con.StopCapturing(), 'captured');
      assert.deepEqual(calls.map((call) => call.method), ['StartCapturing', 'StopCapturing']);
    });

    void test('prints to the text buffer again once the delegate is removed', () => {
      const con = createConsole();
      const { delegate } = createRecordingDelegate();

      con.useDelegate(delegate);
      con.useDelegate(null);
      con.Print('back\n');

      assert.equal(con.text[0].text, 'back');
    });
  });
});

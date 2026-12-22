import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';

import Cmd from '../../source/engine/common/Cmd.ts';
import Cvar from '../../source/engine/common/Cvar.ts';
import { eventBus } from '../../source/engine/common/EventBus.ts';
import Host from '../../source/engine/common/Host.ts';
import '../support/consoleBridge.ts';
import { withEngineMocks } from '../support/withEngineMocks.ts';

const CHEATS_DISABLED = 'Cheats are not enabled on this server.\n';

/**
 * Tells the cheat rule that a server runs which reports the given `sv_cheats`.
 * @param cheats `sv_cheats` as the server reports it.
 */
function runServerWithCheats(cheats: string): void {
  Cvar.realmState = { isServerActive: () => true, reportedCheats: () => cheats, isMapRunning: () => true };
}

/**
 * Runs a console line through the command table and collects what it prints.
 * @param line The line, as typed.
 * @returns Everything printed while it ran.
 */
function execute(line: string): string[] {
  const prints: string[] = [];

  withEngineMocks({
    Con: {
      Print(message: string) { prints.push(message); },
      PrintError(message: string) { prints.push(message); },
    },
  }, () => { void Cmd.ExecuteString(line); });

  return prints;
}

void describe('Host event bus commands', () => {
  let heard = 0;
  let unsubscribe: () => void = () => {};

  beforeEach(() => {
    Cmd.Shutdown();
    Host.InitCommands();
    heard = 0;
    // An event nothing else in this process listens to, so the only listener is the one counting.
    unsubscribe = eventBus.subscribe('host.quit-requested', () => { heard++; });
  });

  afterEach(() => {
    unsubscribe();
    Cvar.realmState = null;
    Cmd.Shutdown();
  });

  void describe('eb_publish', () => {
    // Regression: both commands ran whatever the server said about cheats.
    void test('publishes nothing while a server without cheats runs, and says so', () => {
      runServerWithCheats('0');

      assert.deepEqual(execute('eb_publish host.quit-requested'), [CHEATS_DISABLED]);
      assert.equal(heard, 0);
    });

    void test('publishes while the server allows cheats', () => {
      runServerWithCheats('1');

      assert.deepEqual(execute('eb_publish host.quit-requested'), []);
      assert.equal(heard, 1);
    });

    void test('publishes while no server runs', () => {
      assert.deepEqual(execute('eb_publish host.quit-requested'), []);
      assert.equal(heard, 1);
    });
  });

  void describe('eb_topics', () => {
    void test('lists nothing while a server without cheats runs, and says so', () => {
      runServerWithCheats('0');

      assert.deepEqual(execute('eb_topics'), [CHEATS_DISABLED]);
    });

    void test('lists the topics while the server allows cheats', () => {
      runServerWithCheats('1');

      assert.ok(execute('eb_topics').includes('host.quit-requested\n'));
    });
  });
});

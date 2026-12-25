import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';

import GameModule from '../../source/engine/common/GameModule.ts';
import CL from '../../source/engine/client/CL.ts';
import { clientRuntimeState, clientStaticState } from '../../source/engine/client/ClientState.ts';
import Draw from '../../source/engine/client/Draw.ts';
import type { ClientEngineAPI, LoadingProgress } from '../../source/shared/GameInterfaces.ts';
import { patchMembers } from '../support/clientState.ts';
import { createGameModuleStub } from '../support/fixtures.ts';

void describe('CL.Draw', () => {
  let restores: Array<() => void> = [];
  let calls: string[] = [];
  let progresses: Array<LoadingProgress | null> = [];

  /**
   * Installs a game module and what the client is doing. There is no game instance, as before the server has answered.
   * @param options What `DrawLoading` of the game returns, `null` for a game without one, and the state of the client.
   */
  function install({ handled, connecting, changelevel }: { readonly handled: boolean | null; readonly connecting: LoadingProgress | null; readonly changelevel: boolean }): void {
    const drawLoading = {
      DrawLoading: (_engineAPI: ClientEngineAPI, progress: LoadingProgress | null): boolean => {
        calls.push('game');
        progresses.push(progress);
        return handled === true;
      },
    };

    restores.push(
      patchMembers(GameModule, { active: createGameModuleStub({ ClientGameAPI: handled === null ? {} : drawLoading }) }),
      patchMembers(clientRuntimeState, { gameAPI: null }),
      patchMembers(clientStaticState, { connecting, changelevel }),
    );
  }

  beforeEach(() => {
    calls = [];
    progresses = [];
    restores = [
      patchMembers(Draw, {
        BlackScreen: (): void => { calls.push('black'); },
        String: (): number => { calls.push('engine'); return 0; },
        StringWhite: (): number => { calls.push('engine'); return 0; },
      }),
    ];
  });

  afterEach(() => {
    for (const restore of restores.reverse()) {
      restore();
    }
  });

  void test('lets the game draw the loading screen before there is a game instance, and adds nothing to it', () => {
    const connecting = { percentage: 5, message: 'Spawning server' };
    install({ handled: true, connecting, changelevel: true });

    CL.Draw();

    assert.deepEqual(calls, ['black', 'game']);
    assert.deepEqual(progresses, [connecting]);
  });

  void test('tells the game when a level change has no progress yet', () => {
    install({ handled: true, connecting: null, changelevel: true });

    CL.Draw();

    assert.deepEqual(progresses, [null]);
  });

  void test('draws its own progress over a game that did not show it, and for a game without a loading screen', () => {
    const connecting = { percentage: 5, message: 'Spawning server' };

    install({ handled: false, connecting, changelevel: false });
    CL.Draw();
    assert.deepEqual(calls, ['black', 'game', 'engine', 'engine']);

    calls = [];
    install({ handled: null, connecting, changelevel: false });
    CL.Draw();
    assert.deepEqual(calls, ['black', 'engine', 'engine']);
  });

  void test('draws nothing while nothing is loading', () => {
    install({ handled: true, connecting: null, changelevel: false });

    CL.Draw();

    assert.deepEqual(calls, []);
  });
});

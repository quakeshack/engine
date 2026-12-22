import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { createClientEngineApi } from '../support/clientEngineApi.ts';
import { clientConnectionState } from '../../source/engine/common/Def.ts';
import { intermissionMode } from '../../source/shared/Defs.ts';
import { clientRuntimeState } from '../../source/engine/client/ClientState.ts';
import Viewport from '../../source/engine/client/view/Viewport.ts';
import { withEngineMocks } from '../support/withEngineMocks.ts';

const engineApi = createClientEngineApi();

/**
 * Installs a minimal `CL` registry stub, with a server controller, for the duration of the callback.
 * @param options registry overrides
 * @param callback test callback
 */
function withMockConnectionState({ state = clientConnectionState.disconnected, serverActive = false }, callback: () => void) {
  withEngineMocks({ CL: { cls: { state }, serverController: { state: { active: serverActive } } } }, callback);
}

void describe('ClientEngineAPI.Session.connected', () => {
  void test('is true while fully connected', () => {
    withMockConnectionState({ state: clientConnectionState.connected }, () => {
      assert.equal(engineApi.Session.connected, true);
    });
  });

  void test('is false while disconnected', () => {
    withMockConnectionState({ state: clientConnectionState.disconnected }, () => {
      assert.equal(engineApi.Session.connected, false);
    });
  });
});

void describe('ClientEngineAPI.Session.hosting', () => {
  void test('is true while hosting a local (listen) server', () => {
    withMockConnectionState({ serverActive: true }, () => {
      assert.equal(engineApi.Session.hosting, true);
    });
  });

  void test('is false otherwise', () => {
    withMockConnectionState({ serverActive: false }, () => {
      assert.equal(engineApi.Session.hosting, false);
    });
  });
});

void describe('ClientEngineAPI.Time', () => {
  // Every client entity lifetime counts in Time.local and every HUD timer of the server in Time.game: a getter that
  // read the wrong clock would compile and only show as effects that never end or timers that run off.
  void test('local, game and frame read the client clock, the server time of the newest message and the frame time', () => {
    withEngineMocks({ CL: { state: { time: 12.5, clientMessages: { mtime: [7.25, 7.0] } } }, Host: { frametime: 0.016 } }, () => {
      assert.equal(engineApi.Time.local, 12.5);
      assert.equal(engineApi.Time.game, 7.25);
      assert.equal(engineApi.Time.frame, 0.016);
    });
  });
});

void describe('ClientEngineAPI.Session.SetIntermission', () => {
  void test('a game\'s own intermission is reported as the mode it set, and ending it reports none', () => {
    try {
      engineApi.Session.SetIntermission(intermissionMode.MAP_EXIT);
      assert.equal(engineApi.Session.intermission, intermissionMode.MAP_EXIT);

      engineApi.Session.SetIntermission(intermissionMode.NONE);
      assert.equal(engineApi.Session.intermission, intermissionMode.NONE);
    } finally {
      clientRuntimeState.intermission = intermissionMode.NONE;
    }
  });

  // An intermission takes the whole screen (Viewport.Recalculate), which only happens when the viewport is
  // calculated again; the old `CL.intermission = true` setter did not ask for it.
  void test('asks for the view rectangle to be calculated again, as the server\'s intermission does', () => {
    const previous = Viewport.invalidated;

    try {
      Viewport.invalidated = false;
      engineApi.Session.SetIntermission(intermissionMode.MAP_EXIT);

      assert.equal(Viewport.invalidated, true);
    } finally {
      clientRuntimeState.intermission = intermissionMode.NONE;
      Viewport.invalidated = previous;
    }
  });
});

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import Host from '../../source/engine/common/Host.ts';
import { eventBus } from '../../source/engine/common/EventBus.ts';
import '../support/consoleBridge.ts';
import ClientHost from '../../source/engine/client/ClientHost.ts';
import type { HostAlertEvent } from '../../source/shared/GameInterfaces.ts';
import type ServerHost from '../../source/engine/server/ServerHost.ts';
import { withEngineMocks } from '../support/withEngineMocks.ts';
import { HostError } from '../../source/engine/common/Errors.ts';

/**
 * Installs the minimal registry ClientHost.EndGame/Host.HandleCrash need to reach their `host.alert`
 * publish, recording rather than performing the connection-state side effects
 * (CL.Disconnect/Host.ShutdownServer) they trigger along the way.
 * @param options registry overrides
 * @param callback test callback
 */
function withMockHostAlertRegistry({ demonum = -1, demoplayback = false, serverActive = false }: { demonum?: number; demoplayback?: boolean; serverActive?: boolean }, callback: (recorded: { prints: string[]; disconnected: () => boolean }) => void): void {
  const previousServerHost = Host.serverHost;
  const previousRecovery = Host.recoverFromError;

  const prints: string[] = [];
  let disconnected = false;
  const shutdowns: boolean[] = [];

  // What the page installs when it boots: an error leaves the game and stops the local server.
  Host.recoverFromError = () => { ClientHost.RecoverFromError(); };
  // Only the shutdown of the server host is called.
  Host.serverHost = { ShutdownServer() { shutdowns.push(serverActive); } } as unknown as ServerHost;

  try {
    withEngineMocks({
      CL: {
        cls: { demonum, demoplayback },
        NextDemo() { throw new Error('NextDemo should not be reached in these tests'); },
        Disconnect() { disconnected = true; },
      },
      Con: {
        PrintSuccess(message: string) { prints.push(message); },
        PrintError(message: string) { prints.push(message); },
      },
      SCR: { EndLoadingPlaque() {} },
    }, () => { callback({ prints, disconnected: () => disconnected }); });
  } finally {
    Host.recoverFromError = previousRecovery;
    Host.serverHost = previousServerHost;
  }
}

void describe('ClientHost.EndGame', () => {
  void test('publishes host.alert with info severity and still prints to the console', () => {
    withMockHostAlertRegistry({}, ({ prints, disconnected }) => {
      const events: HostAlertEvent[] = [];
      const unsubscribe = eventBus.subscribe('host.alert', (event) => events.push(event));

      try {
        ClientHost.EndGame('level complete');

        assert.deepEqual(events, [{ title: 'Host.EndGame', message: 'level complete', severity: 'info' }]);
        assert.deepEqual(prints, ['Host.EndGame: level complete\n']);
        assert.equal(disconnected(), true);
      } finally {
        unsubscribe();
      }
    });
  });

  void test('still prints to the console when nothing is subscribed to host.alert', () => {
    withMockHostAlertRegistry({}, ({ prints }) => {
      assert.doesNotThrow(() => { ClientHost.EndGame('level complete'); });
      assert.deepEqual(prints, ['Host.EndGame: level complete\n']);
    });
  });

  // Regression: the disconnect a demo recording ends with reached the player as an alert page, as if a server had
  // dropped them.
  void test('ends a demo quietly: disconnects and publishes no host.alert', () => {
    withMockHostAlertRegistry({ demoplayback: true }, ({ disconnected }) => {
      const events: HostAlertEvent[] = [];
      const unsubscribe = eventBus.subscribe('host.alert', (event) => events.push(event));

      try {
        ClientHost.EndGame('Server disconnected: ClientDemos.stopRecording: stopping demo recording');

        assert.deepEqual(events, []);
        assert.equal(disconnected(), true);
      } finally {
        unsubscribe();
      }
    });
  });
});

void describe('Host.HandleCrash with a HostError', () => {
  void test('publishes host.alert with error severity and still prints to the console', () => {
    withMockHostAlertRegistry({}, ({ prints, disconnected }) => {
      const events: HostAlertEvent[] = [];
      const unsubscribe = eventBus.subscribe('host.alert', (event) => events.push(event));

      try {
        Host.HandleCrash(new HostError('out of memory'));

        assert.deepEqual(events, [{ title: 'Host Error', message: 'out of memory', severity: 'error' }]);
        assert.deepEqual(prints, ['Host Error: out of memory\n']);
        assert.equal(disconnected(), true);
      } finally {
        unsubscribe();
      }
    });
  });

  void test('still prints to the console when nothing is subscribed to host.alert', () => {
    withMockHostAlertRegistry({}, ({ prints }) => {
      assert.doesNotThrow(() => { Host.HandleCrash(new HostError('out of memory')); });
      assert.deepEqual(prints, ['Host Error: out of memory\n']);
    });
  });

  void test('recovers without crashing: no host.crash, no quit', () => {
    withMockHostAlertRegistry({}, () => {
      const previousQuit = Host.quit;
      const crashes: unknown[] = [];
      let quits = 0;
      const unsubscribe = eventBus.subscribe('host.crash', (error) => crashes.push(error));
      Host.quit = () => { quits++; };

      try {
        Host.HandleCrash(new HostError('out of memory'));

        assert.deepEqual(crashes, []);
        assert.equal(quits, 0);
        assert.equal(Host.crashing, false);
      } finally {
        Host.quit = previousQuit;
        unsubscribe();
      }
    });
  });
});

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import Host from '../../source/engine/common/Host.ts';
import { eventBus } from '../../source/engine/common/EventBus.ts';
import { HostError } from '../../source/engine/common/Errors.ts';
import '../support/consoleBridge.ts';
import type { HostAlertEvent } from '../../source/shared/GameInterfaces.ts';
import { engineMocks } from '../support/engineMocks.ts';
import { installPageServices } from '../../source/engine/client/PageServices.ts';
import type COM from '../../source/engine/common/Com.ts';

// A crash leaves `Host.crashing` set for the rest of the process, so this file has a test of its own: node runs each
// test file in a process of its own.
void describe('Host.HandleCrash when the recovery from a HostError fails', () => {
  void test('crashes instead of throwing, and the next HostError is recovered from again', () => {
    const previousRecovery = Host.recoverFromError;
    const previousQuit = Host.quit;
    const failure = new Error('the server would not shut down');
    const crashes: unknown[] = [];
    const alerts: HostAlertEvent[] = [];
    const prints: string[] = [];
    let quits = 0;

    const unsubscribeCrash = eventBus.subscribe('host.crash', (error) => crashes.push(error));
    const unsubscribeAlert = eventBus.subscribe('host.alert', (event) => alerts.push(event));
    Host.quit = () => { quits++; };

    // The page's own crash handler (client/Sys.ts) shows the error on the page and stops the file system.
    const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
    Object.defineProperty(globalThis, 'document', { value: { getElementById: () => null }, configurable: true });
    const restorePageServices = installPageServices({ com: { Shutdown() {} } as unknown as COM });

    try {
      engineMocks.Con = { PrintError(message: string) { prints.push(message); } };
      {
        Host.recoverFromError = () => { throw failure; };

        assert.doesNotThrow(() => { Host.HandleCrash(new HostError('map not found')); });

        assert.deepEqual(crashes, [failure]);
        assert.equal(quits, 1);
        assert.equal(Host.crashing, true);
        assert.deepEqual(alerts, []);
        assert.deepEqual(prints, ['Host Error: map not found\n', 'Error: the server would not shut down\n']);

        // The failed recovery must not leave the host believing it is still recovering.
        Host.recoverFromError = () => {};

        Host.HandleCrash(new HostError('bad server message'));

        assert.deepEqual(alerts, [{ title: 'Host Error', message: 'bad server message', severity: 'error' }]);
        assert.equal(crashes.length, 1);
      }
    } finally {
      delete engineMocks.Con;
      restorePageServices();
      if (previousDocument === undefined) {
        Reflect.deleteProperty(globalThis, 'document');
      } else {
        Object.defineProperty(globalThis, 'document', previousDocument);
      }
      Host.recoverFromError = previousRecovery;
      Host.quit = previousQuit;
      unsubscribeCrash();
      unsubscribeAlert();
    }
  });
});

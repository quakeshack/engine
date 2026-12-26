import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import * as Def from '../../source/engine/common/Def.ts';
import * as Protocol from '../../source/engine/network/Protocol.ts';
import { SzBuffer } from '../../source/engine/network/MSG.ts';
import CL from '../../source/engine/client/CL.ts';
import ClientConnection from '../../source/engine/client/ClientConnection.ts';
import ClientDemos from '../../source/engine/client/ClientDemos.ts';
import { clientRuntimeState, clientStaticState } from '../../source/engine/client/ClientState.ts';
import { eventBus } from '../../source/engine/common/EventBus.ts';
import Host from '../../source/engine/common/Host.ts';
import '../support/consoleBridge.ts';
import { runConsoleCommand } from '../support/consoleCommands.ts';
import { engineMocks } from '../support/engineMocks.ts';
import { withEngineMocks } from '../support/withEngineMocks.ts';

/**
 * Builds a synthetic current-format demo file.
 * @param payload Demo message payload.
 * @param count How many times the file has the message.
 * @returns Encoded demo file bytes.
 */
function createDemoFile(payload: Uint8Array, count = 1): ArrayBuffer {
  const trackString = '0\n';
  const messageLength = 16 + payload.length;
  const demoFile = new ArrayBuffer(trackString.length + messageLength * count);
  const bytes = new Uint8Array(demoFile);

  for (let index = 0; index < trackString.length; index++) {
    bytes[index] = trackString.charCodeAt(index);
  }

  for (let message = 0; message < count; message++) {
    const offset = trackString.length + messageLength * message;
    const view = new DataView(demoFile, offset, 16);

    view.setUint32(0, payload.length, true);
    view.setFloat32(4, 1.0, true);
    view.setFloat32(8, 2.0, true);
    view.setFloat32(12, 3.0, true);

    bytes.set(payload, offset + 16);
  }

  return demoFile;
}

/** The engine parts the demo subsystem and the connection it disconnects read, as the tests mock them. */
interface MockClientRegistry {
  CL: object;
  COM: object;
  Con: object;
  Host: object;
  M: object;
  Mod: object;
  NET: { message: SzBuffer };
  S: object;
}

/**
 * Builds the registry surface needed by ClientDemos. A disconnect runs a real connection, so it tears the client down
 * the way it does in the game.
 * @param clientDemos Demo subsystem under test.
 * @param demoFile Demo file returned by COM.LoadFile, whatever the name.
 * @param loads Receives the name of every file COM.LoadFile is asked for.
 * @returns Mocked registry values.
 */
function createMockClientRegistry(clientDemos: ClientDemos, demoFile: ArrayBuffer, loads: string[] = []): MockClientRegistry {
  const connection = new ClientConnection({ clientDemos });

  return {
    CL: {
      cls: clientStaticState,
      state: clientRuntimeState,
      Disconnect() {
        connection.disconnect();
      },
    },
    COM: {
      DefaultExtension(name: string, extension: string) {
        return name.endsWith(extension) ? name : `${name}${extension}`;
      },
      LoadFile(name: string) {
        loads.push(name);
        return Promise.resolve(demoFile);
      },
      WriteFile() {
        return Promise.resolve(true);
      },
    },
    Con: {
      DPrint() {},
      Print() {},
      PrintError() {},
      PrintSuccess() {},
    },
    Host: {
      framecount: 0,
      realtime: 0,
    },
    // The menu comes back when the client disconnects; these tests are about the demo, so it does nothing.
    M: { Menu_Main_f() {}, ReturnToGame() {} },
    Mod: { ClearAll() {} },
    NET: {
      message: new SzBuffer(8192, 'NET.message'),
    },
    S: { StopAllSounds() {} },
  };
}

/**
 * Runs a callback with a mocked registry and restores the previous values.
 * @param mockedRegistry Registry replacements.
 * @param callback Test body.
 * @returns Callback result.
 */
function withMockClientRegistry(mockedRegistry: ReturnType<typeof createMockClientRegistry>, callback: () => Promise<void> | void): Promise<void> | void {
  const { CL: mockedCL, COM, Con, Host, M, Mod, NET, S } = mockedRegistry;

  return withEngineMocks({ CL: mockedCL, COM, Con, Host, M, Mod, NET, S }, callback);
}

/** What a test sees of the teardown of the client: the client game shut down, and the client gone. */
interface TeardownRecord {
  /** One entry per `shutdown()` of the client game. */
  shutdowns: string[];
  /** How often `client.disconnected` was published, which is what brings the menu back. */
  disconnected: number;
}

/**
 * Gives the client an initialized game instance that records its shutdown, as the server data of a demo builds one
 * and the end of its precache initializes, and counts the disconnects, for as long as the callback runs.
 * @param callback Test body, given the record.
 * @returns Settles when the callback did.
 */
async function recordingTeardown(callback: (record: TeardownRecord) => Promise<void> | void): Promise<void> {
  const record: TeardownRecord = { shutdowns: [], disconnected: 0 };
  const unsubscribe = eventBus.subscribe('client.disconnected', () => { record.disconnected++; });

  // The connection only shuts the game down.
  clientRuntimeState.gameAPI = { shutdown() { record.shutdowns.push('shutdown'); } } as unknown as typeof clientRuntimeState.gameAPI;
  clientRuntimeState.gameInitialized = true;

  try {
    await callback(record);
  } finally {
    unsubscribe();
  }
}

/**
 * Waits for the asynchronous load of a demo file to finish.
 * @returns Resolves on the next turn of the event loop.
 */
function nextTurn(): Promise<void> {
  return new Promise((resolve) => { setImmediate(resolve); });
}

/**
 * Resets the shared client demo state between tests.
 */
function resetClientDemoState() {
  clientRuntimeState.clear();
  clientStaticState.clear();
  clientStaticState.state = Def.clientConnectionState.disconnected;
  clientStaticState.signon = 0;
}

void describe('ClientDemos', () => {
  // Regression: the buffer grew by one step of 16384 bytes, whatever the message needed.
  void test('records a message that needs more than one growth step of the buffer', () => {
    resetClientDemoState();

    const clientDemos = new ClientDemos();
    clientStaticState.bindClientDemos(clientDemos);
    const mockedRegistry = createMockClientRegistry(clientDemos, new ArrayBuffer(0));
    const payload = new Uint8Array(50000).fill(0xab);
    mockedRegistry.NET.message = new SzBuffer(65536, 'NET.message');

    void withMockClientRegistry(mockedRegistry, () => {
      clientDemos.startRecording('big', 0);
      const start = clientDemos.demoofs;

      mockedRegistry.NET.message.write(payload, payload.length);
      clientDemos.writeDemoMessage();

      assert.equal(clientDemos.demoofs, start + 16 + payload.length);
      assert.deepEqual(new Uint8Array(clientDemos.demofile!, start + 16, payload.length), payload);
    });

    resetClientDemoState();
  });

  void test('plays back a current-format demo message and stops at EOF', async () => {
    resetClientDemoState();

    const clientDemos = new ClientDemos();
    clientStaticState.bindClientDemos(clientDemos);
    // a single demo, no demo loop
    clientDemos.demonum = -1;
    const demoFile = createDemoFile(new Uint8Array([Protocol.svc.nop]));

    await withMockClientRegistry(createMockClientRegistry(clientDemos, demoFile), async () => {
      await clientDemos.startPlayback('smoke');

      assert.equal(clientDemos.demoplayback, true);
      assert.equal(clientStaticState.state, Def.clientConnectionState.connected);
      assert.equal(clientDemos.getMessage(), 1);
      assert.equal((engineMocks.NET as MockClientRegistry['NET']).message.cursize, 1);
      assert.equal(new Uint8Array((engineMocks.NET as MockClientRegistry['NET']).message.data, 0, 1)[0], Protocol.svc.nop);
      assert.deepEqual(Array.from(clientRuntimeState.viewangles), [1, 2, 3]);

      assert.equal(clientDemos.getMessage(), 0);
      assert.equal(clientDemos.demoplayback, false);
      assert.equal(clientStaticState.state, Def.clientConnectionState.disconnected);
    });

    resetClientDemoState();
  });

  // Regression: at the end of its file a demo only stopped playing. The client game of the demo stayed, with its world
  // and sounds, and the menu did not come back.
  void describe('at the end of the demo file', () => {
    void test('disconnects the client when no demo loop runs', async () => {
      resetClientDemoState();

      const clientDemos = new ClientDemos();
      clientStaticState.bindClientDemos(clientDemos);
      clientDemos.demonum = -1;

      await withMockClientRegistry(createMockClientRegistry(clientDemos, createDemoFile(new Uint8Array([Protocol.svc.nop]))), async () => {
        await clientDemos.startPlayback('single');

        await recordingTeardown((record) => {
          assert.equal(clientDemos.getMessage(), 1);
          assert.equal(clientDemos.getMessage(), 0);

          assert.deepEqual(record, { shutdowns: ['shutdown'], disconnected: 1 });
          assert.equal(clientRuntimeState.gameAPI, null);
          assert.equal(clientDemos.demoplayback, false);
        });
      });

      resetClientDemoState();
    });

    void test('goes on with the next demo of a demo loop, without disconnecting in between', async () => {
      resetClientDemoState();

      const clientDemos = new ClientDemos();
      clientStaticState.bindClientDemos(clientDemos);
      const loads: string[] = [];

      await withMockClientRegistry(createMockClientRegistry(clientDemos, createDemoFile(new Uint8Array([Protocol.svc.nop])), loads), async () => {
        clientDemos.startDemos(['first', 'second']);
        await nextTurn();

        // a disconnect between two demos would bring the menu up over the loop; the server data of the next demo
        // replaces the client game instead
        await recordingTeardown(async (record) => {
          assert.equal(clientDemos.getMessage(), 1);
          assert.equal(clientDemos.getMessage(), 0);
          await nextTurn();

          assert.deepEqual(loads, ['first.dem', 'second.dem']);
          assert.equal(clientDemos.demoplayback, true);
          assert.deepEqual(record, { shutdowns: [], disconnected: 0 });
        });
      });

      resetClientDemoState();
    });
  });

  // Regression: the signon of the first demo was still there when the second began, so its clock started at the time the
  // first had reached, and everything in it was overdue: a demo of 8 seconds was over in one.
  void test('every demo of a loop plays by its own clock', async () => {
    resetClientDemoState();

    const clientDemos = new ClientDemos();
    clientStaticState.bindClientDemos(clientDemos);
    const { mtime } = clientRuntimeState.clientMessages;

    /** Reads a message with the server time in it, as the parser does. */
    const readMessage = (time: number): void => {
      assert.equal(clientDemos.getMessage(), 1);
      mtime[0] = time;
    };

    await withMockClientRegistry(createMockClientRegistry(clientDemos, createDemoFile(new Uint8Array([Protocol.svc.nop]), 4)), async () => {
      clientDemos.startDemos(['first', 'second']);
      await nextTurn();

      readMessage(1.0);
      clientStaticState.signon = 4;
      Host.realtime = 100;
      assert.equal(clientDemos.getMessage(), 0, 'the clock starts with the first demo');
      Host.realtime = 200;

      for (const time of [50.0, 51.0, 52.0]) {
        readMessage(time);
      }

      assert.equal(clientDemos.getMessage(), 0, 'the file has ended');
      await nextTurn();
      assert.equal(clientDemos.demoplayback, true);

      readMessage(1.0);
      clientStaticState.signon = 4;
      assert.equal(clientDemos.getMessage(), 0, 'the clock starts again with the second demo');
      Host.realtime = 200.1;
      readMessage(1.2);
      assert.equal(clientDemos.getMessage(), 0, 'the next message is not due yet');
      Host.realtime = 200.3;
      readMessage(1.4);
    });

    resetClientDemoState();
  });

  void describe('stopdemo', () => {
    // Regression: it only stopped playing, like the end of the file did.
    void test('disconnects the client, which shuts the client game of the demo down', async () => {
      resetClientDemoState();

      const clientDemos = new ClientDemos();
      clientStaticState.bindClientDemos(clientDemos);

      await withMockClientRegistry(createMockClientRegistry(clientDemos, createDemoFile(new Uint8Array([Protocol.svc.nop]))), async () => {
        await clientDemos.startPlayback('stopped');

        await recordingTeardown(async (record) => {
          await runConsoleCommand(CL.StopDemo_f, { client: null });

          assert.deepEqual(record, { shutdowns: ['shutdown'], disconnected: 1 });
          assert.equal(clientDemos.demoplayback, false);
        });
      });

      resetClientDemoState();
    });
  });
});

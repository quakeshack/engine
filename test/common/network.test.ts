import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import Cvar from '../../source/engine/common/Cvar.ts';
import type { DriverRegistry } from '../../source/engine/network/DriverRegistry.ts';
import { SzBuffer } from '../../source/engine/network/MSG.ts';
import { BaseDriver, LoopDriver, QSocket } from '../../source/engine/network/NetworkDrivers.ts';

import { createTestNetwork } from '../support/fixtures.ts';

class FakeDriver extends BaseDriver {
  listenCalls: boolean[] = [];
  listenAddress: string | null = null;

  constructor(net = createTestNetwork()) {
    super('fake', net);
    this.initialized = true;
  }

  override Listen(shouldListen: boolean): void {
    this.listenCalls.push(shouldListen);
  }

  override GetListenAddress(): string | null {
    return this.listenAddress;
  }
}

/**
 * Sends messages over the loopback with a given `net_fakeloss`, and counts what the other end gets.
 * @param fakeloss The value of the variable.
 * @param rolls What `Math.random` returns, one per unreliable message.
 * @param reliable Whether to send reliable messages.
 * @returns What each send returned, and which messages arrived, by their number.
 */
function sendWithFakeloss(fakeloss: number, rolls: readonly number[], reliable = false): { results: number[]; arrived: number[] } {
  const net = createTestNetwork({ createDrivers: (owner) => [['loopback', new LoopDriver(owner)]] });

  net.Init();
  net.fakeloss.set(fakeloss);

  const serverSock = net.Connect('local')!;
  const clientSock = net.CheckNewConnections()!;
  const results: number[] = [];
  const arrived: number[] = [];
  const random = Math.random;

  try {
    for (const [number, roll] of rolls.entries()) {
      const message = new SzBuffer(4, 'numbered message');

      message.writeByte(number);
      Math.random = (): number => roll;
      results.push(reliable ? net.SendMessage(clientSock, message) : net.SendUnreliableMessage(clientSock, message));

      if (net.GetMessage(serverSock) > 0) {
        net.message.beginReading();
        arrived.push(net.message.readByte());
      }
    }
  } finally {
    Math.random = random;
    Cvar.Shutdown();
  }

  return { results, arrived };
}

void describe('NET', () => {
  void test('reuses disconnected socket slots', () => {
    const net = createTestNetwork();
    const driver = new FakeDriver(net);

    net.time = 123;
    net.activeSockets = [];

    const first = net.NewQSocket(driver);

    first.state = QSocket.STATE_DISCONNECTED;

    const second = net.NewQSocket(driver);

    assert.notEqual(second, first);
    assert.equal(net.activeSockets[0], second);
    assert.equal(net.activeSockets.length, 1);
    assert.equal(second.connecttime, 123);
  });

  void test('listens only on eligible initialized drivers', () => {
    const net = createTestNetwork();
    const listeningDriver = new FakeDriver(net);
    const skippedDriver = new FakeDriver(net);
    skippedDriver.ShouldListen = () => false;

    // Only the list of initialized drivers is asked for.
    net.driverRegistry = {
      getInitializedDrivers() {
        return [listeningDriver, skippedDriver];
      },
    } as unknown as DriverRegistry;

    net.Listen_f(1);

    assert.equal(net.listening, true);
    assert.deepEqual(listeningDriver.listenCalls, [true]);
    assert.deepEqual(skippedDriver.listenCalls, []);
  });

  void test('returns the first active listen address', () => {
    const net = createTestNetwork();
    const firstDriver = new FakeDriver(net);
    const secondDriver = new FakeDriver(net);
    secondDriver.listenAddress = 'ws://127.0.0.1:26000';

    // Only the list of initialized drivers is asked for.
    net.driverRegistry = {
      getInitializedDrivers() {
        return [firstDriver, secondDriver];
      },
    } as unknown as DriverRegistry;

    assert.equal(net.GetListenAddress(), 'ws://127.0.0.1:26000');
  });

  void test('keeps its sockets and clock apart from another network layer', () => {
    const first = createTestNetwork();
    const second = createTestNetwork();

    first.NewQSocket(new FakeDriver(first));

    assert.equal(first.activeSockets.length, 1);
    assert.equal(second.activeSockets.length, 0);
  });

  void describe('net_fakeloss', () => {
    void test('loses its share of the unreliable messages, and the sender does not notice', () => {
      const { results, arrived } = sendWithFakeloss(0.2, [0.0, 0.19, 0.2, 0.99]);

      assert.deepEqual(arrived, [2, 3]);
      assert.deepEqual(results, [1, 1, 1, 1]); // -1 would drop the client
    });

    void test('loses nothing at 0 and everything at 1', () => {
      assert.deepEqual(sendWithFakeloss(0, [0.0]).arrived, [0]);
      assert.deepEqual(sendWithFakeloss(1, [0.999]).arrived, []);
    });

    void test('leaves reliable messages alone', () => {
      assert.deepEqual(sendWithFakeloss(1, [0.0], true).arrived, [0]);
    });

    void test('does not hide a connection that is gone', () => {
      const net = createTestNetwork({ createDrivers: (owner) => [['loopback', new LoopDriver(owner)]] });

      net.Init();
      net.fakeloss.set(1);

      const socket = net.Connect('local')!;

      socket.state = QSocket.STATE_DISCONNECTED;

      try {
        assert.equal(net.SendUnreliableMessage(socket, new SzBuffer(4, 'message')), -1);
        assert.equal(net.SendUnreliableMessage(null, new SzBuffer(4, 'message')), -1);
      } finally {
        Cvar.Shutdown();
      }
    });
  });
});

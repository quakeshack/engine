import assert from 'node:assert/strict';
import { describe, mock, test } from 'node:test';

import { createTestNetwork } from '../support/fixtures.ts';
import { createCvarStub } from '../support/cvarStub.ts';
import { pendingTimers } from '../support/timers.ts';
import { ABSENT, installGlobals } from '../support/globals.ts';
import { SzBuffer } from '../../source/engine/network/MSG.ts';
import NET from '../../source/engine/network/Network.ts';
import { HostError } from '../../source/engine/common/Errors.ts';
import { ServerMessages } from '../../source/engine/server/ServerMessages.ts';
import type { URLs } from '../../source/engine/build-config';
import { BaseDriver, LoopDriver, QSocket, WebRTCDriver, WebSocketDriver } from '../../source/engine/network/NetworkDrivers.ts';

class RecordingDriver extends BaseDriver {
  calls: Array<[string, QSocket, number?]> = [];

  constructor(net = createTestNetwork()) {
    super('recording', net);
    this.initialized = true;
  }

  override GetMessage(qsocket: QSocket): number {
    this.calls.push(['GetMessage', qsocket]);
    return 7;
  }

  override SendMessage(qsocket: QSocket, data: SzBuffer): number {
    this.calls.push(['SendMessage', qsocket, data.cursize]);
    return 1;
  }

  override SendUnreliableMessage(qsocket: QSocket, data: SzBuffer): number {
    this.calls.push(['SendUnreliableMessage', qsocket, data.cursize]);
    return 1;
  }

  override CanSendMessage(qsocket: QSocket): boolean {
    this.calls.push(['CanSendMessage', qsocket]);
    return true;
  }

  override Close(qsocket: QSocket): void {
    this.calls.push(['Close', qsocket]);
    super.Close(qsocket);
  }
}

/** The size of `ServerClient.message`, the largest reliable message a server sends a client. */
const RELIABLE_MESSAGE_SIZE = 16000;

/**
 * Connects the two ends of a loopback, with a receiving message buffer as large as the engine's.
 * @returns Both sockets and the network whose `message` a read fills.
 */
function createLoopPair(): { serverSock: QSocket; clientSock: QSocket; net: ReturnType<typeof createTestNetwork> } {
  const net = createTestNetwork();
  net.message = new SzBuffer(1048576, 'net message');
  const driver = new LoopDriver(net);
  const serverSock = driver.Connect('local')!;
  const clientSock = driver.CheckNewConnections()!;

  return { serverSock, clientSock, net };
}

/**
 * Builds a message of the given size.
 * @param size Bytes the message holds.
 * @param marker Value of its first and last byte.
 * @returns The full message.
 */
function filledMessage(size: number, marker: number): SzBuffer {
  const message = new SzBuffer(size, `message of ${size} bytes`);
  const bytes = new Uint8Array(message.data);

  message.cursize = size;
  bytes[0] = marker;
  bytes[size - 1] = marker;

  return message;
}

void describe('NetworkDrivers', () => {
  void test('QSocket delegates to its driver', () => {
    const driver = new RecordingDriver();
    const sock = new QSocket(driver, 5);
    const message = new SzBuffer(16, 'socket-delegation');

    sock.state = QSocket.STATE_CONNECTED;
    message.writeByte(42);

    assert.equal(sock.GetMessage(), 7);
    assert.equal(sock.SendMessage(message), 1);
    assert.equal(sock.SendUnreliableMessage(message), 1);
    assert.equal(sock.CanSendMessage(), true);

    sock.Close();

    assert.equal(sock.state, QSocket.STATE_DISCONNECTED);
    assert.deepEqual(driver.calls.map(([name]) => name), [
      'GetMessage',
      'SendMessage',
      'SendUnreliableMessage',
      'CanSendMessage',
      'Close',
    ]);
  });

  void test('LoopDriver round-trips a reliable local message', () => {
    const net = createTestNetwork();
    const driver = new LoopDriver(net);
    const serverSock = driver.Connect('local');
    const clientSock = driver.CheckNewConnections();

    assert.ok(serverSock instanceof QSocket);
    assert.ok(clientSock instanceof QSocket);

    const payload = new SzBuffer(16, 'loop-message');
    payload.writeByte(99);

    assert.equal(serverSock.SendMessage(payload), 1);
    assert.equal(serverSock.CanSendMessage(), false);
    assert.equal(clientSock.GetMessage(), 1);
    assert.equal(new Uint8Array(net.message.data)[0], 99);
    assert.equal(serverSock.CanSendMessage(), true);
    assert.equal(clientSock.transportState?.kind, 'loopback');
    assert.equal(clientSock.transportState?.peer, serverSock);
  });

  // Before, the second datagram threw HostError, which ended the game in a frame whose entities filled the datagram.
  void test('LoopDriver drops an unreliable message the receive buffer has no room for, and carries the next one', () => {
    const net = createTestNetwork();
    net.message = new SzBuffer(65536, 'net message with room for a datagram');
    const driver = new LoopDriver(net);
    const serverSock = driver.Connect('local')!;
    const clientSock = driver.CheckNewConnections()!;
    // Two of these are more than the receive buffer holds of unreliable messages.
    const large = new SzBuffer(40000, 'large datagram');
    const small = new SzBuffer(16, 'small datagram');

    large.cursize = large.maxsize;
    new Uint8Array(large.data)[0] = 1;
    small.writeByte(2);

    assert.equal(serverSock.SendUnreliableMessage(large), 1);
    assert.equal(serverSock.SendUnreliableMessage(large), 1);
    assert.equal(clientSock.GetMessage(), 2);
    assert.equal(net.message.cursize, 40000);
    assert.equal(clientSock.GetMessage(), 0, 'the second one was dropped');

    assert.equal(serverSock.SendUnreliableMessage(small), 1);
    assert.equal(clientSock.GetMessage(), 2);
    assert.equal(new Uint8Array(net.message.data)[0], 2);
  });

  // Before, the receive buffer held 64 KiB, three bytes of them the header: the largest datagram was dropped unseen.
  void test('LoopDriver carries a datagram of the largest size the server sends', () => {
    const { serverSock, clientSock, net } = createLoopPair();

    assert.ok(ServerMessages.MAX_DATAGRAM <= LoopDriver.MAX_MESSAGE_SIZE, 'the loopback frames whatever the server sends');
    assert.equal(serverSock.SendUnreliableMessage(filledMessage(ServerMessages.MAX_DATAGRAM, 7)), 1);
    assert.equal(clientSock.GetMessage(), 2);
    assert.equal(net.message.cursize, ServerMessages.MAX_DATAGRAM);
    assert.equal(new Uint8Array(net.message.data)[ServerMessages.MAX_DATAGRAM - 1], 7);
  });

  // Before, the reliable message of a frame threw HostError when that frame's datagram had filled the buffer.
  for (const [datagramSize, reliableSize] of [[65533, 16], [52000, 14000], [ServerMessages.MAX_DATAGRAM, RELIABLE_MESSAGE_SIZE]]) {
    void test(`LoopDriver carries a reliable message of ${reliableSize} bytes after a datagram of ${datagramSize}`, () => {
      const { serverSock, clientSock, net } = createLoopPair();

      assert.equal(serverSock.SendUnreliableMessage(filledMessage(datagramSize, 3)), 1);
      assert.equal(serverSock.SendMessage(filledMessage(reliableSize, 4)), 1);

      assert.equal(clientSock.GetMessage(), 2);
      assert.equal(net.message.cursize, datagramSize);
      assert.equal(new Uint8Array(net.message.data)[datagramSize - 1], 3);
      assert.equal(clientSock.GetMessage(), 1);
      assert.equal(net.message.cursize, reliableSize);
      assert.equal(new Uint8Array(net.message.data)[reliableSize - 1], 4);
      assert.equal(clientSock.GetMessage(), 0);
    });
  }

  void test('LoopDriver keeps room for the reliable message while datagrams pile up unread', () => {
    const { serverSock, clientSock, net } = createLoopPair();

    // A client that does not read for a few frames: the datagrams after the first are lost, the reliable message is not.
    for (let frame = 0; frame < 4; frame++) {
      assert.equal(serverSock.SendUnreliableMessage(filledMessage(ServerMessages.MAX_DATAGRAM, 10 + frame)), 1);
    }

    assert.equal(serverSock.SendMessage(filledMessage(RELIABLE_MESSAGE_SIZE, 5)), 1);

    assert.equal(clientSock.GetMessage(), 2);
    assert.equal(new Uint8Array(net.message.data)[0], 10);
    assert.equal(clientSock.GetMessage(), 1);
    assert.equal(net.message.cursize, RELIABLE_MESSAGE_SIZE);
    assert.equal(new Uint8Array(net.message.data)[RELIABLE_MESSAGE_SIZE - 1], 5);
    assert.equal(clientSock.GetMessage(), 0);

    // What was read is room again, for both kinds.
    assert.equal(serverSock.SendUnreliableMessage(filledMessage(ServerMessages.MAX_DATAGRAM, 20)), 1);
    assert.equal(serverSock.SendMessage(filledMessage(RELIABLE_MESSAGE_SIZE, 6)), 1);
    assert.equal(clientSock.GetMessage(), 2);
    assert.equal(new Uint8Array(net.message.data)[0], 20);
    assert.equal(clientSock.GetMessage(), 1);
    assert.equal(new Uint8Array(net.message.data)[0], 6);
  });

  void test('LoopDriver leaves a datagram its room when reliable messages wait unread', () => {
    const { serverSock, clientSock, net } = createLoopPair();

    assert.equal(serverSock.SendMessage(filledMessage(RELIABLE_MESSAGE_SIZE, 1)), 1);
    assert.equal(serverSock.SendUnreliableMessage(filledMessage(ServerMessages.MAX_DATAGRAM, 2)), 1);

    assert.equal(clientSock.GetMessage(), 1);
    assert.equal(clientSock.GetMessage(), 2);
    assert.equal(net.message.cursize, ServerMessages.MAX_DATAGRAM);
    assert.equal(new Uint8Array(net.message.data)[0], 2);
  });

  void test('LoopDriver refuses a reliable message its 16-bit length cannot say', () => {
    const { serverSock, clientSock } = createLoopPair();

    assert.throws(() => serverSock.SendMessage(filledMessage(LoopDriver.MAX_MESSAGE_SIZE + 1, 1)), HostError);
    assert.equal(serverSock.SendUnreliableMessage(filledMessage(LoopDriver.MAX_MESSAGE_SIZE + 1, 1)), 1);
    assert.equal(clientSock.GetMessage(), 0, 'neither was queued');
  });

  void test('LoopDriver still throws when reliable messages nobody reads fill the buffer', () => {
    const { serverSock, clientSock } = createLoopPair();
    const reliable = filledMessage(LoopDriver.MAX_MESSAGE_SIZE, 1);

    // Senders that do not ask CanSendMessage first can queue more than one.
    assert.equal(serverSock.SendMessage(reliable), 1);
    assert.equal(serverSock.SendMessage(reliable), 1);
    assert.throws(() => serverSock.SendMessage(reliable), HostError);
    assert.equal(clientSock.GetMessage(), 1);
    assert.equal(clientSock.GetMessage(), 1);
    assert.equal(clientSock.GetMessage(), 0);
  });
});

/** Minimal mock browser `WebSocket` for a game connection: records every send with the ready state it happened in. */
class MockGameWebSocket {
  url: string;
  readyState = 0;
  binaryType = 'blob';
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: ArrayBuffer }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onclose: (() => void) | null = null;
  sent: Array<{ bytes: Uint8Array, readyState: number }> = [];

  constructor(url: URL | string, registry_: MockGameWebSocket[]) {
    this.url = String(url);
    registry_.push(this);
  }

  send(data: ArrayBuffer): void {
    this.sent.push({ bytes: new Uint8Array(data), readyState: this.readyState });
  }

  close(_code?: number): void {
    this.readyState = 3; // the real WebSocket.CLOSED value
  }
}

interface WebSocketDelays {
  send?: number;
  sendJitter?: number;
  receive?: number;
  receiveJitter?: number;
  /** What `Math.random` answers, one per call (0.5 is no jitter). */
  random?: number[];
}

/**
 * Connects a client `WebSocketDriver` to a mock server socket that is already open, with the
 * `net_delay_*` variables set and `setTimeout`/`Date` mocked from time 0.
 * @param delays The delay variables and the random draws for their jitter.
 * @param callback The test.
 */
function withWebSocketClientScenario(delays: WebSocketDelays, callback: (scenario: { net: NET, sock: QSocket, ws: MockGameWebSocket }) => void): void {
  const net = createTestNetwork();
  net.delay_send = createCvarStub(delays.send ?? 0);
  net.delay_send_jitter = createCvarStub(delays.sendJitter ?? 0);
  net.delay_receive = createCvarStub(delays.receive ?? 0);
  net.delay_receive_jitter = createCvarStub(delays.receiveJitter ?? 0);

  const createdWebSockets: MockGameWebSocket[] = [];
  const restoreGlobals = installGlobals({
    WebSocket: class extends MockGameWebSocket {
      constructor(url: URL | string) {
        super(url, createdWebSockets);
      }
    },
  });
  const originalRandom = Math.random;
  const randomValues = [...delays.random ?? []];
  Math.random = () => randomValues.shift() ?? 0.5;
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });

  try {
    const driver = new WebSocketDriver(net);
    driver.Init();
    const sock = driver.Connect('ws://game.test:26000/')!;
    const ws = createdWebSockets.at(-1)!;
    ws.readyState = 1;
    ws.onopen!();

    callback({ net, sock, ws });
  } finally {
    mock.timers.reset();
    Math.random = originalRandom;
    restoreGlobals();
  }
}

/**
 * Builds a frame as `WebSocketDriver` puts it on the wire: type, 16-bit length, payload.
 * @param type 1 for a reliable message, 2 for an unreliable one.
 * @param payload The single payload byte.
 * @returns The frame.
 */
function buildWebSocketFrame(type: number, payload: number): ArrayBuffer {
  return new Uint8Array([type, 1, 0, payload]).buffer;
}

/**
 * @param payload The single payload byte.
 * @returns A one-byte message to send.
 */
function buildOneByteMessage(payload: number): SzBuffer {
  const message = new SzBuffer(16, 'websocket-delay');
  message.writeByte(payload);
  return message;
}

void describe('WebSocketDriver net_delay_*', () => {
  // A WebSocket is an ordered stream and the frames carry no sequence number: jitter that swapped
  // two messages turned up as protocol errors that were not the code's.
  void test('with jitter, two reliable messages are read in the order they arrived', () => {
    // 100 ms ± 50: the first draws 150 ms, the second 50 ms.
    withWebSocketClientScenario({ receive: 100, receiveJitter: 100, random: [1, 0] }, ({ net, sock, ws }) => {
      ws.onmessage!({ data: buildWebSocketFrame(1, 7) });
      ws.onmessage!({ data: buildWebSocketFrame(1, 8) });

      mock.timers.tick(150);

      assert.equal(net.GetMessage(sock), 1);
      assert.equal(new Uint8Array(net.message.data)[0], 7);
      assert.equal(net.GetMessage(sock), 1);
      assert.equal(new Uint8Array(net.message.data)[0], 8);
    });
  });

  void test('with jitter, two reliable messages go out in the order they were sent', () => {
    withWebSocketClientScenario({ send: 100, sendJitter: 100, random: [1, 0] }, ({ sock, ws }) => {
      sock.SendMessage(buildOneByteMessage(7));
      sock.SendMessage(buildOneByteMessage(8));

      mock.timers.tick(150);

      assert.deepEqual(ws.sent.map(({ bytes }) => bytes[3]), [7, 8]);
    });
  });

  void test('Close drops the messages still held back instead of sending them to the closed socket', () => {
    withWebSocketClientScenario({ send: 100 }, ({ sock, ws }) => {
      sock.SendMessage(buildOneByteMessage(7));
      sock.Close();

      mock.timers.tick(1000);

      assert.deepEqual(ws.sent, []);
    });
  });

  // The close event came after the message on the wire: it took effect at once, the client read an
  // empty queue, marked the socket disconnected and never read the message.
  void test('a close from the server waits behind the messages still held back', () => {
    withWebSocketClientScenario({ receive: 100 }, ({ net, sock, ws }) => {
      ws.onmessage!({ data: buildWebSocketFrame(1, 7) });
      ws.readyState = 3;
      ws.onclose!();

      assert.equal(net.GetMessage(sock), 0);

      mock.timers.tick(100);

      assert.equal(net.GetMessage(sock), 1);
      assert.equal(new Uint8Array(net.message.data)[0], 7);
      assert.equal(net.GetMessage(sock), 0);
      assert.equal(net.GetMessage(sock), -1);
    });
  });
});

/**
 * Installs a `location` global (bare, not `window.location` -- matching how `NetworkDrivers.ts`
 * reads it) and a `window` stub, builds a network layer for the scenario, and restores the globals afterward.
 * @param overrides scenario overrides
 * @param callback test callback
 */
function withSignalingScenario(overrides: { location: { protocol: string, hostname: string }, urls?: { signalingURL?: string }, dedicated?: boolean, window?: object }, callback: (net: NET) => void): void {
  const restore = installGlobals({
    location: overrides.location,
    window: overrides.window ?? { addEventListener() {}, removeEventListener() {} },
  });

  try {
    callback(createTestNetwork({ dedicated: overrides.dedicated ?? false, urls: overrides.urls as URLs | undefined }));
  } finally {
    restore();
  }
}

/**
 * Minimal `window` stub that records the single listener registered per event type (browser
 * `addEventListener` semantics for the same handler reference are irrelevant here -- the driver
 * only ever registers one 'pagehide' handler). Lets a test dispatch the event directly and
 * confirm `Shutdown()` removes the exact same reference `Init()` installed.
 * @returns Stub with `addEventListener`/`removeEventListener` plus test-only `dispatch`/`has`.
 */
function createWindowStub(): { addEventListener(type: string, handler: (event: unknown) => void): void; removeEventListener(type: string, handler: (event: unknown) => void): void; dispatch(type: string, event: unknown): void; has(type: string): boolean } {
  const listeners = new Map<string, (event: unknown) => void>();

  return {
    addEventListener(type: string, handler: (event: unknown) => void) {
      listeners.set(type, handler);
    },
    removeEventListener(type: string, handler: (event: unknown) => void) {
      if (listeners.get(type) === handler) {
        listeners.delete(type);
      }
    },
    dispatch(type: string, event: unknown) {
      listeners.get(type)?.(event);
    },
    has(type: string) {
      return listeners.has(type);
    },
  };
}

void describe('WebRTCDriver.Init', () => {
  void test('defaults to ws(s)://<hostname>:8787/signaling when no signaling URL is configured', () => {
    withSignalingScenario({ location: { protocol: 'https:', hostname: 'play.quakeshack.dev' } }, (net) => {
      const driver = new WebRTCDriver(net);

      assert.equal(driver.Init(), true);
      assert.equal(driver.signalingUrl, 'wss://play.quakeshack.dev:8787/signaling');
    });
  });

  void test('appends /signaling to a configured signaling origin instead of connecting to it verbatim', () => {
    // Regression test: the master server only accepts a WebRTC signaling connection on the
    // `/signaling` path (see quakeshack-master's `isWebSocketEndpoint`). Connecting to the bare
    // configured origin instead hits the root path, which falls through to the static-asset
    // handler and returns a plain 200 instead of upgrading the WebSocket.
    withSignalingScenario({
      location: { protocol: 'http:', hostname: 'localhost' },
      urls: { signalingURL: 'http://localhost:8787' },
    }, (net) => {
      const driver = new WebRTCDriver(net);

      driver.Init();
      assert.equal(driver.signalingUrl, 'ws://localhost:8787/signaling');
    });
  });

  void test('always derives ws/wss from the current page, ignoring the configured URL\'s own scheme', () => {
    withSignalingScenario({
      location: { protocol: 'https:', hostname: 'localhost' },
      urls: { signalingURL: 'http://master.example.test' },
    }, (net) => {
      const driver = new WebRTCDriver(net);

      driver.Init();
      assert.equal(driver.signalingUrl, 'wss://master.example.test/signaling');
    });
  });

  void test('does nothing on a dedicated server', () => {
    withSignalingScenario({
      location: { protocol: 'http:', hostname: 'localhost' },
      dedicated: true,
    }, (net) => {
      const driver = new WebRTCDriver(net);

      assert.equal(driver.Init(), false);
      assert.equal(driver.initialized, false);
      assert.equal(driver.signalingUrl, null);
    });
  });

  // Regression test: `DriverRegistry.shutdown()` calls `Shutdown()` on every registered driver,
  // including ones whose `Init()` bailed out early (see `getInitializedDrivers()` vs.
  // `shutdown()` in DriverRegistry.ts). On a dedicated server `Init()` never installs the
  // `pagehide` listener, so `Shutdown()` must not assume `window` exists either -- it doesn't in
  // Node.js, and this used to throw `ReferenceError: window is not defined` out of `quit`
  // (`nav_build_process 1` navmesh baking), which was misreported as a nav-save failure and left
  // the process hanging past its intended `exit(0)`.
  void test('Shutdown does not touch `window` on a dedicated server, where Init never ran', () => {
    // A dedicated server (Node.js) never has a `window` global.
    const restore = installGlobals({ location: { protocol: 'http:', hostname: 'localhost' }, window: ABSENT });

    try {
      const driver = new WebRTCDriver(createTestNetwork({ dedicated: true }));

      assert.equal(driver.Init(), false);
      assert.doesNotThrow(() => { driver.Shutdown(); });
    } finally {
      restore();
    }
  });
});

// Coverage for tearing down a hosted session when the tab actually closes, instead of leaving
// the master server to discover it via the stale-session sweep (see the master server's
// STALE_SESSION_THRESHOLD_MS / MAINTENANCE_INTERVAL_MS).
void describe('WebRTCDriver pagehide handling', () => {
  void test('stops hosting when the tab closes while a session is active', () => {
    const windowStub = createWindowStub();

    withSignalingScenario({ location: { protocol: 'http:', hostname: 'localhost' }, window: windowStub }, (net) => {
      const driver = new WebRTCDriver(net);
      driver.Init();
      driver.isHost = true;

      let listenCalledWith;
      driver.Listen = (listening) => { listenCalledWith = listening; };

      windowStub.dispatch('pagehide', { persisted: false });

      assert.equal(listenCalledWith, false);
    });
  });

  void test('does nothing when the tab was never hosting', () => {
    const windowStub = createWindowStub();

    withSignalingScenario({ location: { protocol: 'http:', hostname: 'localhost' }, window: windowStub }, (net) => {
      const driver = new WebRTCDriver(net);
      driver.Init();
      driver.isHost = false;

      let listenCalled = false;
      driver.Listen = () => { listenCalled = true; };

      windowStub.dispatch('pagehide', { persisted: false });

      assert.equal(listenCalled, false);
    });
  });

  void test('does not tear down the session when the page is entering the bfcache', () => {
    const windowStub = createWindowStub();

    withSignalingScenario({ location: { protocol: 'http:', hostname: 'localhost' }, window: windowStub }, (net) => {
      const driver = new WebRTCDriver(net);
      driver.Init();
      driver.isHost = true;

      let listenCalled = false;
      driver.Listen = () => { listenCalled = true; };

      windowStub.dispatch('pagehide', { persisted: true });

      assert.equal(listenCalled, false);
    });
  });

  void test('Shutdown removes the pagehide listener installed by Init', () => {
    const windowStub = createWindowStub();

    withSignalingScenario({ location: { protocol: 'http:', hostname: 'localhost' }, window: windowStub }, (net) => {
      const driver = new WebRTCDriver(net);
      driver.Init();

      assert.equal(windowStub.has('pagehide'), true);

      driver.Shutdown();

      assert.equal(windowStub.has('pagehide'), false);
    });
  });
});

// Coverage for plans/session-ping-latency.md Phase 2: the host side of an out-of-band
// (connectionless) peer connection, which must never allocate a QSocket/ServerClient and must
// enforce every cap locally, on values it tracks itself -- never trusting the remote peer's claims.

/**
 * Minimal mock `RTCDataChannel` -- open by default (tests don't need to model the
 * connecting -> open transition), records every sent buffer, and mirrors the real API's
 * idempotent `close()` (no repeated `onclose` firing) so a driver bug that double-closes doesn't
 * silently pass by relying on a too-forgiving mock.
 */
class MockRTCDataChannel {
  label: string;
  options: object;
  readyState = 'open';
  binaryType: string | null = null;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: ArrayBuffer }) => void) | null = null;
  sentMessages: ArrayBuffer[] = [];
  /** Bytes the network has not taken yet: grows with every send, as in a browser, and a test sets it to let them go. */
  bufferedAmount = 0;

  constructor(label: string, options: object = {}) {
    this.label = label;
    this.options = options;
  }

  send(data: ArrayBuffer): void {
    if (this.readyState !== 'open') {
      throw new Error('MockRTCDataChannel: DataChannel is not open');
    }

    this.sentMessages.push(data);
    this.bufferedAmount += data.byteLength;
  }

  close() {
    if (this.readyState === 'closed') {
      return;
    }

    this.readyState = 'closed';
    this.onclose?.();
  }
}

/** Minimal mock `RTCSessionDescription` -- Node has no WebRTC globals, so this must be installed too. */
class MockRTCSessionDescription {
  constructor(init: object) {
    Object.assign(this, init);
  }
}

/** Minimal mock `RTCIceCandidate` -- Node has no WebRTC globals, so this must be installed too. */
class MockRTCIceCandidate {
  constructor(init: object) {
    Object.assign(this, init);
  }
}

/**
 * Minimal mock `RTCPeerConnection`. `createOffer`/`setLocalDescription` resolve immediately with a
 * fake description -- tests that need to observe the resulting `offer` signaling message await
 * `flushMicrotasks()` first.
 */
class MockRTCPeerConnection {
  config: unknown;
  connectionState = 'new';
  localDescription: unknown = null;
  remoteDescription: unknown = null;
  onicecandidate: ((event: unknown) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  ondatachannel: ((event: { channel: MockRTCDataChannel }) => void) | null = null;
  dataChannels: MockRTCDataChannel[] = [];
  closed = false;
  addedIceCandidates: unknown[] = [];

  constructor(config: unknown, registry_: MockRTCPeerConnection[]) {
    this.config = config;
    registry_.push(this);
  }

  createDataChannel(label: string, options: object): MockRTCDataChannel {
    const channel = new MockRTCDataChannel(label, options);
    this.dataChannels.push(channel);
    return channel;
  }

  createOffer() {
    return Promise.resolve({ type: 'offer', sdp: 'mock-offer-sdp' });
  }

  createAnswer() {
    return Promise.resolve({ type: 'answer', sdp: 'mock-answer-sdp' });
  }

  setLocalDescription(description: unknown) {
    this.localDescription = description;
    return Promise.resolve();
  }

  setRemoteDescription(description: unknown) {
    this.remoteDescription = description;
    return Promise.resolve();
  }

  addIceCandidate(candidate: unknown) {
    this.addedIceCandidates.push(candidate);
    return Promise.resolve();
  }

  close() {
    if (this.closed) {
      return;
    }

    this.closed = true;
    this.connectionState = 'closed';
  }
}

/** Minimal mock signaling `WebSocket`, always already-connecting (readyState 0) like a real one. */
class MockSignalingWebSocket {
  url: string;
  readyState = 0;
  sentMessages: Array<Record<string, unknown>> = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void | Promise<void>) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: { code: number, reason: string }) => void) | null = null;

  constructor(url: string, registry_: MockSignalingWebSocket[]) {
    this.url = url;
    registry_.push(this);
  }

  send(data: string): void {
    this.sentMessages.push(JSON.parse(data));
  }

  close() {
    this.readyState = 3; // matches the real WebSocket.CLOSED value
  }
}

/**
 * Installs the browser globals a `WebRTCDriver` reaches for, each mock registering what it creates.
 * @param createdWebSockets Receives every signaling socket the driver opens.
 * @param createdPeerConnections Receives every peer connection the driver creates.
 * @returns A function that puts the globals back.
 */
function installWebRTCGlobals(createdWebSockets: MockSignalingWebSocket[], createdPeerConnections: MockRTCPeerConnection[]): () => void {
  return installGlobals({
    WebSocket: class extends MockSignalingWebSocket {
      constructor(url: string) {
        super(url, createdWebSockets);
      }
    },
    RTCPeerConnection: class extends MockRTCPeerConnection {
      constructor(config: unknown) {
        super(config, createdPeerConnections);
      }
    },
    RTCSessionDescription: MockRTCSessionDescription,
    RTCIceCandidate: MockRTCIceCandidate,
    location: { protocol: 'http:', hostname: 'localhost' },
    window: { addEventListener() {}, removeEventListener() {} },
  });
}

/**
 * Waits for any pending microtask chain (e.g. the offer-creation `.then()` chain) to settle.
 * @returns Resolves once every currently-queued microtask has run.
 */
function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, 0); });
}

/**
 * Builds a raw `'oob'` channel frame matching `WebRTCDriver`'s wire format.
 * @param type One of `WebRTCDriver.OOB_PING`/`OOB_PONG`, or an arbitrary byte for a malformed-frame test.
 * @param sequence The frame's sequence number.
 * @param timestamp The frame's timestamp (ms).
 * @returns A 13-byte buffer in the real `[type][sequence][timestamp]` layout.
 */
function buildOobFrame(type: number, sequence: number, timestamp: number): ArrayBuffer {
  const buffer = new ArrayBuffer(WebRTCDriver.OOB_FRAME_LENGTH);
  const view = new DataView(buffer);
  view.setUint8(0, type);
  view.setUint32(1, sequence, true);
  view.setFloat64(5, timestamp, true);
  return buffer;
}

/**
 * Decodes a raw `'oob'` channel frame (the counterpart to {@link buildOobFrame}) for assertions.
 * @param buffer A 13-byte frame, e.g. one captured from a mock channel's `sentMessages`.
 * @returns The frame's `type`/`sequence`/`timestamp` fields.
 */
function decodeOobFrame(buffer: ArrayBuffer): { type: number; sequence: number; timestamp: number } {
  const view = new DataView(buffer);
  return {
    type: view.getUint8(0),
    sequence: view.getUint32(1, true),
    timestamp: view.getFloat64(5, true),
  };
}

/**
 * Simulates a signaling message arriving on the mock WebSocket, exactly like a real
 * `ws.onmessage` event.
 * @param ws The mock signaling WebSocket to deliver the message on.
 * @param message The signaling message payload.
 */
async function deliverSignalingMessage(ws: MockSignalingWebSocket, message: object): Promise<void> {
  await ws.onmessage!({ data: JSON.stringify(message) });
}

/**
 * Sets up a hosting `WebRTCDriver` with mocked globals/registry and hands the test a driver
 * that's already `isHost`/has a `sessionId`, ready to receive `peer-joined` messages -- bypassing
 * the full create-session/session-created handshake, which the OOB path never touches anyway.
 * @param callback
 */
async function withOobHostScenario(callback: (scenario: { driver: WebRTCDriver, ws: MockSignalingWebSocket, createdWebSockets: MockSignalingWebSocket[], createdPeerConnections: MockRTCPeerConnection[] }) => Promise<void> | void) {
  const net = createTestNetwork();
  const createdWebSockets: MockSignalingWebSocket[] = [];
  const createdPeerConnections: MockRTCPeerConnection[] = [];
  const restoreGlobals = installWebRTCGlobals(createdWebSockets, createdPeerConnections);


  let driver: WebRTCDriver | undefined;

  try {
    driver = new WebRTCDriver(net);
    driver.Init();
    driver.Connect('webrtc://host');

    // A real host only ever gets here (receiving peer-joined) once its own signaling connection
    // is fully open -- simulate that instead of driving the full create-session/session-created
    // handshake, which the OOB path under test never touches.
    const ws = createdWebSockets.at(-1)!;
    ws.readyState = 1;
    driver.isHost = true;
    driver.sessionId = 'lobby';

    await callback({ driver, ws, createdWebSockets, createdPeerConnections });
  } finally {
    // Every OOB connection carries a real (30s) idle-close setTimeout: shut the driver down before
    // the globals are restored instead of leaving its timers to fire on a torn-down mock.
    driver?.Shutdown();
    restoreGlobals();
  }
}

void describe('WebRTCDriver out-of-band (probe) connections', () => {
  void test('an isOob peer-joined never creates a QSocket, only an OOB connection', async () => {
    await withOobHostScenario(async ({ driver, ws }) => {
      await deliverSignalingMessage(ws, { type: 'peer-joined', peerId: 'prober1', isOob: true, peerCount: 1 });

      assert.equal(driver.newConnections.length, 0);
      assert.equal(driver.oobConnections.size, 1);
      assert.ok(driver.oobConnections.has('prober1'));
    });
  });

  void test('creates a single oob data channel as initiator and sends an offer', async () => {
    await withOobHostScenario(async ({ driver, ws, createdPeerConnections }) => {
      await deliverSignalingMessage(ws, { type: 'peer-joined', peerId: 'prober1', isOob: true });
      await flushMicrotasks();

      const peerConnection = createdPeerConnections.at(-1);
      assert.equal(peerConnection!.dataChannels.length, 1);
      assert.equal(peerConnection!.dataChannels[0].label, 'oob');
      assert.deepEqual(peerConnection!.dataChannels[0].options, { ordered: false, maxRetransmits: 0 });

      const offerMessage = ws.sentMessages.find((message) => message.type === 'offer');
      assert.ok(offerMessage);
      assert.equal(offerMessage.targetPeerId, 'prober1');
      assert.equal(driver.oobConnections.get('prober1')!.channel, peerConnection!.dataChannels[0]);
    });
  });

  void test('refuses an OOB peer beyond MAX_OOB_CONNECTIONS_PER_HOST without constructing a new peer connection', async () => {
    await withOobHostScenario(async ({ driver, ws, createdPeerConnections }) => {
      for (let i = 0; i < WebRTCDriver.MAX_OOB_CONNECTIONS_PER_HOST; i++) {
         
        await deliverSignalingMessage(ws, { type: 'peer-joined', peerId: `prober${i}`, isOob: true });
      }

      assert.equal(driver.oobConnections.size, WebRTCDriver.MAX_OOB_CONNECTIONS_PER_HOST);
      const peerConnectionCountBefore = createdPeerConnections.length;

      await deliverSignalingMessage(ws, { type: 'peer-joined', peerId: 'one-too-many', isOob: true });

      assert.equal(driver.oobConnections.size, WebRTCDriver.MAX_OOB_CONNECTIONS_PER_HOST);
      assert.equal(driver.oobConnections.has('one-too-many'), false);
      assert.equal(createdPeerConnections.length, peerConnectionCountBefore);
    });
  });

  void test('echoes a valid ping as a pong carrying the same sequence and timestamp', async () => {
    await withOobHostScenario(async ({ driver, ws }) => {
      await deliverSignalingMessage(ws, { type: 'peer-joined', peerId: 'prober1', isOob: true });
      await flushMicrotasks();

      // The driver holds the mock channel the scenario's RTCPeerConnection handed it.
      const channel = driver.oobConnections.get('prober1')!.channel as unknown as MockRTCDataChannel;
      channel.onmessage!({ data: buildOobFrame(WebRTCDriver.OOB_PING, 42, 12345.5) });

      assert.equal(channel.sentMessages.length, 1);
      const pong = decodeOobFrame(channel.sentMessages[0]);
      assert.equal(pong.type, WebRTCDriver.OOB_PONG);
      assert.equal(pong.sequence, 42);
      assert.equal(pong.timestamp, 12345.5);
    });
  });

  void test('drops a second ping arriving before MIN_PING_INTERVAL_MS', async () => {
    await withOobHostScenario(async ({ driver, ws }) => {
      await deliverSignalingMessage(ws, { type: 'peer-joined', peerId: 'prober1', isOob: true });
      await flushMicrotasks();

      // The driver holds the mock channel the scenario's RTCPeerConnection handed it.
      const channel = driver.oobConnections.get('prober1')!.channel as unknown as MockRTCDataChannel;
      channel.onmessage!({ data: buildOobFrame(WebRTCDriver.OOB_PING, 1, 100) });
      channel.onmessage!({ data: buildOobFrame(WebRTCDriver.OOB_PING, 2, 200) }); // same tick -- must be dropped

      assert.equal(channel.sentMessages.length, 1);
      assert.equal(decodeOobFrame(channel.sentMessages[0]).sequence, 1);
    });
  });

  void test('drops malformed frames (wrong size or an unrecognized type) without throwing', async () => {
    await withOobHostScenario(async ({ driver, ws }) => {
      await deliverSignalingMessage(ws, { type: 'peer-joined', peerId: 'prober1', isOob: true });
      await flushMicrotasks();

      // The driver holds the mock channel the scenario's RTCPeerConnection handed it.
      const channel = driver.oobConnections.get('prober1')!.channel as unknown as MockRTCDataChannel;

      assert.doesNotThrow(() => { channel.onmessage!({ data: new ArrayBuffer(5) }); });
      assert.doesNotThrow(() => { channel.onmessage!({ data: buildOobFrame(WebRTCDriver.OOB_PONG, 1, 100) }); });
      assert.doesNotThrow(() => { channel.onmessage!({ data: buildOobFrame(99, 1, 100) }); });

      assert.equal(channel.sentMessages.length, 0);
    });
  });

  void test('closes any data channel the remote peer opens beyond the one oob channel', async () => {
    await withOobHostScenario(async ({ ws, createdPeerConnections }) => {
      await deliverSignalingMessage(ws, { type: 'peer-joined', peerId: 'prober1', isOob: true });
      await flushMicrotasks();

      const peerConnection = createdPeerConnections.at(-1);
      const rogueChannel = new MockRTCDataChannel('reliable', {});

      peerConnection!.ondatachannel!({ channel: rogueChannel });

      assert.equal(rogueChannel.readyState, 'closed');
    });
  });

  void test('resets the idle-close timer on every valid ping', async () => {
    await withOobHostScenario(async ({ driver, ws }) => {
      await deliverSignalingMessage(ws, { type: 'peer-joined', peerId: 'prober1', isOob: true });
      await flushMicrotasks();

      const state = driver.oobConnections.get('prober1')!;
      const firstTimer = state!.idleTimer;

      (state.channel as unknown as MockRTCDataChannel).onmessage!({ data: buildOobFrame(WebRTCDriver.OOB_PING, 1, 100) });

      assert.notEqual(state!.idleTimer, firstTimer);
    });
  });

  void test('a peer-left signal closes the matching OOB connection, not any QSocket', async () => {
    await withOobHostScenario(async ({ driver, ws }) => {
      await deliverSignalingMessage(ws, { type: 'peer-joined', peerId: 'prober1', isOob: true });
      await flushMicrotasks();

      const peerConnection = driver.oobConnections.get('prober1')!.peerConnection as unknown as MockRTCPeerConnection;

      await deliverSignalingMessage(ws, { type: 'peer-left', peerId: 'prober1' });

      assert.equal(driver.oobConnections.has('prober1'), false);
      assert.equal(peerConnection.closed, true);
      assert.equal(driver.newConnections.length, 0);
    });
  });
});

/**
 * Sets up a joined (non-host) `WebRTCDriver` whose connection to the host peer `hostpeer` is
 * established: the master server only ever relays the host's offer, so that is all it takes.
 * @param callback
 */
async function withJoinedClientScenario(callback: (scenario: { net: NET, driver: WebRTCDriver, ws: MockSignalingWebSocket, sock: QSocket, hostConnection: MockRTCPeerConnection, createdWebSockets: MockSignalingWebSocket[] }) => Promise<void> | void) {
  const net = createTestNetwork();
  const createdWebSockets: MockSignalingWebSocket[] = [];
  const createdPeerConnections: MockRTCPeerConnection[] = [];
  const restoreGlobals = installWebRTCGlobals(createdWebSockets, createdPeerConnections);

  let driver: WebRTCDriver | undefined;

  try {
    driver = new WebRTCDriver(net);
    driver.Init();
    const sock = driver.Connect('webrtc://lobby')!;
    const ws = createdWebSockets.at(-1)!;
    ws.readyState = 1;
    ws.onopen!();

    await deliverSignalingMessage(ws, { type: 'offer', fromPeerId: 'hostpeer', offer: { type: 'offer', sdp: 'mock-offer-sdp' } });
    await flushMicrotasks();

    await callback({ net, driver, ws, sock, hostConnection: createdPeerConnections.at(-1)!, createdWebSockets });
  } finally {
    driver?.Shutdown();
    restoreGlobals();
  }
}

void describe('WebRTCDriver joined client and peer-left', () => {
  // The master server relays every `peer-left` of a session to all of its peers, so a joined
  // client hears about each ping probe (the lobby list opens one per session) that goes away.
  void test('a peer-left of an unrelated peer keeps the connection to the host', async () => {
    await withJoinedClientScenario(async ({ ws, sock, hostConnection }) => {
      sock.state = QSocket.STATE_CONNECTED;

      await deliverSignalingMessage(ws, { type: 'peer-left', peerId: 'prober1', peerCount: 2 });

      assert.equal(sock.state, QSocket.STATE_CONNECTED);
      assert.equal(hostConnection.closed, false);
    });
  });

  void test('a peer-left of the host drops the connection', async () => {
    await withJoinedClientScenario(async ({ ws, sock, hostConnection }) => {
      sock.state = QSocket.STATE_CONNECTED;

      await deliverSignalingMessage(ws, { type: 'peer-left', peerId: 'hostpeer', peerCount: 1 });

      assert.equal(sock.state, QSocket.STATE_DISCONNECTED);
      assert.equal(hostConnection.closed, true);
    });
  });
});

/**
 * Opens the two data channels the host would, on the joined client's side.
 * @param hostConnection The client's connection to the host.
 * @returns Both channels.
 */
function openDataChannels(hostConnection: MockRTCPeerConnection): { reliable: MockRTCDataChannel; unreliable: MockRTCDataChannel } {
  const reliable = new MockRTCDataChannel('reliable');
  const unreliable = new MockRTCDataChannel('unreliable');

  for (const channel of [reliable, unreliable]) {
    hostConnection.ondatachannel!({ channel });
    channel.onopen!();
  }

  return { reliable, unreliable };
}

// `RTCPeerConnection.close()` throws away what is still on its way: the reason of a disconnect did not arrive.
void describe('WebRTCDriver closing a connection', () => {
  /**
   * Has the channel close as in a browser: not before what was sent on it has arrived, which the test decides.
   * @param channel The channel.
   * @returns What to call once everything has arrived.
   */
  function closeLate(channel: MockRTCDataChannel): { delivered: () => void } {
    channel.close = () => { channel.readyState = 'closing'; };

    return {
      delivered: () => {
        channel.readyState = 'closed';
        channel.onclose!();
      },
    };
  }

  void test('delivers the last reliable message before the connection goes', async () => {
    await withJoinedClientScenario(({ driver, sock, hostConnection }) => {
      const { reliable } = openDataChannels(hostConnection);
      const closing = closeLate(reliable);

      driver.SendMessage(sock, filledMessage(10, 1));
      driver.Close(sock);

      assert.equal(sock.state, QSocket.STATE_DISCONNECTED);
      assert.equal(reliable.readyState, 'closing');
      assert.equal(hostConnection.closed, false);

      closing.delivered();
      assert.equal(hostConnection.closed, true);
    });
  });

  void test('cuts a connection off that does not get rid of its messages', async () => {
    await withJoinedClientScenario(async ({ driver, sock, hostConnection }) => {
      const { reliable } = openDataChannels(hostConnection);

      closeLate(reliable);

      await withMockedTimers(() => {
        driver.Close(sock);
        mock.timers.tick(WebRTCDriver.CLOSE_TIMEOUT_MS - 1);
        assert.equal(hostConnection.closed, false);

        mock.timers.tick(1);
        assert.equal(hostConnection.closed, true);
      });
    });
  });

  void test('is no error for the other side, a connection that breaks is', async () => {
    await withJoinedClientScenario(({ net, hostConnection }) => {
      const { unreliable } = openDataChannels(hostConnection);
      const errors: string[] = [];

      net.con.PrintError = (message: string) => { errors.push(message); };

      unreliable.onerror!({ error: { message: 'User-Initiated Abort, reason=Close called', errorDetail: 'sctp-failure', sctpCauseCode: 12 } });
      assert.deepEqual(errors, []);

      unreliable.onerror!({ error: { message: 'Transport channel closed', errorDetail: 'data-channel-failure', sctpCauseCode: null } });
      assert.equal(errors.length, 1);
      assert.match(errors[0], /Transport channel closed/);
    });
  });

  void test('leaves a new connection of the same socket alone when the old one ends', async () => {
    await withJoinedClientScenario(({ driver, sock, hostConnection }) => {
      const { reliable } = openDataChannels(hostConnection);
      const closing = closeLate(reliable);

      driver.Close(sock);
      sock.state = QSocket.STATE_CONNECTED; // `NewQSocket` hands a disconnected socket out again
      closing.delivered();

      assert.equal(sock.state, QSocket.STATE_CONNECTED);
    });
  });
});

void describe('WebRTCDriver joined client and session-closed', () => {
  /** Puts a reliable message into the channel, as the host's driver frames it. */
  function receive(channel: MockRTCDataChannel, payload: number): void {
    channel.onmessage!({ data: new Uint8Array([1, 1, 0, payload]).buffer });
  }

  // The master server tells a guest that the host left on a connection of its own, often before the host's goodbye arrives.
  void test('still reads the goodbye of the host that arrives after it', async () => {
    await withJoinedClientScenario(async ({ net, ws, sock, hostConnection }) => {
      const { reliable } = openDataChannels(hostConnection);

      await deliverSignalingMessage(ws, { type: 'session-closed', reason: 'Host left' });
      assert.equal(net.GetMessage(sock), 0);

      receive(reliable, 42);
      reliable.close();

      assert.equal(net.GetMessage(sock), 1);
      assert.equal(new Uint8Array(net.message.data)[0], 42);
      assert.equal(net.GetMessage(sock), -1);
    });
  });

  void test('ends the connection when the host says nothing more', async () => {
    await withJoinedClientScenario(async ({ ws, sock, hostConnection }) => {
      openDataChannels(hostConnection);

      await withMockedTimers(async () => {
        await deliverSignalingMessage(ws, { type: 'session-closed', reason: 'Session expired' });
        mock.timers.tick(WebRTCDriver.SESSION_CLOSED_GRACE_MS);

        assert.equal(sock.state, QSocket.STATE_DISCONNECTED);
      });
    });
  });

  void test('ends a connection without an open data channel at once', async () => {
    await withJoinedClientScenario(async ({ ws, sock }) => {
      await deliverSignalingMessage(ws, { type: 'session-closed', reason: 'Host left' });

      assert.equal(sock.state, QSocket.STATE_DISCONNECTED);
    });
  });
});

void describe('WebRTCDriver backlog', () => {
  // The browser keeps what a lossy network does not take: without a limit the picture of the other side got seconds old.
  void test('drops unreliable messages while the network is behind, and sends again once it has caught up', async () => {
    await withJoinedClientScenario(async ({ driver, sock, hostConnection }) => {
      const { unreliable } = openDataChannels(hostConnection);

      unreliable.bufferedAmount = WebRTCDriver.MAX_UNRELIABLE_BACKLOG + 1;
      assert.equal(driver.SendUnreliableMessage(sock, filledMessage(10, 1)), 1); // -1 would drop the client
      assert.equal(unreliable.sentMessages.length, 0);

      await flushMicrotasks();
      unreliable.bufferedAmount = 0;
      driver.SendUnreliableMessage(sock, filledMessage(10, 2));

      // Its marker sits behind the 3 bytes of header: the first message is gone, not held back.
      assert.deepEqual(unreliable.sentMessages.map((message) => new Uint8Array(message)[3]), [2]);
    });
  });

  // `PeerRelay.pump` carries all that waits in one task, and `bufferedAmount` does not go down before the task ends: the
  // driver took the burst itself for a slow network and dropped the newest datagrams on a perfect one.
  void test('sends a burst whole when nothing waited before it, and none of the next one while it still waits', async () => {
    await withJoinedClientScenario(async ({ driver, sock, hostConnection }) => {
      const { unreliable } = openDataChannels(hostConnection);
      const markers = (): number[] => unreliable.sentMessages.map((message) => new Uint8Array(message)[3]);
      const sendBurst = (...burst: number[]): void => {
        for (const marker of burst) {
          driver.SendUnreliableMessage(sock, filledMessage(WebRTCDriver.MAX_UNRELIABLE_BACKLOG - 100, marker));
        }
      };

      sendBurst(1, 2, 3, 4);
      assert.deepEqual(markers(), [1, 2, 3, 4]);

      // The next task finds the first burst still waiting.
      await flushMicrotasks();
      sendBurst(5, 6);
      assert.deepEqual(markers(), [1, 2, 3, 4]);

      await flushMicrotasks();
      unreliable.bufferedAmount = 0;
      sendBurst(7, 8);
      assert.deepEqual(markers(), [1, 2, 3, 4, 7, 8]);
    });
  });

  void test('sends a message larger than the limit when nothing waits', async () => {
    await withJoinedClientScenario(({ driver, sock, hostConnection }) => {
      const { unreliable } = openDataChannels(hostConnection);

      driver.SendUnreliableMessage(sock, filledMessage(WebRTCDriver.MAX_UNRELIABLE_BACKLOG * 2, 1));

      assert.equal(unreliable.sentMessages.length, 1);
    });
  });

  void test('never drops a reliable message', async () => {
    await withJoinedClientScenario(({ driver, sock, hostConnection }) => {
      const { reliable, unreliable } = openDataChannels(hostConnection);

      reliable.bufferedAmount = WebRTCDriver.MAX_UNRELIABLE_BACKLOG * 10;
      unreliable.bufferedAmount = WebRTCDriver.MAX_UNRELIABLE_BACKLOG * 10;
      driver.SendMessage(sock, filledMessage(10, 1));

      assert.equal(reliable.sentMessages.length, 1);
    });
  });
});

/**
 * Runs a test with `setTimeout` and `setInterval` mocked, so that it can wait out a reconnect.
 * The scenario that wraps it must be set up first: its offer handshake waits on a real timer.
 * @param callback The test.
 */
async function withMockedTimers(callback: () => Promise<void> | void): Promise<void> {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });

  try {
    await callback();
  } finally {
    mock.timers.reset();
  }
}

// plans/timer-owners.md: a client that left someone else's game kept the driver's signaling
// socket open; when the master server dropped it, the driver reopened it every 5 s for as long as
// the page lived.
void describe('WebRTCDriver signaling socket lifetime', () => {
  void test('a peer-left of the host closes the signaling socket of the client that joined', async () => {
    await withJoinedClientScenario(async ({ ws, sock }) => {
      sock.state = QSocket.STATE_CONNECTED;

      await deliverSignalingMessage(ws, { type: 'peer-left', peerId: 'hostpeer', peerCount: 1 });

      assert.equal(ws.readyState, 3);
    });
  });

  void test('leaving a joined game sends leave-session and closes the signaling socket', async () => {
    await withJoinedClientScenario(({ driver, ws, sock }) => {
      sock.state = QSocket.STATE_CONNECTED;

      driver.Close(sock);

      assert.deepEqual(ws.sentMessages.at(-1), { type: 'leave-session' });
      assert.equal(ws.readyState, 3);
    });
  });

  // The host's peer-left reaches a joined client only through the signaling socket.
  void test('a client still in the game reconnects when its signaling socket drops', async () => {
    await withJoinedClientScenario(async ({ ws, sock, createdWebSockets }) => {
      sock.state = QSocket.STATE_CONNECTED;

      await withMockedTimers(() => {
        ws.readyState = 3;
        ws.onclose!({ code: 1006, reason: '' });
        mock.timers.tick(5000);

        assert.equal(createdWebSockets.length, 2);
      });
    });
  });

  void test('a client whose join fails as its signaling socket drops does not reconnect', async () => {
    await withJoinedClientScenario(async ({ ws, sock, createdWebSockets }) => {
      assert.equal(sock.state, QSocket.STATE_CONNECTING);

      await withMockedTimers(() => {
        ws.readyState = 3;
        ws.onclose!({ code: 1006, reason: '' });
        mock.timers.tick(60 * 1000);

        assert.equal(sock.state, QSocket.STATE_DISCONNECTED);
        assert.equal(createdWebSockets.length, 1);
      });
    });
  });

  // The failed host socket was dropped, but the driver still counted a session as being created:
  // every later `listen 1` answered "Already hosting" until `listen 0`.
  void test('a host whose create-session fails can listen again', async () => {
    const net = createTestNetwork();
    const createdWebSockets: MockSignalingWebSocket[] = [];
    const restoreGlobals = installWebRTCGlobals(createdWebSockets, []);
    const driver = new WebRTCDriver(net);

    try {
      driver.Init();
      driver.Listen(true);
      const firstSocket = openLatestSignalingSocket(createdWebSockets);
      await deliverSignalingMessage(firstSocket, { type: 'error', error: 'Session lobby already exists' });

      driver.Listen(true);
      const secondSocket = openLatestSignalingSocket(createdWebSockets);

      assert.notEqual(secondSocket, firstSocket);
      assert.equal(secondSocket.sentMessages.at(-1)?.type, 'create-session');
    } finally {
      driver.Shutdown();
      restoreGlobals();
    }
  });

  void test('a host that stops listening closes its signaling socket', async () => {
    await withOobHostScenario(({ driver, ws }) => {
      driver.Listen(false);

      assert.equal(ws.readyState, 3);
    });
  });

  void test('Shutdown leaves no timer, probe, out-of-band connection or signaling socket behind', async () => {
    await withOobHostScenario(async ({ driver, ws, createdWebSockets, createdPeerConnections }) => {
      const timersBefore = pendingTimers();

      // The session's keep-alive interval, an out-of-band peer's idle timer and a running probe.
      await deliverSignalingMessage(ws, { type: 'session-created', sessionId: 'lobby', peerId: 'hostpeer', isHost: true });
      await deliverSignalingMessage(ws, { type: 'peer-joined', peerId: 'prober1', isOob: true });
      await flushMicrotasks();
      const oobConnection = createdPeerConnections.at(-1)!;

      driver.startSessionPing('elsewhere', () => {});
      const probeSocket = openLatestSignalingSocket(createdWebSockets);
      await deliverSignalingMessage(probeSocket, { type: 'offer', fromPeerId: 'otherhost', offer: { type: 'offer', sdp: 'sdp' } });
      await flushMicrotasks();
      const probeChannel = new MockRTCDataChannel('oob', {});
      createdPeerConnections.at(-1)!.ondatachannel!({ channel: probeChannel });
      probeChannel.onopen!();

      assert.ok(pendingTimers() > timersBefore);

      driver.Shutdown();

      assert.equal(pendingTimers(), timersBefore);
      assert.equal(oobConnection.closed, true);
      assert.equal(probeSocket.readyState, 3);
      assert.equal(ws.readyState, 3);
    });
  });
});

// Coverage for plans/session-ping-latency.md Phase 3: the viewer/browsing side of an out-of-band
// ping probe. The viewer is always the *answerer* (the host is always the initiator, matching
// #OnPeerJoined's convention for a real peer), and each probed session gets its own dedicated
// /signaling connection -- never the driver's own `signalingWs` -- since the master server tracks
// exactly one (sessionId, peerId) pair per signaling socket.

/**
 * Sets up a `WebRTCDriver` with mocked globals/registry for viewer-side (browsing) scenarios --
 * lighter than `withOobHostScenario`, since probing never touches `isHost`/`sessionId`/the driver's
 * own `signalingWs` at all.
 * @param callback
 */
async function withOobViewerScenario(callback: (scenario: { driver: WebRTCDriver, createdWebSockets: MockSignalingWebSocket[], createdPeerConnections: MockRTCPeerConnection[] }) => Promise<void> | void) {
  const net = createTestNetwork();
  const createdWebSockets: MockSignalingWebSocket[] = [];
  const createdPeerConnections: MockRTCPeerConnection[] = [];
  const restoreGlobals = installWebRTCGlobals(createdWebSockets, createdPeerConnections);

  let driver: WebRTCDriver | undefined;

  try {
    driver = new WebRTCDriver(net);
    driver.Init();

    await callback({ driver, createdWebSockets, createdPeerConnections });
  } finally {
    // Every still-running probe owns a real setInterval (PING_INTERVAL_MS), which Shutdown stops.
    driver?.Shutdown();
    restoreGlobals();
  }
}

/**
 * Opens (and marks ready) the one signaling socket a `startSessionPing` call creates.
 * @param createdWebSockets All signaling sockets created so far in the current scenario.
 * @returns The just-opened socket.
 */
function openLatestSignalingSocket(createdWebSockets: MockSignalingWebSocket[]): MockSignalingWebSocket {
  const ws = createdWebSockets.at(-1)!;
  ws.readyState = 1;
  ws.onopen!();
  return ws;
}

void describe('WebRTCDriver viewer-side out-of-band ping probes', () => {
  void test('opens a dedicated signaling connection per probe and sends join-session with role oob', async () => {
    await withOobViewerScenario(({ driver, createdWebSockets }) => {
      driver.startSessionPing('lobby-a', () => {});

      const ws = openLatestSignalingSocket(createdWebSockets);

      assert.equal(ws.sentMessages.length, 1);
      assert.deepEqual(ws.sentMessages[0], { type: 'join-session', sessionId: 'lobby-a', role: 'oob' });
    });
  });

  void test('probing two sessions opens two independent signaling connections', async () => {
    await withOobViewerScenario(({ driver, createdWebSockets }) => {
      driver.startSessionPing('lobby-a', () => {});
      driver.startSessionPing('lobby-b', () => {});

      assert.equal(createdWebSockets.length, 2);
      assert.notEqual(createdWebSockets[0], createdWebSockets[1]);
    });
  });

  void test('does not open a second signaling connection for an already-probed session', async () => {
    await withOobViewerScenario(({ driver, createdWebSockets }) => {
      driver.startSessionPing('lobby-a', () => {});
      driver.startSessionPing('lobby-a', () => {});

      assert.equal(createdWebSockets.length, 1);
    });
  });

  void test('answers the host offer, wires only the oob channel, and closes any other channel', async () => {
    await withOobViewerScenario(async ({ driver, createdWebSockets, createdPeerConnections }) => {
      driver.startSessionPing('lobby-a', () => {});
      const ws = openLatestSignalingSocket(createdWebSockets);

      await deliverSignalingMessage(ws, {
        type: 'offer',
        fromPeerId: 'hostpeer',
        offer: { type: 'offer', sdp: 'host-offer-sdp' },
      });
      await flushMicrotasks();

      const peerConnection = createdPeerConnections.at(-1);
      const answerMessage = ws.sentMessages.find((message) => message.type === 'answer');
      assert.ok(answerMessage);
      assert.equal(answerMessage.targetPeerId, 'hostpeer');

      const rogueChannel = new MockRTCDataChannel('reliable', {});
      peerConnection!.ondatachannel!({ channel: rogueChannel });
      assert.equal(rogueChannel.readyState, 'closed');

      const oobChannel = new MockRTCDataChannel('oob', { ordered: false, maxRetransmits: 0 });
      peerConnection!.ondatachannel!({ channel: oobChannel });
      oobChannel.onopen!();

      // #StartViewerOobPingLoop sends its first ping synchronously once the channel opens.
      assert.equal(oobChannel.sentMessages.length, 1);
      assert.equal(decodeOobFrame(oobChannel.sentMessages[0]).type, WebRTCDriver.OOB_PING);
    });
  });

  void test('smooths RTT with an exponential moving average and ignores a stale/mismatched pong', async () => {
    await withOobViewerScenario(async ({ driver, createdWebSockets, createdPeerConnections }) => {
      const pings: Array<number | null> = [];
      driver.startSessionPing('lobby-a', (rtt) => pings.push(rtt));
      const ws = openLatestSignalingSocket(createdWebSockets);

      await deliverSignalingMessage(ws, { type: 'offer', fromPeerId: 'hostpeer', offer: { type: 'offer', sdp: 'sdp' } });
      await flushMicrotasks();

      const peerConnection = createdPeerConnections.at(-1);
      const channel = new MockRTCDataChannel('oob', {});
      peerConnection!.ondatachannel!({ channel });
      channel.onopen!();

      const firstPing = decodeOobFrame(channel.sentMessages[0]);
      channel.onmessage!({ data: buildOobFrame(WebRTCDriver.OOB_PONG, firstPing.sequence, Date.now() - 100) });

      assert.equal(pings.length, 1);
      assert.ok(Math.abs(pings[0]! - 100) < 10, `expected ~100ms, got ${pings[0]}`);

      // A duplicate pong for the same (now no-longer-pending) sequence is ignored.
      channel.onmessage!({ data: buildOobFrame(WebRTCDriver.OOB_PONG, firstPing.sequence, Date.now() - 9999) });
      assert.equal(pings.length, 1);

      // Simulate a second ping already in flight (without waiting for the real interval) and
      // confirm a pong for the OLD sequence is dropped while the CURRENT one is accepted and
      // folds into the EMA: smoothed = 100 + (200 - 100) * ALPHA(0.3) = 130.
      const state = driver.viewerOobProbes.get('lobby-a');
      state!.sequence = firstPing.sequence + 1;
      state!.pendingSequence = state!.sequence;

      channel.onmessage!({ data: buildOobFrame(WebRTCDriver.OOB_PONG, firstPing.sequence, Date.now() - 500) });
      assert.equal(pings.length, 1);

      channel.onmessage!({ data: buildOobFrame(WebRTCDriver.OOB_PONG, state!.sequence, Date.now() - 200) });
      assert.equal(pings.length, 2);
      assert.ok(Math.abs(pings[1]! - 130) < 10, `expected ~130ms, got ${pings[1]}`);
    });
  });

  void test('reports null once the peer connection fails', async () => {
    await withOobViewerScenario(async ({ driver, createdWebSockets, createdPeerConnections }) => {
      const pings: Array<number | null> = [];
      driver.startSessionPing('lobby-a', (rtt) => pings.push(rtt));
      const ws = openLatestSignalingSocket(createdWebSockets);

      await deliverSignalingMessage(ws, { type: 'offer', fromPeerId: 'hostpeer', offer: { type: 'offer', sdp: 'sdp' } });
      await flushMicrotasks();

      const peerConnection = createdPeerConnections.at(-1);
      peerConnection!.connectionState = 'failed';
      peerConnection!.onconnectionstatechange!();

      assert.deepEqual(pings, [null]);
      assert.equal(driver.viewerOobProbes.has('lobby-a'), false);
    });
  });

  void test('stopSessionPing tears down the channel, peer connection, and signaling socket', async () => {
    await withOobViewerScenario(async ({ driver, createdWebSockets, createdPeerConnections }) => {
      driver.startSessionPing('lobby-a', () => {});
      const ws = openLatestSignalingSocket(createdWebSockets);

      await deliverSignalingMessage(ws, { type: 'offer', fromPeerId: 'hostpeer', offer: { type: 'offer', sdp: 'sdp' } });
      await flushMicrotasks();

      const peerConnection = createdPeerConnections.at(-1);
      const channel = new MockRTCDataChannel('oob', {});
      peerConnection!.ondatachannel!({ channel });
      channel.onopen!();

      driver.stopSessionPing('lobby-a');

      assert.equal(driver.viewerOobProbes.has('lobby-a'), false);
      assert.equal(channel.readyState, 'closed');
      assert.equal(peerConnection!.closed, true);
      assert.equal(ws.readyState, 3);
    });
  });

  void test('stopSessionPing is a no-op when no probe is running', async () => {
    await withOobViewerScenario(({ driver }) => {
      assert.doesNotThrow(() => { driver.stopSessionPing('never-started'); });
    });
  });
});

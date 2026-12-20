# Timer owners: every raw timer in the engine dies with what it belongs to

## Status

Planned 2026-12-20. G1 design item 5 ("Timers bound to scopes") in [plan-file-sync.md](plan-file-sync.md), picked by
the developer as the next design item after engine-api-names.md (2026-12-20).

- **Branch:** `engine-structure` (all of G1 is on one branch, plan-file-sync.md decision 3). Engine only: neither game
  uses a raw timer (`grep -rnE "\b(setTimeout|setInterval|requestAnimationFrame)\(" source/game` finds none), so no
  game repo is touched.
- **Decided 2026-12-20:** Q1 (see "Decisions"): no new abstraction, each leak is fixed where it is by its owner.
- **Next:** Phase 1 (the network layer), in a fresh session.
- Line references are as of `f0b972a1`.

## Context

Researched 2026-12-20 from the code at `f0b972a1`. Nothing was run.

### What G1 item 5 assumed

"16 raw `setTimeout`/`setInterval` in the engine (7 in `NetworkDrivers.ts`); find which must die with a connection or
map and give them a `Scope`." `Scope` ([common/Scope.ts](../source/engine/common/Scope.ts)) exists, with `onDispose`
for engine code that holds something as long as a lifetime; the client has a module and a map scope
([ClientState.ts:47](../source/engine/client/ClientState.ts#L47), [:226](../source/engine/client/ClientState.ts#L226)),
the server the same ([Server.ts:138](../source/engine/server/Server.ts#L138), [:148](../source/engine/server/Server.ts#L148)).
There is no connection scope.

### Every timer, and who owns it

`grep -rnE "\b(setTimeout|setInterval|requestAnimationFrame)\(" source/engine source/shared --include='*.ts'`:

| Place | What | Owner and end | Verdict |
| :-- | :-- | :-- | :-- |
| [PeerRelay.ts:60](../source/engine/client/PeerRelay.ts#L60) | 8 ms pump of the remote players' packets | the page; `stop()` only on a server crash ([createBrowserClient.ts:149](../source/engine/bootstrap/createBrowserClient.ts#L149)) | **leak**: keeps pumping after `quit` (`ClientHost.Shutdown` shuts `net` and `Cmd` down under it) |
| [WorkerServerController.ts:225](../source/engine/client/WorkerServerController.ts#L225) | 20 ms steps of a bounded wait in `replaceWorker` | the awaiting call | fine; a hand-written `Q.sleep(20)` |
| [CL.ts:359](../source/engine/client/CL.ts#L359) | the `movearound` debug command | the connection: cleared by the command, by its own not-connected check and by `ClientState.clear()` ([ClientState.ts:125](../source/engine/client/ClientState.ts#L125)) | fine |
| [GL.ts:563](../source/engine/client/GL.ts#L563) | GL profiling printout, behind the constant `profileGL = false` ([:1271](../source/engine/client/GL.ts#L1271)) | none: never cleared, not in `GL.Shutdown` | **leak** (development builds that flip the constant only) |
| [SessionDiscovery.ts:446](../source/engine/client/menu/SessionDiscovery.ts#L446) | reconnect to the session list | its listeners; `#disconnect` clears it | fine |
| [ScreenFrame.ts:84](../source/engine/client/screen/ScreenFrame.ts#L84) | `requestAnimationFrame` per frame | the frame; checks `gl` for a shutdown | fine |
| [WorkerManager.ts:54](../source/engine/common/WorkerManager.ts#L54) | commented-out test code | nobody | delete (no commented-out code) |
| [server/Sys.ts:61](../source/engine/server/Sys.ts#L61) | REPL answer after 20 ms | the REPL call | fine; the REPL lives as long as the process |
| [NetworkDrivers.ts:764](../source/engine/network/NetworkDrivers.ts#L764) | `net_delay_send` per message (WebSocket) | none: not cleared when the socket closes | **leak**, and see "Jitter" below |
| [NetworkDrivers.ts:851](../source/engine/network/NetworkDrivers.ts#L851) | `net_delay_receive` per message (WebSocket) | none | **leak**, and see "Jitter" below |
| [NetworkDrivers.ts:1309](../source/engine/network/NetworkDrivers.ts#L1309) | ping of a viewer's out-of-band probe | the probe; `#TeardownViewerOobProbe` | fine, but `Shutdown` does not stop probes |
| [NetworkDrivers.ts:1439](../source/engine/network/NetworkDrivers.ts#L1439) | reconnect of the signaling socket, every 5 s | cleared only by `Listen(false)` ([:2598](../source/engine/network/NetworkDrivers.ts#L2598)) | **leak**, see "The joined client's signaling socket" |
| [NetworkDrivers.ts:1489](../source/engine/network/NetworkDrivers.ts#L1489) | the host's 30 s keep-alive to the master server | the hosted session; `#ForceClose` and `Listen(false)` | fine |
| [NetworkDrivers.ts:2217](../source/engine/network/NetworkDrivers.ts#L2217) | idle close of a host's out-of-band peer | the peer; `#CloseOobPeerConnection` | fine |
| [NetworkDrivers.ts:2460](../source/engine/network/NetworkDrivers.ts#L2460) | 5 s flush deadline of `Close` | the socket; checks `STATE_DISCONNECTING` before acting | fine |
| [ServerWorkerRuntime.ts:78](../source/engine/server/ServerWorkerRuntime.ts#L78) | 10 ms fallback frame timer of the server worker | the runtime; `stop()` | fine |
| [Navigation.ts:614](../source/engine/server/Navigation.ts#L614) | debug dots refresh | the navigation; `shutdown()` | fine since G1 bug 7 |
| [Q.ts:121](../source/shared/Q.ts#L121), [:130](../source/shared/Q.ts#L130) | `Q.yield`, `Q.sleep` | the awaiting call | fine |

So of the timers the item was about, the two that belong to a map or a connection (Navigation's, `movearound`)
already end with it. What leaks belongs to a socket, a driver or the page, which a `Scope` does not model: the fix is
the owner clearing its own timer (Q1).

### The joined client's signaling socket

`WebRTCDriver.Connect` ([:1067](../source/engine/network/NetworkDrivers.ts#L1067)) opens the driver's signaling socket
for a client joining someone else's game. When that client leaves, `#ForceClose`
([:2474](../source/engine/network/NetworkDrivers.ts#L2474)) sends `leave-session` and forgets the session, but the
socket stays open: only `Listen(false)` ([:2567-2604](../source/engine/network/NetworkDrivers.ts#L2567-L2604)) closes it
and cancels the reconnect, and a client never listens. When the master server drops the idle socket later, `onclose`
prints "Signaling connection closed unexpectedly" plus a warning and `#ScheduleReconnect` opens it again 5 s later, for
as long as the page lives. `Shutdown` ([:1055](../source/engine/network/NetworkDrivers.ts#L1055)) clears nothing either:
not the signaling socket, not the reconnect, not the viewer probes of `startSessionPing`.

While a client is connected the socket is still needed: a `peer-left` of the host arrives through it (tested in
`test/common/network-drivers.test.ts`, "WebRTCDriver joined client and peer-left").

### Jitter

The WebSocket driver frames a message as type and length, with no sequence number
([GetMessage, :700](../source/engine/network/NetworkDrivers.ts#L700)): it relies on the stream keeping order. With
`net_delay_send_jitter` or `net_delay_receive_jitter` set, each message gets its own random delay, so two messages
sent closer together than the jitter swap places, reliable ones included. A WebSocket is TCP: jitter on it should
mean a varying latency, not reordering. The cvars are debugging tools
([Network.ts:206-210](../source/engine/network/Network.ts#L206-L210)), so this has bitten nobody in play, but a
test run with jitter shows protocol errors that are not the code's.

## Goals

1. Every raw timer in the engine has an owner that clears it when the owner ends: a socket when it closes, a driver
   at `Shutdown`, the page's engine at `host.shutting-down`.
2. A client that left a WebRTC game keeps no signaling socket and no reconnect loop.
3. `net_delay_*_jitter` delays WebSocket messages without reordering them.
4. G1 item 5 is closed, with the reason it needed no `Scope`.

## Non-goals (this pass)

- A timer abstraction (`TimerGroup`, `Scope.timers`) or an ESLint rule against raw timers (Q1).
- A connection scope.
- `net_delay_*` on the WebRTC and loop drivers (they have none today).
- Timers in the master server (its own repository).

## Design

### A. WebSocket delays owned by the socket (Phase 1)

The WebSocket socket state ([`getWebSocketState`](../source/engine/network/NetworkDrivers.ts)) gets the pending
delay timers (a `Set` of handles) and, per direction, the time the last delayed message is due. A delayed message is
due at `max(lastDue, now + delay + jitter)`, so jitter varies the latency and never swaps two messages. Each timer
removes itself from the set when it fires; `Close` and the close and error handlers (`#OnCloseClient`,
`#OnErrorClient`, and the server's handlers in `#OnConnectionServer`) clear the set. A delayed send to a socket that
closed in between is dropped, as the socket drops it today; with no timer left it no longer runs at all.

### B. The WebRTC driver's signaling socket ends with the last thing that needs it (Phase 1)

- A private `#DisconnectSignaling()` takes the teardown `Listen(false)` does inline today (handlers detached, socket
  closed, reconnect cancelled) and `Listen(false)` calls it.
- `#ForceClose` calls it when the closed socket was a joined client's session socket and the driver is not hosting and
  has no other socket of its own still connecting or connected.
- `Shutdown` stops the viewer probes (`stopSessionPing` for each), closes the host's out-of-band connections, stops the
  keep-alive and calls `#DisconnectSignaling()`, before `super.Shutdown()`. `Network.Shutdown` closes the sockets
  first ([Network.ts:229](../source/engine/network/Network.ts#L229)), so the order holds.

### C. The page's own timers end at shutdown (Phase 2)

- **PeerRelay:** `createBrowserClient` stops the relay on `host.shutting-down` (the composition root built it, so it
  ends it there; `ClientHost` does not know the relay). `stop()` is already idempotent.
- **GL profiling:** the interval's handle is kept and `GL.Shutdown` clears it.

### D. Small cleanups found on the way (Phase 2)

- `WorkerServerController.replaceWorker` waits with `Q.sleep(20)` instead of its hand-written promise.
- `WorkerManager`'s commented-out dummy-worker block goes (no commented-out code).
- The rule goes into `.github/instructions/code-style-guide.instructions.md` under Conventions, one line: a raw
  `setTimeout`/`setInterval` needs an owner that clears it when the owner ends (a socket's close, a driver's
  `Shutdown`, `host.shutting-down`, a `Scope`'s `onDispose`).

## Phasing

1. **Phase 1, the network layer** (A, B). Tests first, each failing without its fix.
2. **Phase 2, the page and the cleanups** (C, D), and G1 item 5 closed in [plan-file-sync.md](plan-file-sync.md).

## Documentation

- Phase 1: [docs/webrtc.md](../docs/webrtc.md), "WebRTCDriver Implementation": the signaling socket's lifetime (open
  while hosting or joined, closed when the session ends, reconnects only then). The `net_delay_*` cvars are described
  only in their own help strings; the jitter one says "without reordering" from Phase 1 on. JSDoc of `Shutdown`.
- Phase 2: the code-style line (D). [plan-file-sync.md](plan-file-sync.md), G1 item 5 and Status.
- No `docs/events.md` change: `host.shutting-down` already exists and gets one more listener, no new event.

## Testing

- `test/common/network-drivers.test.ts` (Phase 1), with mocked timers (`node:test`'s `mock.timers`):
  - WebSocket: with jitter, two reliable messages come out in the order they were sent; after `Close`, no delayed
    timer is pending.
  - WebRTC: a joined client that disconnects closes the signaling socket and schedules no reconnect; a host's
    `Listen(false)` still does; `Shutdown` leaves no timer, probe or socket behind; a connected client whose signaling
    drops still reconnects (it needs `peer-left`).
- Phase 2: a test that the relay stops at `host.shutting-down` if the composition root's wiring can be reached from a
  test without the whole browser client; otherwise reasoned and said so. GL's interval is behind a constant: no test.
- Browser: Phase 1 needs a joined WebRTC game (a host page, a second page, the master server), which the headless setup
  may not reach; if not, say so and leave it for a live check by the developer. Phase 2: `quit` in a browser with a
  listen server running, no errors after it.

## Decisions

1. **Q1 (2026-12-20): fix each leak by hand, no abstraction.** Options were a hand fix with a written rule
   (recommended), a `TimerGroup` class held by every owner plus an ESLint rule against raw timers, or `Scope.timers`.
   Only two timers belong to a map or a connection and both end already; the leaks belong to sockets, a driver and the
   page, so a `Scope` is the wrong owner and a new class would wrap three `clearTimeout` calls.
2. **(2026-12-20, decided in planning, not a fork):** the joined client's signaling socket closes when its session
   socket does (B), and jitter keeps order (A). Both are fixes of behavior nobody wants, not choices.

## Open questions

None.

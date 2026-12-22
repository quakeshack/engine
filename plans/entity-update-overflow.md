# Entity updates when the datagram is full

## Status

G1 design item 8 of [plan-file-sync.md](plan-file-sync.md). Branch `engine-structure` (G1's own), engine only.
Written 2026-12-21; Q1 decided the same day (DarkPlaces-style priority). Phases 1 and 2 done and committed
2026-12-21, in one session at the developer's request (see the phase log). The plan is done, and with it G1 design
item 8. Left open: a browser run with enough entities to fill a datagram (none of the shipped maps does), and the
acknowledged deltas (non-goal, plan-file-sync.md G2).

## Context

`ServerMessages.writeEntitiesToClient` ([ServerMessages.ts:692](../source/engine/server/ServerMessages.ts#L692)) writes,
per client and frame, a delta of every entity against what the server believes that client holds
(`ServerClient.getEntityState`, one `ServerEntityState` per edict, advanced as soon as a delta is written). It goes in
two passes over the edicts in number order:

1. The PVS pass writes every edict in the client's fat PVS (plus the client's own edict and what hangs on it), and stops
   with a warning when `msg.hasRoom(16)` fails.
2. The free pass writes a free delta for every edict the PVS pass did not write.

The datagram is a fresh `SzBuffer(65536)` without `allowoverflow` ([:906](../source/engine/server/ServerMessages.ts#L906)),
filled with pings, expedited messages, client data, players, entities and then the frame's sounds and game events
(`server.datagram`, only when room is left).

What goes wrong once the entities do not fit (checked in the code 2026-12-21):

- **The entities the PVS pass did not reach are freed on the client.** The free pass cannot tell "not visible" from
  "did not fit", so they vanish for a frame and come back with a full delta (classname and all) the frame after, which
  makes that frame's packet bigger still.
- **It can throw.** A delta is often larger than 16 bytes (classname string, the game's `clientEntityFields`), and the
  free pass writes with no room check at all. `SzBuffer.allocate` throws `RangeError` without `allowoverflow`.
- **The order is edict number.** Under steady overload the high-numbered entities never get through, wherever they are.
- **Sounds and events go first when it is full.** The entities may fill the buffer to the end, so `server.datagram`
  (sounds, unreliable client events) is dropped exactly in the busiest frames, while an entity change could simply wait.
- **The datagram can be larger than its framing.** The WebSocket and loopback drivers frame a message with a 16-bit
  length ([NetworkDrivers.ts:808](../source/engine/network/NetworkDrivers.ts#L808)), so 65536 bytes go out as 0. The
  loopback driver throws `HostError` when an unreliable message does not fit its 64 KiB receive buffer, which already
  holds that frame's reliable message ([:592](../source/engine/network/NetworkDrivers.ts#L592)).
- **The warning prints every frame** for every client while it lasts.
- `writeDeltaEntity` sets `from.nextthink` on the baseline while writing
  ([:667](../source/engine/server/ServerMessages.ts#L667)). Harmless today because the baseline is overwritten right
  after; with a delta that is written and then not committed it would change the next frame's value.

What FTE and DarkPlaces do:

- FTE (`SVFTE_EmitPacketEntities`, `engine/server/sv_ents.c`): changes are tracked as pending bits per entity, written in
  edict order until the packet is full; what is left stays pending, and lost packets flag their bits again.
- DarkPlaces (protocol 5, `EntityFrame5_WriteFrame`, from memory, its source is not on this machine): the same pending
  bits, written by priority: new and removed entities first, then a priority from how close the entity is to the
  viewer, which grows every frame the change waits, so nothing starves.

Here the per-client baseline already does what the pending bits do: a delta that is not written leaves the baseline
alone, and the next frame's delta against it covers everything that changed since. Only the free pass has to learn the
difference.

## Goals

- An entity that does not fit is left as it is on the client and goes in a later frame, never freed for it.
- `writeEntitiesToClient` cannot throw on a full packet, in either pass.
- The frame's sounds and events keep their room; the terminator always fits.
- When it is full, what matters to the player goes first, and nothing waits forever (Q1).
- One warning per overflow streak, not per frame.
- No datagram larger than its transport's framing; the loopback drops an unreliable message it has no room for,
  as a lossy transport would, instead of throwing.

## Non-goals (this pass)

- **Acknowledged deltas.** The baseline advances when a delta is written, not when it arrives. A datagram lost on the
  WebRTC `unreliable` channel (unordered, `maxRetransmits: 10`) leaves the client behind until that field changes again.
  Fixing it needs sequence numbers and acks (FTE's resend bits, Quake 3's snapshots): a protocol change of its own,
  recorded in plan-file-sync.md G2.
- A rate limit or a smaller packet size (QuakeWorld's 1450 bytes, DarkPlaces' `rate`). The datagram stays at the
  framing's limit.
- `writePlayersToClient`: at most `maxclients` small updates, written before the entities.
- The allocations per entity per frame (`new ServerEntityState`, the string-keyed state map, the 64 KiB datagram per
  client per frame): not measured, not touched.
- The free delta for an edict the client never had (a fresh baseline is not free). It costs bytes in the first frame
  after connecting; Phase 2 puts those last.

## Design

### A. Pending instead of free

`#sentEdictNumbers` becomes `#visibleEdictNumbers`: every edict in the send set, written or not. The free pass frees
only edicts outside it. An edict in the set whose delta does not fit keeps its baseline, so its change is pending.

### B. Fitting a delta

Each delta is written into a scratch `SzBuffer` owned by `ServerMessages` (reused, `MAX_DATAGRAM` bytes), then copied
into the datagram if it fits within the budget, and only then is the baseline advanced. An empty delta advances the
baseline at once (nothing to send). Writing goes on after a delta that did not fit (a smaller one may), for every
entity: the scratch write costs what the direct write did. The free pass uses the same path.

`writeDeltaEntity` no longer writes to `from`: the start of the `nextthink` interval is a local.

### C. The budget

`writeEntitiesToClient(clientEdict, msg, reservedBytes)`: the entities may fill `msg` up to
`maxsize - reservedBytes - 2` (the terminating short). `sendClientDatagram` reserves `server.datagram.cursize`, so the
frame's sounds and events always go.

### D. The datagram size

`ServerMessages.MAX_DATAGRAM = 0xffff`, the largest length the stream drivers' 16-bit framing says. `LoopDriver`'s
`SendUnreliableMessage` drops a message that does not fit the receive buffer and returns as if sent (a lossy
transport), instead of throwing `HostError`; the reliable path keeps throwing.

### E. The warning

`ServerClient` remembers whether its last datagram left entities pending. The first frame of a streak prints one
warning with the number left pending; a developer message (`DPrint`) when it ends.

### F. Priority (Phase 2, Q1: DarkPlaces-style)

Before writing, the candidates (in the send set, or outside it with a baseline that is not free) are put into
`PRIORITY_LEVELS` (32) buckets of edict numbers, reused arrays, no sort; buckets are written from the highest level down,
edict order within one.

- Top level: the client's own edict and what hangs on it, an entity with `EF_MUZZLEFLASH` (a one-frame effect, cleared
  after this frame), an entity new to the client (baseline free or never sent), the removal of an entity the client
  shows.
- Otherwise: a base from the distance between the client's view origin and the entity's center (the middle of
  `absmin`/`absmax`, so brush entities count where they are), from 16 within 128 units down to 1 beyond 2048, plus the
  number of frames the entity's change has waited, capped one below the top.
- Lowest level: the free delta for an edict the client never had.

The waiting count lives on `ServerClient` (`pendingEntityFrames`, by edict number, cleared with the entity states): +1
for every frame a non-empty delta of that entity did not fit, 0 when it is written.

The distance is a send-priority heuristic, not a visibility or collision query, so the architecture rule against
distance checks for spatial queries on maps does not apply (said so when Q1 was asked).

## Phasing

1. **Correctness** (A to E): no freeing for lack of room, no throw, the budget with the reserve, `MAX_DATAGRAM`, the
   loopback drop, the warning, `writeDeltaEntity` not touching `from`. Edict order stays.
2. **Priority** (F).

## Documentation

- `docs/game-module-contract.md`, "Current behavior worth knowing": what happens to entity updates when a datagram is
  full (Phase 1), and in which order they go (Phase 2).
- JSDoc of `writeEntitiesToClient`, `writeDeltaEntity`, `MAX_DATAGRAM`, `LoopDriver.SendUnreliableMessage` (Phase 1),
  the priority (Phase 2).
- plan-file-sync.md: G1 design item 8, and the acknowledged deltas in G2.

## Testing

`test/physics/server-messages.test.ts`, `writeEntitiesToClient`, with a datagram too small for every entity:

- Phase 1: an entity that does not fit keeps its baseline and is not freed, and arrives in the next frame with room;
  a full packet does not throw (also with a delta larger than 16 bytes and with many free deltas); the reserve is left
  free; the terminator is there; one warning per streak.
- Phase 1: `test/common/network-drivers.test.ts` or the loopback's own test: an unreliable message that does not fit
  is dropped, the next one arrives.
- Phase 2: a near entity goes before a far one when only one fits; a far one that waited goes before a near one that
  just changed after enough frames; a removal goes before an update; a never-sent free goes last.

No browser run is needed for the logic; a scene with enough entities to overflow 64 KiB does not exist in the shipped
maps. Worth a look in a later run with Hellwave's waves at their largest.

## Decisions

1. (Q1, 2026-12-21) The order when full is DarkPlaces-style priority (F): new, removed, own and muzzle-flash entities
   first, then distance plus waiting time in buckets.

## Phase log

### What actually shipped in Phase 1 (2026-12-21)

- **Shipped** (committed on `engine-structure`):
  - `source/engine/server/ServerMessages.ts`: `writeEntitiesToClient(clientEdict, msg, reservedBytes)` records every
    edict of the send set in `#visibleEdictNumbers` (was `#sentEdictNumbers`, only what was written) and frees only
    edicts outside it. Every delta, update or free, goes through `#writeDeltaWithin`: written into `#deltaScratch`,
    copied when it fits below `maxsize - reservedBytes - 2`, and only then (or when empty) taken as what the client
    holds; otherwise it is pending (`DeltaOutcome`, a private `const enum`). The state capture moved into
    `#captureEntityState`. `#reportPendingEntityUpdates` warns at the start of a streak and prints a developer message
    when it ends. `sendClientDatagram` reserves `server.datagram.cursize` and builds the datagram with
    `ServerMessages.MAX_DATAGRAM` (`0xffff`). `writeDeltaEntity` no longer sets `from.nextthink`.
  - `source/engine/server/Client.ts`: `ServerClient.entityUpdatesPending`, cleared with the entity states.
  - `source/engine/network/NetworkDrivers.ts`: `LoopDriver.SendUnreliableMessage` drops a message the peer's receive
    buffer has no room for (returns 1) instead of throwing `HostError`; JSDoc says so.
- **Deviations:** B said writing stops once less room is left than the smallest delta; it tries every entity instead
  (simpler, and the scratch write costs what the direct write did). Design text updated.
- **Tests:** `test/physics/server-messages.test.ts`: `writeDeltaEntity` leaves `from` as it was; `writeEntitiesToClient`
  with a datagram too small for every update: the update that does not fit keeps the client's state and goes in the
  next datagram, a removal that does not fit waits, a new entity larger than the room left waits without a throw, the
  reserve is left free, one warning per streak. `test/common/network-drivers.test.ts`: the loopback drops an unreliable
  message it has no room for and carries the next. All 7 fail on the code before (run in a separate worktree; 5 of
  them threw `RangeError` or `HostError` there). `test/server/server-attachments.test.ts` passes the new argument.
  Last run: `npm test` 4080 of 4080, `npm run typecheck` 0 errors, ESLint clean on every changed file.
- **Verification:** unit tests only; no browser run (no shipped map overflows 64 KiB of entity updates).
- **Docs:** `docs/game-module-contract.md`, "Current behavior worth knowing" (a full datagram leaves updates for later);
  JSDoc of `writeEntitiesToClient`, `writeDeltaEntity`, `MAX_DATAGRAM`, `LoopDriver.SendUnreliableMessage`.
- **Left open:** the order is still edict number (Phase 2). A muzzle flash on an entity whose update waits is lost for
  that client (documented; Phase 2 puts such entities first).

### What actually shipped in Phase 2 (2026-12-21)

- **Shipped** (committed on `engine-structure`):
  - `source/engine/server/ServerMessages.ts`: `writeEntitiesToClient` sorts its candidates into
    `ENTITY_PRIORITY_LEVELS` (32) reused buckets (`#priorityBuckets`) and writes from the top down, so the two passes
    became one loop. `#updatePriority` gives the top level to the client's edict and what hangs on it, to an entity
    new to the client and to one with `EF_MUZZLEFLASH`; otherwise 16 at the viewer down to 1 (one level per 128
    units from the middle of `absmin`/`absmax`), plus the datagrams the update waited, capped at 30. A removal of an
    entity the client shows is top, the free of an edict the client never had is level 0; an edict already free on the
    client is skipped before any state is built. `#freeState` builds the free state.
  - `source/engine/server/Client.ts`: `ServerClient.entityUpdateWaits`, by edict number, cleared with the entity states.
- **Deviations:** none. Within one level the order is the order found (visible ones in edict order, then the frees),
  not strictly edict order as F said.
- **Tests:** `test/physics/server-messages.test.ts`, `writeEntitiesToClient` > `priority`: a near entity before a far one;
  a far one that keeps waiting gets through ahead of a near one; a removal before an update; a muzzle flash before a
  nearer move; the free of a never-had edict after every update. The first four fail on the Phase 1 code (separate
  worktree); the last held there already (the free pass came last) and guards the level. `server-attachments.test.ts`'s
  fakes have the new members. Last run: `npm test` 4085 of 4085, `npm run typecheck` 0 errors, ESLint clean on every
  changed file, both production builds succeed.
- **Verification:** unit tests only; no browser run.
- **Docs:** `docs/game-module-contract.md` (the order), JSDoc of `writeEntitiesToClient`, `#updatePriority`,
  `ENTITY_PRIORITY_LEVELS`.
- **Left open:** a browser run with a scene that fills a 64 KiB datagram (Hellwave's waves at their largest, or a test
  map with many monsters in view) to see the order at work; the levels (16, 128 units) are DarkPlaces-like guesses, not
  tuned. Acknowledged deltas stay a non-goal.

### After the pre-merge review (2026-12-22)

- **What was wrong:** design D left the loopback's receive buffer at 65536 bytes, shared by everything the peer has not
  read, with 3 bytes of header per message, while `MAX_DATAGRAM` is 0xffff. So in a single player game without a
  worker (`LoopDriver`), a datagram over 65533 bytes was dropped unseen after the server had already taken its entity
  states as sent (lost until those fields change again), and a datagram that did fit left no room for the frame's
  reliable message, which threw `HostError('LoopDriver.SendMessage: overflow')`; the same for any datagram and
  reliable message of more than 65530 bytes together (52000 and 14000). Main threw there too, but only this plan made
  a datagram that large an ordinary thing under load. Both reproduced in tests before the fix.
- **Shipped** (committed on `many-npcs`):
  - `source/engine/network/NetworkDrivers.ts`: `LoopDriver.HEADER_SIZE` (3), `MAX_MESSAGE_SIZE` (0xffff, what the
    16-bit length can say), `UNRELIABLE_ROOM` (one such message with its header) and `RECEIVE_BUFFER_SIZE` (twice
    that). The receive state counts the bytes of unreliable messages it holds (`unreliableLength`): they take at most
    `UNRELIABLE_ROOM`, the other half is for reliable messages only. A datagram of any size arrives when the peer read
    the ones before it, and the reliable message behind it always fits. `SendMessage` and `SendUnreliableMessage`
    share `#queue`. A reliable message over `MAX_MESSAGE_SIZE` throws (the larger buffer would otherwise take it with
    a length that wraps), an unreliable one is dropped.
- **What can still overflow, and when:**
  - Unreliable: a second datagram while the peer has not read the first is dropped when both exceed `UNRELIABLE_ROOM`,
    still returning 1 (`ServerMessages` knows only -1, "drop the client"; no driver reports a lost datagram). In
    process it does not happen in play: `ClientHost.Frame` reads everything before it runs the server's frame, the
    server does not run while the client is `connecting`, and while the client loads a map (`processingServerDataState`
    1, nothing is read) its server client is `CONNECTED`, not `SPAWNED`, so it gets no datagrams.
  - Reliable: the throw stays for reliable messages of more than `UNRELIABLE_ROOM` bytes together that wait unread,
    which takes a sender that does not ask `CanSendMessage` (`ServerClient.changelevel`, `PeerRelay`); every other
    sender has one in flight at most, and `ServerClient.message` holds 16000 bytes.
- **Tests:** `test/common/network-drivers.test.ts`: a datagram of `MAX_DATAGRAM` bytes arrives (and `MAX_DATAGRAM` is
  no more than `LoopDriver.MAX_MESSAGE_SIZE`); a reliable message arrives behind a datagram for 65533 and 16, 52000
  and 14000, `MAX_DATAGRAM` and 16000 bytes; four unread datagrams leave the reliable message its room and the room
  is back after reading; a datagram fits behind an unread reliable message; a message over the framing's limit throws
  (reliable) or is dropped (unreliable); a third unread reliable message of the largest size still throws. The first
  six failed on the code before (the last two guard the limits that stay). Run: that file and
  `test/client/client-connection.test.ts`, 155 of 155; ESLint clean on both changed files. `npm test` and `npm run typecheck`
  are run by the session that merges the fixes.
- **Left open:** `ServerMessages.MAX_DATAGRAM` and `LoopDriver.MAX_MESSAGE_SIZE` are two constants for the same
  16-bit framing (a test ties them; the WebSocket and WebRTC drivers frame the same way and check nothing). A dropped
  datagram stays unreported: acknowledged deltas, non-goal above.

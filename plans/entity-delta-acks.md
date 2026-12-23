# Acknowledged entity deltas: a lost or late datagram heals

## Status

Plan written 2026-12-23 on the branch `entity-delta-acks`, created from `dev/2.0` at `0ba6ad29`.

- **All phases are done** (0 to 5, 2026-12-23). Results at the end of this file. Phase 0 is `44b2aa41` here and
  `61d45dbd` on `main` (pushed), Phase 1 is `0f5391ee`, Phase 2 `e90172fc`, Phase 3 `6d6dce5a`,
  with `6fd6dfe` in id1 and `d0d43e4` in Hellwave, Phase 4 `8c273c6e`, Phase 5 the commit after it. Nothing from
  Phase 1 on is pushed, in none of the three.

Comes from G2 of [plan-file-sync.md](plan-file-sync.md) ("Acknowledged entity deltas") and is a non-goal of
[entity-update-overflow.md](entity-update-overflow.md). It changes the protocol, so it belongs in 2.0.0.

Q1 to Q3 decided the same day (see "Decisions").

- **Next:** the PRs, into `dev/2.0` of each repository, the two games first. id1's has to keep `6fd6dfe` (a merge commit, not
  squashed): the engine's pointer names it. What nobody has checked yet is under "Verification" and "Left open" of Phase 5.
- The protocol is 49 on this branch: a client and a server from before it refuse each other, so a dedicated server that
  still runs from an older build has to be rebuilt.
- Phases 0, 1, 2 and 4 are engine only. Phase 3 touches both games, which have a branch `entity-delta-acks` too, from
  their `dev/2.0` (id1 `9e8a9dd`, Hellwave `a88d897`), checked out in `source/game/`. The three belong together: an engine
  with `EventDelivery` does not type-check with a game that passes the boolean, nor the other way round. Push
  the games before the engine, whose pointer names id1's commit.

## Context

### What goes wrong

The server keeps, per client, what it believes the client holds of every entity (`ServerClient.getEntityState`) and sends
the difference. It takes a delta as held **once written** (`ServerMessages.#writeDeltaWithin`), not once it arrived. The
client's fields of the player (`clientdata`) work the same way: `writeClientdataToMessage` advances
`client.clientdataSnapshot` while writing.

That is right on the loopback, the worker channel and WebSocket, which lose and reorder nothing. A WebRTC game, the way
players join a listen server, sends datagrams on a data channel created with `{ ordered: false, maxRetransmits: 10 }`
([NetworkDrivers.ts:2130](../source/engine/network/NetworkDrivers.ts#L2130)):

- A datagram can be **lost** after ten retransmissions. That is rare.
- A datagram can be **late**: a retransmitted one arrives after newer ones. That takes a single lost packet. Nothing on
  the client notices: there is no sequence number, and `ClientMessages.parseTime` accepts a time that goes backwards.

Reproduced 2026-12-23 with throwaway code, the real writer (`writeDeltaEntity`) against the real parser
(`parseServerMessage`), one entity that moves from 0 to 50 to 100 and then stands still:

| Delivered | Entity ends at | Client's server time |
| :-- | --: | --: |
| 0, 1, 2, 3 (in order) | 100 | 4 |
| 0, 2, 1, 3 (one overtaken) | **50** | 4 |
| 0, 2, 3, 1 (one late) | **50** | **2** |
| 0, 1, 3 (the one with 100 lost) | **50** | 4 |

It stays there until that coordinate changes again. An entity that always moves heals by itself; a door, a corpse, a
picked-up item or a changed model does not.

An entity that leaves the view and comes back, with the removal lost, keeps every old value that happens to be a default
now: the new delta is made against an empty state and leaves defaults out. Reproduced: `skin` 2 and `effects` 8 stay, where
the server has 0 and 0.

What else is in the datagram:

| Part | Sent how | When lost |
| :-- | :-- | :-- |
| `svc.playerinfo` | whole, every datagram | the next one heals it |
| `svc.clientdata` | general part whole; the game's fields as a delta | the game's fields (health, items, weapon) stay wrong |
| entity deltas | delta | stay wrong |
| `svc.setangle` (teleport, spawn) | once | the player looks the wrong way |
| `svc.damage` | once | a missing flash |
| sounds, particles, `BroadcastClientEvent`, expedited `DispatchClientEvent` | once | gone |
| `svc.updatepings` | every second | the next one heals it |

The last-but-one row holds more than effects. Both games send **state** that way: id1's `INTERMISSION_START`, `STATS_INIT`,
`STATS_UPDATED`, `ITEM_PICKED`, `WEAPON_SELECTED` and `OBITUARY`, Hellwave's rounds, phases and squad counts
(`HellwaveStats.ts`). For `BroadcastClientEvent` there is no reliable variant at all (Q2).

### The other direction

The client sends `clc.move` on the same channel, once per rendered frame, with an 8-bit sequence. The server takes every
move as it comes (`Server.ReadClientMove`): a late one is run after newer ones, sets `client.cmd` and `v_angle` back, and
sets `lastMoveSequence` back, so the prediction replays commands the server already ran. A lost one loses its `impulse`
(a weapon switch) and its share of the movement (Q3).

### What there is to build on

- `clc.sync` is a time acknowledgement already: the client echoes the last server time once per rendered frame, in the
  **reliable** message, and the server derives the ping from it. An acknowledgement of datagrams replaces it.
- `Protocol.update_backup` (64) and `update_mask` are used nowhere, nor is `ServerClient.frames`. Both are leftovers of the
  QuakeWorld scheme this plan brings back.
- `status` prints a loss of 0 for everyone with a TODO ([ServerHost.ts:371](../source/engine/server/ServerHost.ts#L371)).

### What the other engines do

Read in their sources, 2026-12-23.

**Quake 2 and Quake 3: snapshots.** The server keeps the last frames it sent to each client (Quake 3: `PACKET_BACKUP` 32) and
writes each new one as the difference to the newest one the client acknowledged (`SV_WriteFrameToClient` in Quake 2's
`sv_ents.c`, `SV_WriteSnapshotToClient` in `sv_snapshot.c`). When that one is too old, it sends everything. The client keeps
the same frames, because it needs the old one to rebuild the new one (`CL_ParseSnapshot` drops the frame when it does not
have it). Late packets are refused by the netchan (`Netchan_Process`, `sequence <= chan->incomingSequence`).

**FTE: resend bits** (`sv_ents.c`, "replacement deltas"). The server keeps one state per entity and client, as we do, plus
the bits still to be sent (`pendingdeltabits`). Per datagram it logs which bits of which entity went out (`resend`). An
acknowledgement names the datagrams that arrived; every older one that did not is lost, and its bits are flagged again
(`SV_CSQC_DroppedPacket`). What goes out then is the **current** value. A datagram whose log slot is needed again counts as
lost (`SV_ReplaceEntityFrame`). An entity new to the client is sent as a reset (`UF_RESET`).

| | Quake 3's snapshots | FTE's resend bits |
| :-- | :-- | :-- |
| Healed after | the next datagram that arrives | a round trip and a server frame |
| Bytes without loss | every change repeated until acknowledged | every change once |
| Server memory | 32 states per entity and client | one, plus a log of small numbers |
| Client memory | 32 states per entity | none |
| A full datagram | the snapshot is all or nothing | what does not fit waits, as today |
| Fits our code | replaces both sides | keeps the writer, the parser and the priority order |

FTE's is what this plan uses (Q1). The priority order for full datagrams, the horde (a thousand entities per client) and a client that
writes deltas straight into its `ClientEdict`s all speak against snapshots.

### Found on the way

1. **A player's game fields vanish when they leave the view and come back, with nothing lost.** The client deletes
   `extended` when an entity is freed (`ClientEdict.freeEdict`), the server's record of it does not
   (`ServerEntityState.freeEdict` and `set` leave `extended` alone), so unchanged fields are not sent again. Reproduced:
   `{ items: 5 }` before, `{}` after. It affects `items` in id1 and `money`, `health` and `spectating` in Hellwave, on every
   transport, and `main` (1.4.0) has it too. A bug fix of its own commit, before Phase 1 (E).
2. **Every client is sent every player.** `writePlayersToClient` tests `clientEdict.isInPXS(pvs)`, the receiver's own edict,
   where it means `cl.edict`: always true. Costs bytes and tells a modified client where everyone is. From reading. Not
   fixed here: what the client does with a player state that stops coming has to be looked at first. Recorded in
   plan-file-sync.md (G2).
3. **A change in nothing but a game field is lost** (found 2026-12-23, in Phase 0). `writeDeltaEntity` returns "nothing
   changed" when no `u` bit is set, before it compares the game fields, and `#writeDeltaWithin` then takes the new state as
   what the client holds: the field is not sent later either, unless it changes again together with something else.
   Reproduced: `items` 5 to 6 on an otherwise unchanged player writes nothing. A player who stands still while their
   items or money change can be hit; a changed frame or think time hides it. `main` (1.4.0) has it too. *Fixed in
   Phase 2: the game fields have a `u` bit of their own. `main` still has it.*
4. **`status` shows too long a play time on a dedicated server** (seen in Phase 1's browser run: 1:47 for a client that had
   been there for 20 s). Not looked into and not fixed: `connecttime` is `NET.time` when the socket is made, which may be
   old if no server frame ran for a while.
5. **An entity that moves less than 0.01 units per frame never moves on the client** (from reading, in Phase 2).
   `#writeDeltaWithin` takes the new state as held also when the difference was too small to send, so slow movement
   never adds up to a change. Under 0.2 units per second at 20 frames, so hardly visible. Not fixed: skipping the copy also
   changes from when the next think interval counts. `main` has it too.
6. **Hellwave's squad counts are 0 until somebody dies or leaves** (seen in Phase 3's browser run). `GameManager.checkSquadStatus`
   runs on a death and a disconnect only, so a joining player is sent 0 of 0. Nothing in
   the HUD draws them. Not fixed.
7. **An event for each of many things can drop every client.** A client's reliable message holds 16000 bytes and an
   overflow drops the client; `STATS_UPDATED` for a killed monster is about 26 bytes, so some 600 kills in one frame would do
   it. Not a new limit: the shared buffer they went into before held 16384 bytes and threw instead. No case in the
   games is known that kills that many at once. Calculated, not reproduced. The contract page warns of it.
8. **A tap on attack that is shorter than a server frame can go unnoticed** (from reading, in Phase 4). The server runs the
   movement of every command, but the game's `PlayerPreThink` runs once per frame and sees only the buttons of the last command
   that came in. At 60 commands per second and 20 frames that is one command of three. On every transport, with nothing
   lost, and `main` has it too. QuakeWorld runs the game's think once per command. Not reproduced, not fixed.
9. **The browser queues what a lossy network does not take** (measured in Phase 5). SCTP slows down on loss like TCP, and
   an unreliable channel still queues everything it is given: at 5 % loss and a round trip of 60 ms, datagrams of 3 kB at 60 per
   second were 5 s old on average after 25 s, and getting older. `main` has it too. *Fixed in Phase 5 (decision 5).*

## Goals

- After a loss or a reordering, every entity and every `clientdata` field is right again within a round trip and two server
  frames, without having to change first.
- A late datagram never overwrites newer state, and server time never goes backwards on the client.
- Nothing is sent twice when nothing is lost: the bytes per datagram stay as they are, but for a header of 3 bytes.
- What must arrive arrives (Q2).
- `status` shows the real loss, and the ping no longer needs a reliable message per rendered frame.
- The server's budget of [many-npcs.md](many-npcs.md) holds: 25 ms with 1000 monsters and 4 players (22.0 measured there).

## Non-goals (this pass)

- Snapshots, lag compensation, a rate limit, a smaller datagram, fragmenting.
- Sounds and particles stay unreliable. A lost `svc.stopsound` of a looping sound leaves the loop running, as today.
- `writePlayersToClient` (found on the way, 2).
- Demos of older protocols: they no longer play, as after every protocol change.

## Design

### A. A sequence number per datagram

`svc.datagram` (113) is the first message of every datagram `sendClientDatagram` builds: a `uint16` sequence, counted per
connection and never reset while it lasts. A message without it (the reliable ones, the "Server is full" refusal) is taken
as it comes. It is a message of its own and not a part of `svc.time`, because `spawn` sends `svc.time` in a reliable message
too ([ServerHost.ts:768](../source/engine/server/ServerHost.ts#L768)).

`source/engine/network/DatagramAcks.ts` (new) holds what both sides must agree on, as `SoundMessage` and `PrecacheMessage`
do: writing and reading the header and the acknowledgement, and comparing sequences across the wrap.

The client (`ClientDatagrams`, new, owned by `ClientConnection`) refuses a datagram that is not newer than the newest one it
took: `parseServerMessage` drops the whole message before anything else sees it.

`serverdata` carries the sequence the next datagram will have. The client refuses everything before it, so that a late
datagram of the last map cannot write its entities into the new one: `serverdata` comes on the other, reliable channel, and
the two are not ordered with each other.

### B. Acknowledgements

`clc.ack` goes out in front of `clc.move`, in the same unreliable message, when a datagram was taken since the last one: the
newest sequence (`uint16`) and 32 bits for the 32 before it, 7 bytes with the opcode. Each arrival is named in many
acknowledgements, so losing one costs nothing. (FTE lists each arrival once; a lost list makes the server resend for
nothing.) A page that was in the background takes many datagrams in one frame: it writes one `clc.ack` per 33 of them.

A datagram the client refused as late is not named, so "older than the newest acknowledged one and not named" means exactly
"was not and will not be applied".

### C. What a datagram carried

`source/engine/server/DatagramLog.ts` (new), one per `ServerClient`, a ring of `Protocol.update_backup` (64) records, 3.2 s
at 20 frames per second. A record has the sequence, when it was sent, and:

- per entity written: its number, its `u` bits, its `sequenceField` bits and its game field bits, in number arrays that are
  reused (`length = 0`), no object per entity;
- the bits of the `clientdata` fields it carried.

`acknowledge(newest, bits)` settles every record up to `newest` as arrived or lost. A record whose slot is needed again
counts as lost (FTE's `SV_ReplaceEntityFrame`): resending the current value is harmless.

`ServerClient.clear()` and `changelevel()` empty the log; the sequence goes on.

### D. Resending

A lost record is turned into work for the next datagram:

- **Entity fields:** its bits are added to the entity's *forced* bits. `writeDeltaEntity` gets them as a parameter and writes
  a forced field even if it did not change, with its current value. They are cleared when the delta is written, and stay when
  it does not fit, like any pending change. The free pass looks at forced bits too, so a lost removal is sent again.
  `u.nextthink` is not forced: it is an interval from the moment it was sent.
- **`clientdata` fields:** their entries are deleted from `clientdataSnapshot`, and the next datagram sends them.
- **A muzzle flash** is not repeated: what is resent is the current `effects`, without the flash. That also takes back a flash
  whose end was lost.

The wire format of an entity delta changes only for the game fields (E).

### E. An entity new to the client starts empty

*Shipped without `u.reset`: `u.classname` says it, and bit 18 is `u.gameFields` (deviations of Phase 2).*

`u.reset` (bit 18): the client frees what it holds under that number (`ClientEdict.freeEdict`) before it reads the rest. The
server sets it whenever its record of the entity is free or was never sent, so a first delta is complete by itself, whether
or not the removal before it arrived. A lost first delta is sent again in full, with the bit.

Found on the way, 1 is fixed separately and first: `ServerEntityState.freeEdict` empties `extended`, and `set` takes the
other state's `extended` as it is instead of merging it.

### F. View angles

`svc.setangle` gets a serial byte in front of the angles. The server repeats the message in every datagram until one that
carried it is acknowledged; the client applies a serial once. So the angles still arrive with the teleport they belong to,
and a lost datagram costs a frame, not the turn. The one in the reliable `spawn` reply uses the same format.

FTE repeats its base angles until acknowledged in the same way (`svcfte_setanglebase`). Plain resending would turn the player
back a round trip after they looked elsewhere, and the reliable channel would part the angles from the new position.

### G. Loss and ping

`DatagramLog` counts the last 64 settled records: `status` prints the lost ones in percent. The ping is the time from
sending a datagram to its acknowledgement, on the wall clock, averaged over the last 16 as today. `clc.sync` and
`ServerClient.sync_time` go, and with them one reliable message per rendered frame.

### H. Events that must arrive (Q2)

`BroadcastClientEvent` and `DispatchClientEvent` take a delivery instead of the `expedited` boolean, an enum in
`source/shared/`:

| `EventDelivery` | Today | For |
| :-- | :-- | :-- |
| `reliable` | `DispatchClientEvent(player, false)`; a broadcast has none | state: arrives once, in order |
| `expedited` | `true` | short-lived, in front of the entities |
| `effect` | `BroadcastClientEvent(false)` | effects, dropped first from a full datagram |

`false` means "reliable" for one player and "droppable effect" for everyone today, which the enum also ends. Both games then
send their state events as `reliable`.

Resending a lost event in the engine was considered and rejected: an older `STATS_UPDATED` would arrive after a newer one
and set the counter back.

### I. Moves (Q3)

QuakeWorld's way: `clc.move` carries the last three commands instead of one, and the server runs those that are
newer than `lastMoveSequence` (8 bits, compared across the wrap). A late message runs nothing twice and sets nothing back, and a
lost one is made up for by the next. A message grows from 17 to about 44 bytes, less with `writeDeltaUsercmd`, which `MSG.ts`
has already.

*Shipped with `writeDeltaUsercmd`: 20.5 bytes on average, 23 at most in the case measured (results of Phase 4).*

### J. Testing against a bad connection

- `test/support/lossyChannel.ts` (new): the real `ServerMessages` and the real client parser, with a script that says which
  datagrams and which acknowledgements arrive, and in which order. It is the throwaway code of "What goes wrong" made
  permanent.
- `net_fakeloss` (FTE's name and scale, 0 to 1, a cheat): `NET.SendUnreliableMessage` drops that share of the unreliable
  messages, on every driver, so a loss can be tried out in single player as well. The server worker has a `NET` of its own; the
  phase makes sure the value reaches both.
- The channel's `maxRetransmits: 10` was right as long as late was better than never. Once late datagrams are refused, most
  retransmissions are wasted, but 0 would lose a large datagram with any one of its packets. Phase 5 measures it and decides.
  *It is 0, and the driver drops what the browser cannot send in time (results of Phase 5).*

## Phasing

One branch, one protocol number (49, taken in Phase 1): nothing between the phases is released.

0. (done) **The `extended` bug** (found on the way, 1): one commit with a test that fails without it.
1. (done) **Sequences and acknowledgements** (A without refusing, B, C without the entity logs, G, the test channel): the server
   knows what arrived, `status` shows it, `clc.sync` is gone. Late datagrams are still applied, as before.
2. (done) **Resending** (A's refusal, C, D, E, F, and found on the way, 3): state heals.
3. (done) **Events that must arrive** (H), engine and both games.
4. (done) **Moves** (I).
5. (done) **Measure and tune** (`net_fakeloss`, `maxRetransmits`, the horde benchmark in full, two players over WebRTC).

## Documentation

- Phase 1: `docs/webrtc.md` (the two channels, what is numbered and acknowledged), `docs/server-worker.md` (the paragraph on
  the ping, which describes `clc.sync`), JSDoc of the new classes.
- Phase 2: `docs/webrtc.md`; `docs/client-entities.md` if `u.reset` changes when a handler's `spawn` runs; JSDoc of
  `writeDeltaEntity` and `writeEntitiesToClient`.
- Phase 3: `docs/game-module-contract.md`, `GameInterfaces.ts`, each game's own docs where they name the flag.
- Phase 4: `docs/webrtc.md`, JSDoc of `MoveMessage` and `Server.ReadClientMove`.
- Phase 5: `net_fakeloss` where the `net_*` variables are described (none of the `docs/` does today; its description string at
  the least).
- `docs/events.md`: not affected, no event bus event changes.
- plan-file-sync.md: G2's entry, with the last phase.

## Testing

- Phase 0: `test/physics/server-entity-state.test.ts`, and a round trip from writer to parser: fields are back after leaving
  the view.
- Phase 1: header and acknowledgement round trips, the wrap at 65535, more than 33 datagrams in one frame, records settled as
  arrived, lost and overwritten, a lost acknowledgement that costs nothing, ping and loss in `status`.
- Phase 2, over the test channel: the four rows of the table above end at 100; a lost removal with and without a return; a lost
  first delta; a lost `clientdata` field; a flash that is not repeated; forced bits that wait for a full datagram; a late datagram
  of the last map; angles applied once. A run of some thousand random steps (fixed seed, loss and reordering), after which the
  client holds what the server has.
- Phase 3: each state event of both games goes out reliably.
- Phase 4: a late move runs nothing twice; a lost move's `impulse` arrives; the wrap.
- Phase 5: `scripts/measure-horde.mts` (its stub clients acknowledge since Phase 2). In a browser: a
  game with `net_fakeloss 0.2`, then two pages over WebRTC (needs the signaling server; ask before a GPU run).

## Decisions

1. (2026-12-23, Q1) **FTE's resend bits**, not Quake 3's snapshots.
2. (2026-12-23, Q2) **A delivery enum** (`reliable`, `expedited`, `effect`) replaces the `expedited` boolean of
   `BroadcastClientEvent` and `DispatchClientEvent`, and both games' state events become reliable (Phase 3).
3. (2026-12-23, Q3) **Redundant moves are part of this plan** (Phase 4).
4. (2026-12-23, Phase 5) **The move sequence stays at 8 bits**, starting over on every map. With `maxRetransmits: 0` its limit
   can be reached, and cost a third of a second at most in the measurements.
5. (2026-12-23, Phase 5) **The WebRTC driver drops unreliable messages while more than 4000 bytes wait to be sent.** Not in the
   plan before; without it the first goal does not hold for large datagrams on a lossy connection.

## Open questions

None.

### What actually shipped in Phase 0 (2026-12-23)

- **Shipped**: `ServerEntityState.set` takes the other state's `extended` as it is, `freeEdict` empties it. Committed as
  `44b2aa41` on `entity-delta-acks` and cherry-picked to `main` as `61d45dbd`, pushed.
- **Tests**: two in `test/physics/server-entity-state.test.ts` and a round trip from writer to parser in
  `test/client/client-server-command-handlers.test.ts` (fields are back after leaving the view). All three fail
  without the fix, on both branches. On the branch 4151 tests passed, on `main` 3686; typecheck and ESLint clean on both.
- **Verification**: tests only, no browser run of its own.
- **Left open**: found on the way, 3.

### What actually shipped in Phase 1 (2026-12-23)

- **Shipped**: protocol 49. Committed on `entity-delta-acks`, not pushed.
  - `network/DatagramAcks.ts`: the header (`svc.datagram`, 113), the acknowledgement (`clc.ack`, 9), and comparing
    sequences across the wrap.
  - `client/ClientDatagrams.ts`, owned by `ClientConnection` (`datagrams`): what was taken. `svc.datagram` feeds it,
    `svc.serverdata` starts it over, `ClientInput.SendMove` writes its acknowledgements in front of the move.
  - `server/DatagramLog.ts`, one per `ServerClient` (`datagrams`): arrived, lost, overwritten; `ping` and `loss`, which
    `status`, the `ping` command and `svc.updatepings` show.
  - Gone: `clc.sync`, `ServerClient.sync_time`, `ping_times`, `num_pings` and the unused `frames`.
  - `test/support/lossyChannel.ts`: `withLossyChannel`, a server with a player and one more entity, and its client, with the
    test saying which datagrams and acknowledgements arrive and in which order.
- **Deviations**:
  - `serverdata` carries the next sequence already (the plan had it with the refusing), because the client needs it to know
    where counting starts, on a new connection too.
  - At most three `clc.ack` go out at once, not one per 33 datagrams without a limit: they reach further back than the 64
    records of the server, and a page that was hidden for minutes would otherwise send kilobytes that say nothing.
  - The ping is measured from the newest datagram of each acknowledgement only. The others waited for it (a lost
    acknowledgement, several datagrams in one frame) and would make it too long.
  - The ping averages the round trips there are; before, missing ones counted as 0.
  - `changelevel()` drops the open records and keeps ping and loss; `clear()` drops both. The sequence goes on in both.
  - A late datagram is still applied (as planned), but it counts as lost: it is never named.
- **Tests**: new `test/common/datagram-acks.test.ts`, `test/client/client-datagrams.test.ts`,
  `test/server/datagram-log.test.ts` and `test/client/datagram-delivery.test.ts` (over the test channel); additions to
  `client-input`, `client-server-command-handlers` and `server-host` (`status`, `ping`). Last run: 4183 tests passing (3639
  engine, 544 games), typecheck at zero, ESLint clean on `source/engine` and `test`.
- **Verification**: in a browser with software GL, one run: single player (server in the worker) and a scratch dedicated
  server over WebSocket. Both load and play, no protocol errors; `status` shows a ping of 113 to 193 ms at 75 to 100 ms a
  frame and a loss of 0, also after a five second pause and a `changelevel` (single player). **Not checked**: WebRTC, real loss
  (both connections were local, so a loss above 0 was only seen in tests), a real GPU.
- **Docs**: `docs/webrtc.md`, `docs/server-worker.md`, JSDoc of the new classes, the loss entry of plan-file-sync.md.
- **Left open** for Phase 2:
  - `handleDatagram` (`ClientServerCommandHandlers.ts`) has the TODO for refusing. `ClientDatagrams.take` returns nothing yet;
    it already knows a late one.
  - `DatagramLog.record` is called after the datagram was sent; what it carried has to be collected while it is written.
  - The stub clients of `scripts/measure-horde.mts` never acknowledge. Harmless now, but once a lost datagram is sent
    again the benchmark measures nothing but resending. Phase 5 has this listed, Phase 2 needs it if it measures.
  - Found on the way, 3.

### What actually shipped in Phase 2 (2026-12-23)

- **Shipped**: a lost or late datagram heals. Committed on `entity-delta-acks`, not pushed. Still
  protocol 49, but not compatible with a build of Phase 1.
  - `client/ClientDatagrams.isLate`, asked by `parseServerMessage` before anything of the message is applied.
  - `server/DatagramContents.ts` (new): what a datagram carried, kept by each record of `DatagramLog` (`open()` before
    writing, `record()` after sending). The log tells a `DatagramOutcome` what became of it.
  - `server/PendingResends.ts` (new), `ServerClient.resends`: the lost fields of entities and `clientdata`, and the turn of
    the view that is repeated until it arrived.
  - `ServerMessages.writeDeltaEntity` takes the lost fields; `writeEntitiesToClient` and `writeClientdataToMessage` note what
    they write. `svc.setangle` has its serial byte.
  - Found on the way, 3 is fixed.
- **Deviations**:
  - **No `u.reset`.** It would have been set exactly when `u.classname` is, so the class name is the mark: the client frees
    what it holds before it reads the rest. That also covers a slot that another class takes over between two datagrams, whose
    old game fields stayed on the client before.
  - **`u.gameFields` (bit 18), and a byte that names the class.** Not in the plan, and needed: the reader decided by the
    entity's class whether game fields follow and how wide their bits are. With the first update lost and the second one
    there, it did not know the class and read the rest of the datagram wrongly. It now leaves out fields of a class the
    entity is not (yet) of. This also ended a mismatch for a class with exactly 16 fields (the sign bit of the short).
  - **A removal carries only the empty class name and `free`**, not every field back at its default.
  - **A client that acknowledges nothing for 64 datagrams is not sent anything again until it is heard.** Otherwise a page in
    the background, which loses nothing, would get every field again every 3.2 s, and those again.
  - Lost `clientdata` fields are bits in `PendingResends`, not entries deleted from `clientdataSnapshot`.
  - A sequence or model that is sent again takes the game's `animtime` along: the client stamps its own when either changes.
  - `sendClientDatagram` asserts that the client has spawned, where it built a datagram and did not send it. Nothing
    called it that way.
  - Outside the plan: `FirstPersonView.CalcRefdef` made the view NaN until the player's own entity had its first
    update. From reading older than this branch, but a lost first datagram makes it easy to hit.
- **Tests**: new `test/client/datagram-resending.test.ts` over the test channel: the four rows of the table, lost removals, first
  updates, game fields, flashes, turns, a silent client, and 3000 random steps with a fifth lost and a fifth late (three
  seeds; 60 were run once). Additions to `server-messages`, `client-server-command-handlers`, `view-refdef` and
  `protocol`. Breaking twelve parts of the implementation one at a time made a test fail each time but one, the class check
  of the game fields, which then got a test. Last run: 4210 tests passing (3666 engine, 544 games), typecheck at zero, ESLint clean on `source/engine`, `test` and `measure-horde.mts`.
- **Measured**:
  - Bytes, the old writer against the new one on the same 2000 frames of 30 entities, nothing lost: 361.7 to 345.7 bytes per
    datagram with all of them moving, 121.8 to 117.4 with most standing still.
  - Horde, `monsters=1000 clients=4 frames=300 pace=fast`, two runs each: sends 1.32 and 1.31 ms before, 1.33 and 1.49 ms
    after; the whole frame 12.3 and 11.0 before, 11.9 and 13.2 after. Too few runs to tell a small cost from the spread, and
    only about 650 of the 1000 monsters found room, so this is not the budget's measurement, which is Phase 5's.
- **Verification**: in a browser with software GL. Single player (`e1m1`, `changelevel e1m2`): no protocol error, loss 0, the
  view turned once by each spawn. A scratch dedicated server behind a proxy that dropped 20 % of the unreliable messages
  and held back another 20 % in both directions: stayed connected over 29000 messages, `status` showed 31 to 59 % loss
  (43 on average, 40 expected; not looked into), and health, ammo, items and monster origins agreed with the server once things
  stood still; respawn and `changelevel` turned the view once. The NaN view above came out of this run; its fix is only covered
  by the unit test. **Not checked**: WebRTC, a second player, a door, mouse look, a real GPU.
- **Docs**: `docs/webrtc.md`, `docs/client-entities.md` (when a handler is spawned), JSDoc.
- **Left open**:
  - For Phase 3: events are still lost with their datagram, and a late one is now refused with it, state events included.
  - Found on the way, 5. Whether 3 and the NaN view are worth a fix on `main` is the developer's call.
  - The proxy was a throwaway script. `net_fakeloss` (Phase 5) replaces it.

### What actually shipped in Phase 3 (2026-12-23)

- **Shipped**: an event that must arrive arrives. Committed on `entity-delta-acks` in the engine, id1
  (`6fd6dfe`) and Hellwave (`d0d43e4`), not pushed. No change of the wire format, still protocol 49.
  - `source/shared/EventDelivery.ts` (new): `reliable`, `expedited`, `effect`. `BroadcastClientEvent` and
    `DispatchClientEvent` take it in place of the boolean, without an alias.
  - A reliable broadcast goes straight into each client's reliable message, not into `reliable_datagram`, which is appended
    at the end of the frame: a `STATS_INIT` and a `STATS_UPDATED` of one frame would change places there.
  - id1: the stats, `ITEM_PICKED`, `WEAPON_SELECTED`, `OBITUARY`, `INTERMISSION_START` and the text of an item (`HUD_MESSAGE`) are
    reliable, the `EMIT_*` events effects. `PlayerEntity.dispatchExpeditedEvent` is gone, `dispatchEvent` is the one way.
  - Hellwave: everything in `HellwaveStats.ts` is reliable. `NAV_HINT`, `MONEY_UPDATE` and `BUY_MESSAGE` were.
- **Deviations**:
  - **`ServerClient.joined` and `svs.iterateJoinedClients()`** (new): reliable broadcasts go to a client from its `spawn` on, not
    from `begin`. The game tells a player how things stand in `PutClientInServer`; what changed between that and `begin`
    was never sent to them, before this plan either. Before `spawn` a client has no game to hand an event to, so
    `DispatchClientEvent` drops one then. A level change ends it, so what a map broadcasts while it spawns its entities (each
    Hellwave monster) does not pile up in front of its `serverdata`.
  - **`DispatchClientEvent` does not take `effect`** (a type error): one player has no buffer behind the entities, and nothing
    needs one.
  - Outside the plan: **`PlayTrack` is reliable** (`svc.cdtrack`). It was in the droppable part of the datagram and is sent
    once, so losing it left the wrong music on.
  - Outside the plan: `ServerClient.clear()` and `changelevel()` empty `expedited_message`. What was left in it went to the next
    map, or to the next player in the slot.
  - Nothing in the two games is `expedited` now. The engine keeps it (reliable sounds aside, `startSound` uses the same buffer).
- **Tests**: `game-apis` (who gets a reliable broadcast, its order with events for one player, the two unreliable buffers, a
  player who has not joined, `PlayTrack`), `server-host` (`spawn`: told what changes before `begin`; nothing of the last map or
  the last player), id1's `player-lifecycle` (intermission, obituary, pickup) and the stats tests of both games. Last run:
  4220 tests passing in `npm test`, which includes the 547 of the games, typecheck at zero, ESLint clean on
  `source/engine/server`, `source/shared`, `test` and both games.
- **Verification**: in a browser with software GL, one run. id1 single player: level stats from the start, a pickup reported
  once, a kill counted, intermission at the exit, the next map's stats, two `changelevel`, the CD track number right on the client.
  Hellwave as a listen server (`hw_e1m2`): round, countdown and money after joining, the change to the normal phase, the
  monster count. A scratch dedicated server over WebSocket: joining only. No protocol error, nobody dropped. **Not checked**:
  a lossy connection (nothing was lost in these runs, so that a reliable event survives a loss rests on the unit tests and
  the channel), WebRTC, a second player, joining a running round, buying, `NAV_HINT`, the finale, audible music, a real GPU.
- **Docs**: `docs/game-module-contract.md`, `docs/webrtc.md`, both games' `docs/events.md`, JSDoc.
- **Left open**:
  - `INTERMISSION_START` is no longer in the datagram with its server time: the client takes the map's time when the event
    arrives, so after a loss it can be a round trip late. From reading.
  - Found on the way, 6 and 7.
  - For Phase 5: try the intermission and Hellwave's phases with `net_fakeloss`, and with two players over WebRTC.

### What actually shipped in Phase 4 (2026-12-23)

- **Shipped**: a lost move is made up for, a late one does nothing. Committed on `entity-delta-acks`, not pushed. Engine only,
  still protocol 49, but not compatible with a build of Phase 3.
  - `network/MoveMessage.ts` (new): `clc.move` is the sequence of the newest command, a count and one to three commands, oldest
    first, each as the difference to the one before it (`writeDeltaUsercmd`). It also compares sequences across the wrap.
  - `ClientInput.SendMove` takes the commands from the prediction's `cmdBuffer`.
  - `Server.ReadClientMove` runs those newer than `lastMoveSequence`. A malformed or cut off move drops the client, as an
    unknown command does.
  - `scripts/measure-horde.mts`: its stubs send three commands too, and count from 1 (0 is never newer than the start).
- **Deviations**:
  - **A count byte.** The client never sends its first two commands of a map, which may hold input meant for the last one.
    Without a count the first messages would have repeated them.
  - **No moves from a client that has not spawned.** Both sides start the sequence over on a map change, and the server
    used to read what was left of the last map afterwards. That healed with the next move before; now a leftover
    with sequence 100 would have kept the player standing until the new map had counted past it, on every transport.
- **Tests**: new `test/common/move-message.test.ts` and `test/client/move-delivery.test.ts`, the real `SendMove` against the real
  `ReadClientMessage` over the test channel (`sendMoves` and `deliverMoves` are new): lost, late, doubled, three in a row, the
  impulse, the first two of a map, a move of the last map, and 2000 random commands with a fifth lost and a fifth late (three
  seeds). `test/physics/server.test.ts` reads real messages now. Breaking eleven parts of the implementation one at a time made a
  test fail each time. Last run: 4243 tests passing (3696 engine, 547 games), typecheck at zero, ESLint clean on
  `source/engine`, `test` and `measure-horde.mts`.
- **Measured**: 11 bytes standing still, 20.5 on average and 23 at most with a synthetic turn in most frames (17 before, always). The
  horde script ran once with 22 monsters to see that it works; its numbers say nothing.
- **Verification**: in a browser with software GL (about 10 frames per second), id1. Single player: walking and stopping (client and
  server agree at rest), jumping, weapon switches, `changelevel` and `restart` five times (the player moves 331 to 359 ms after
  the key), two wraps past 255, pause. A scratch dedicated server behind a proxy that dropped 20 % of the client's
  unreliable messages and held back another 20 %: three runs of 20 s without a disconnect or protocol error, at rest both sides
  agree; 29 of 30 weapon switches took effect (the one missing had all three messages lost or late), 30 of 30 with the other
  direction lossy too. **Not checked**: WebRTC, a real GPU, mouse look, attack and use, Hellwave, an impulse during a
  pause, the old build for comparison.
- **Docs**: `docs/webrtc.md`, JSDoc; a warning about a symlinked `data/` in `docs/browser-verification.md`.
- **Left open**, for Phase 5:
  - **The limit of 8 bits.** After 129 to 255 messages lost in a row (129 are 2.1 s at 60 frames per second, 0.9 s at 144) the next
    ones look old, and up to 127 of them are refused: the player stands still for as long again. Measured over the test
    channel: 129 lost, 127 refused; 200 lost, 56 refused. Before this phase the first move to arrive healed it. 16 bits would end
    it, for one byte more in `clc.move` and in `clientdata`, but then the sequence should go on across maps: a move of the
    last map that arrives after `begin` could otherwise block the new one for far longer than 127 commands, which is the most
    now. To decide once `maxRetransmits` is measured, which says how likely such a run of losses is.
  - Found on the way, 8.

### What actually shipped in Phase 5 (2026-12-23)

- **Shipped**: a bad connection can be tried out, and the data channel is tuned. Engine only, no change of the wire format,
  still protocol 49. Committed on `entity-delta-acks`, not pushed.
  - `net_fakeloss` (0 to 1, a cheat) in `NET.SendUnreliableMessage`, on every driver. The page and the server worker share the
    value, as they do every variable both register.
  - `NET.RelayUnreliableMessage` (new), used by `PeerRelay`: what the page passes on for a remote player is not lost a second time.
  - `WebRTCDriver.UNRELIABLE_CHANNEL_OPTIONS`: `maxRetransmits` is 0, was 10.
  - `WebRTCDriver.MAX_UNRELIABLE_BACKLOG` (4000 bytes, decision 5).
- **Deviations**:
  - Outside the plan: **`ServerCvarSync` lets a cheat variable go back to its default without cheats.** The page resets them when
    `sv_cheats` goes off, the worker refused that as a cheat and sent the old value back.
  - `net_fakeloss` loses on sending only, where FTE's does on receiving as well: each side sets its own.
- **Tests**: `network` (the share, 0 and 1, reliable messages, a closed connection), `peer-relay` (lost once), `server-cvar-realms`
  (the reset, over a real worker), `network-drivers` (the backlog). Breaking five parts of the implementation one at a time made a
  test fail each time. Last run: 4252 tests passing (3705 engine, 547 games), typecheck at zero, ESLint clean on `source/engine`,
  `source/shared` and `test`.
- **Measured, the horde** (`hw_e1m2`, `monster_army`, `monsters=1000 clients=4 frames=200 warmup=100 spread=200 hold=10
  pace=realtime`, `taskset -c 0,1`, `drop-console.mts`, Ryzen AI 9 HX 370, run alone, before (`44b2aa41`) and after in turns, three runs
  each, 979 to 993 monsters placed), mean milliseconds. **The budget of 25 ms holds, and no cost of the plan shows**:

  | usercmds per frame | | frame | runs | physics | players | sends |
  |--:|---|--:|---|--:|--:|--:|
  | 1 | before | 19.6 | 17.4, 17.5, 23.8 | 15.7 | 1.7 | 2.07 |
  | 1 | after | **18.2** | 19.6, 17.6, 17.4 | 14.6 | 1.6 | 1.96 |
  | 3 | before | 19.1 | 19.0, 20.3, 18.1 | 14.2 | 2.9 | 1.93 |
  | 3 | after | **18.5** | 18.7, 17.7, 19.0 | 13.9 | 2.7 | 1.85 |

  The 95th percentile is 26 to 35 ms after, 26 to 49 before. No entity update waited in any run.
- **Measured, the data channel**: headless Chromium 1234, two `RTCPeerConnection`s in one page, loss and delay by `tc netem` in a
  network namespace (`docs/webrtc.md`), 60 datagrams of the server and 60 moves of the client per second, one run of 25 s per
  row, all variants side by side. "Applied" is the share of datagrams that arrived and were not late, the age that of the newest
  state the client has.

  | Loss, round trip, size | applied, 10 retransmits | 0 | mean age, 10 | 0 | 0 with the backlog limit |
  |---|--:|--:|--:|--:|--:|
  | 5 %, 60 ms, 400 B | 93.9 % | 94.7 % | 40 ms | 39 | 39 |
  | 5 %, 60 ms, 1400 B | 88.3 % | 87.4 % | 83 ms | 61 | 48 |
  | 5 %, 60 ms, 3000 B | 52.4 % | 52.1 % | 5679 ms | 5325 | 91 |
  | 5 %, 6 ms, 1400 B | 90.2 % | 89.5 % | 12 ms | 12 | 12 |
  | 5 %, 150 ms, 1400 B | 47.0 % | 47.2 % | 6388 ms | 6858 | 163 |
  | 10 %, 60 ms, 1400 B | 78.4 % | 76.3 % | 640 ms | 343 | 62 |
  | 20 %, 60 ms, 400 B | 79.8 % | 80.9 % | 43 ms | 42 | 91 |

  - **Retransmissions never help**: every one arrives after a newer datagram, on a round trip of 6 ms too, and they took 2 %
    (at 1 % loss) to 26 % (at 20 %) more bytes at 400 B.
  - **After an outage they hurt**: once the network was back after 3 s, a player moved again after 0.1 s with 0 and
    after 2.9 s with 10 (60 and 144 moves per second; at 240 it was about 3 s with both). After 8 s: 0.1 to 0.2 and 0.9 s.
  - `maxPacketLifeTime: 100` instead was no better than 0 with the backlog limit, and lost up to 1870 moves in a row.
  - The ages of seconds were still growing when the run ended. At 20 % loss the limit costs small datagrams something (91 against
    42 ms).
- **Measured, the limit of 8 bits**: the most messages with moves lost in a row, and how much longer the player stands still
  with 8 bits than with 16, with `maxRetransmits: 0`; the second number of each with the backlog limit:

  | Outage | 60 per second | 144 | 240 |
  |---|---|---|---|
  | 1 s | 48, 0 ms | not taken | 127, 0 ms |
  | 3 s | 88, 0 ms | 125, 0 ms | 166 and 659, 246 and 184 ms |
  | 8 s | 103, 0 ms | 139 and 1063, 180 and 339 ms | 181 and 1858, 126 and 184 ms |

  With 1 or more retransmits, and no backlog limit, 77 was the most. Decision 4 was made on these numbers, though the question put
  to the developer named 0.13 to 0.25 s, the cost without the backlog limit: with it, it was up to 0.34 s.
- **Verification**: in a browser with software GL (6 to 7 frames per second with two pages, so few datagrams), one run at a time.
  - Two pages over WebRTC with a local signaling server, a round trip of 60 ms. id1: joining, walking, both sides agree on both
    players at rest with no loss, with 5 % real loss (`status` 6) and with `net_fakeloss 0.2` on both (17 for the remote player: lost
    once). With 5 % and 0.2 together: 10 of 10 weapon switches, an outage of 3 s while walking, the intermission and the next
    map on both. Hellwave: the change to the action phase, round, kills and monster count the same on both.
  - Single player, server in the worker, `net_fakeloss 0.2` (`status` 19 to 22): id1's intermission and next map; Hellwave's quiet,
    normal and action phase, game over and the restart, with the countdown right on the HUD; `sv_cheats 0` ends the loss on
    both sides. No protocol error and nobody dropped in any run.
  - **Not checked**: a real GPU and its frame rates, two machines, a real bad network, Firefox and Safari, mouse look, audible music, doors under
    loss, the backlog limit in the game itself (only the channel measurement and unit tests: the pages were too slow to fill it),
    Hellwave's second round, buying and `NAV_HINT`.
- **Docs**: `docs/webrtc.md` (the channel, a section on trying out a bad connection), `docs/server-worker.md`,
  `docs/browser-verification.md` (two real clients), G2's entry in plan-file-sync.md, JSDoc.
- **Left open**:
  - `net_fakeloss` is back at 0 after `map`, `connect` and `disconnect`, as every cheat variable: set it in the game.
  - A dedicated server does not reset its cheat variables when `sv_cheats` goes off, and then refuses to change them until it is
    on again. From reading; `nav_debug_path` has it already.
  - Found on the way, 2 and 4 to 8, are open as before.

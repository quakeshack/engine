# Acknowledged entity deltas: a lost or late datagram heals

## Status

Plan written 2026-12-23 on the branch `entity-delta-acks`, created from `dev/2.0` at `0ba6ad29`. No code changed.

Comes from G2 of [plan-file-sync.md](plan-file-sync.md) ("Acknowledged entity deltas") and is a non-goal of
[entity-update-overflow.md](entity-update-overflow.md). It changes the protocol, so it belongs in 2.0.0.

Q1 to Q3 decided the same day (see "Decisions").

- **Next:** Phase 0 (the `extended` bug) and Phase 1, in a fresh session.
- Phases 0, 1, 2 and 4 are engine only. Phase 3 touches both games; they then get a branch of the same name from their
  `dev/2.0`. The checkouts of both games still stand on `many-npcs`, whose content is in their
  `dev/2.0`.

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

The wire format of an entity delta does not change, but for one bit (E).

### E. An entity new to the client starts empty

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

### J. Testing against a bad connection

- `test/support/lossyChannel.ts` (new): the real `ServerMessages` and the real client parser, with a script that says which
  datagrams and which acknowledgements arrive, and in which order. It is the throwaway code of "What goes wrong" made
  permanent.
- `net_fakeloss` (FTE's name and scale, 0 to 1, a cheat): `NET.SendUnreliableMessage` drops that share of the unreliable
  messages, on every driver, so a loss can be tried out in single player as well. The server worker has a `NET` of its own; the
  phase makes sure the value reaches both.
- The channel's `maxRetransmits: 10` was right as long as late was better than never. Once late datagrams are refused, most
  retransmissions are wasted, but 0 would lose a large datagram with any one of its packets. Phase 5 measures it and decides.

## Phasing

One branch, one protocol number (49, taken in Phase 1): nothing between the phases is released.

0. **The `extended` bug** (found on the way, 1): one commit with a test that fails without it.
1. **Sequences and acknowledgements** (A without refusing, B, C without the entity logs, G, the test channel): the server
   knows what arrived, `status` shows it, `clc.sync` is gone. Late datagrams are still applied, as before.
2. **Resending** (A's refusal, C, D, E, F): state heals.
3. **Events that must arrive** (H), engine and both games. Until then a late event is lost where it used to
   come late, so the branch does not merge between Phases 2 and 3.
4. **Moves** (I).
5. **Measure and tune** (`net_fakeloss`, `maxRetransmits`, the horde benchmark, two players over WebRTC).

## Documentation

- Phase 1: `docs/webrtc.md` (the two channels, what is numbered and acknowledged), `docs/server-worker.md` (the paragraph on
  the ping, which describes `clc.sync`), JSDoc of the new classes.
- Phase 2: `docs/webrtc.md`; `docs/client-entities.md` if `u.reset` changes when a handler's `spawn` runs; JSDoc of
  `writeDeltaEntity` and `writeEntitiesToClient`.
- Phase 3: `docs/game-module-contract.md`, `GameInterfaces.ts`, each game's own docs where they name the flag.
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
- Phase 5: `scripts/measure-horde.mts`, whose stub clients have to acknowledge, or every datagram counts as lost. In a browser: a
  game with `net_fakeloss 0.2`, then two pages over WebRTC (needs the signaling server; ask before a GPU run).

## Decisions

1. (2026-12-23, Q1) **FTE's resend bits**, not Quake 3's snapshots.
2. (2026-12-23, Q2) **A delivery enum** (`reliable`, `expedited`, `effect`) replaces the `expedited` boolean of
   `BroadcastClientEvent` and `DispatchClientEvent`, and both games' state events become reliable (Phase 3).
3. (2026-12-23, Q3) **Redundant moves are part of this plan** (Phase 4).

## Open questions

None.

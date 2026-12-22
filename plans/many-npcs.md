# More than 1k NPCs: measure, then fix what the numbers name

## Status

Plan written 2026-12-21 on the branch `many-npcs` (engine, id1 and Hellwave), stacked on `engine-structure` while
G1's PRs are in review (quakeshack/engine#20, quakeshack/game#3, quakeshack/hellwave-game#2); rebased onto `main` once
they merge. Q1 to Q3 decided (see "Decisions").

Done: **Phase 1** (2026-12-21, sounds for every edict number, protocol 48), committed on `many-npcs`. Checked in a browser with small entity numbers only (see its entry).
**Phase 2** (2026-12-21, measuring tools: the `ent_create` cheat, `sv_speeds`, `scripts/measure-horde.mts`, the client
counters), committed on `many-npcs` (engine and id1); checked in a browser (see its entry).

**Phase 3** (2026-12-22, the baseline: server matrix, CPU profile, one browser run), committed on `many-npcs` (engine
only). Q4 and Q5 decided (decisions 10 and 11).

**Phase 4** (2026-12-22, the broad phase: a loose octree that keeps its items' boxes itself), committed on `many-npcs`
(engine only).

**Phase 5** (2026-12-22, blocked chasers: less work per try, a kept sidestep and a pause between monsters, the lost `startsolid`),
committed on `many-npcs` (engine only). The server's budget is met: 22.0 ms on average at 1000
monsters and 4 players (33.2 before, budget 25).

**Phase 6** (2026-12-22, the client's model draws: GPU skinning, instanced shadow draws, cheaper entity light), committed on
`many-npcs` (engine only). The client went from 57.7 to 19.5 ms of CPU per drawn frame, but **its budget of 16 ms is not met** (19.5 ms with
220 to 229 models drawn; not measured at exactly 200). Of the 19.5 ms, 3.6 are the player's prediction, which is Phase 7's.

**Phase 7** (2026-12-22, player movement against the physents in reach): built, tested and checked in a browser, committed on `many-npcs` (engine only). The server's
budget is met with three usercmds per client and frame too. The client is at 17.2 ms with 227 to 234 models drawn; whether it meets its 16 ms with
200 drawn is not measured.

**Phase 8** (2026-12-22, the client measured with 200 monsters drawn): **its budget is met**, 15.7 ms on average (budget 16), so the skeletal
view pass is not instanced. No code changed. While a planar mirror is drawn too, a frame takes about 18 ms, which the
developer accepts for now (decision 17). Committed on `many-npcs` (engine only).

Next: no phase is left. After Phase 8 a review before the merge changed the octree's node bounds (last entry of the phase log)
and four things outside this plan (plan-file-sync.md, Status, 2026-12-22, which also says where the three branches stand
and in which order they merge).

## Context

"More than 1k NPCs" is a target of the developer's (plan-file-sync.md decision 13, G2). Nothing targets it yet, and
nothing measures it: CLAUDE.md asks for measured attribution before any performance fix, so this plan builds the
measuring first and decides the fixes from the numbers. plan-file-sync.md decision 19 sends the question whether an
index for the lookups by field pays here as well.

Researched 2026-12-21 at `37cff62b` (two read-only sweeps, the claims below re-checked by hand where marked ✓).

### Limits

- **No cap on edicts.** `Edict.Alloc` grows the array by `Def.limits.edicts` (64) whenever it runs out
  ([Edict.ts:152-160](../source/engine/server/Edict.ts#L152-L160)) ✓; `Def.limits.entities` (1024) is used nowhere ✓.
  `Alloc` scans for a free slot from `maxclients + 1` on, and a freed slot waits 0.5 s before reuse
  ([Edict.ts:142-150](../source/engine/server/Edict.ts#L142-L150)).
- **Entity numbers on the wire are 16 bits** in entity updates (`writeDeltaEntity`,
  [ServerMessages.ts:614-619](../source/engine/server/ServerMessages.ts#L614-L619)), 65535 at most.
- **Sounds break above edict 4095** ✓: `svc.sound` and `svc.stopsound` write `(edict.num << 3) + channel` with
  `writeShort` ([ServerMessages.ts:223](../source/engine/server/ServerMessages.ts#L223), [:243](../source/engine/server/ServerMessages.ts#L243)),
  whose `console.assert` is stripped from production builds, and the client reads it with the signed `readShort`
  ([ClientServerCommandHandlers.ts:304-306](../source/engine/client/ClientServerCommandHandlers.ts#L304-L306)): edict
  4096 plays its sounds on a wrong, negative entity, silently. 1k monsters with their gibs, heads, projectiles and the
  0.5 s reuse delay can pass 4096 edicts.
- Edict references in saved data are `writeShort(num)` ([Edict.ts:1091](../source/engine/server/Edict.ts#L1091)),
  32767 at most: far off, noted only.

### What scales with the number of entities (hypotheses until Phase 3 measures them)

Server, per frame (`sys_ticrate` 0.05 s):

- **Player movement**, likely the worst ✓: `ServerClientPhysics._setupPhysents` adds *every* solid edict to pmove, for
  every player and every usercmd ([ServerClientPhysics.ts:37-67](../source/engine/server/physics/ServerClientPhysics.ts#L37-L67)),
  though its JSDoc says "near the player"; each pmove trace then clips against every physent in turn
  ([Pmove.ts:2180](../source/engine/common/Pmove.ts#L2180)). Clients × usercmds × edicts.
- **Entity sends**, per client: `iterateEdictsInPVS` walks every edict with an `includes` and a PVS test
  ([ServerMessages.ts:377-406](../source/engine/server/ServerMessages.ts#L377-L406)), a second walk frees what left view
  (:759-767), every visible entity allocates a `ServerEntityState` (:866-910), and the client's states are a `Map` keyed
  by `num.toString()` ([Client.ts:185-192](../source/engine/server/Client.ts#L185-L192)). `sendClientMessages` walks
  every edict once more to clear muzzle flashes (:1215-1221).
- **The physics loop** visits every edict every tick, with no think queue (`ServerPhysics.physics`,
  [ServerPhysics.ts:734](../source/engine/server/physics/ServerPhysics.ts#L734); `runThink` :133-150).
- **Monster movement**: `movestep` traces 1 or 2 hulls plus up to 5 ground checks, `newChaseDir` up to about 12
  `stepDirection`s ([ServerMovement.ts:72-350](../source/engine/server/physics/ServerMovement.ts#L72)); every trace
  clips against the broad phase's items in its box ([ServerCollision.ts:277-301](../source/engine/server/physics/ServerCollision.ts#L277-L301)).
  The broad phase is an octree whose straddling items stay in the parent node
  ([Octree.ts:164-170](../source/shared/Octree.ts#L164-L170)): a crowd piles up in high nodes. `linkEdict` allocates
  and walks every overlapping item for touches ([ServerArea.ts:137-256](../source/engine/server/physics/ServerArea.ts#L137)).
- **Navigation**: `ChaseNavigator` asks at most once a second per monster, through one `NavigationWorker` that answers
  one request at a time, A* allocating arrays sized to the graph each time, no path shared or cached
  ([ChaseNavigator.ts:42-46](../source/game/id1/helper/ChaseNavigator.ts#L42-L46), [Navigation.ts:2131-2175](../source/engine/server/Navigation.ts#L2131)).
  1k chasing monsters: up to 1k requests a second on one thread.
- **AI**: `findTarget` follows QuakeC's `checkclient` (one cached PVS, a leaf test and at most one traceline per
  monster, [AI.ts:478-550](../source/game/id1/helper/AI.ts#L478-L550)); no full scan inside a monster's think was found.
- **Lookups by field** (`FindByFieldAndValue`, `IterateByFieldAndValue`) walk every edict
  ([ServerEngineAPI.ts:295-358](../source/engine/server/ServerEngineAPI.ts#L295)); Hellwave calls them twice per spawn
  attempt (`canSpawnChoice`, [GameManager.ts:161-167](../source/game/hellwave/GameManager.ts#L161-L167)).

Network:

- An updated entity costs 6 bytes of header (number, bit mask) plus its fields; coordinates are 4 bytes per axis and an
  angle 2 plus a 4-byte velocity coordinate. Estimated 28 to 38 bytes for a walking monster, not measured. At 20 Hz,
  1k monsters in view are some 600 KiB/s per client, more than the 64 KiB datagram holds per frame: since
  entity-update-overflow.md the rest waits, by priority. No rate limit, no acknowledged deltas (G2).
- WebRTC sends a datagram as one message on the `unreliable` channel; nothing checks `sctp.maxMessageSize`.

Client, per frame:

- **Rendering**: no instancing; each alias model costs a program switch, about 10 uniforms, attribute setup and 3 to 7
  texture binds ([AliasModelRenderer.ts:100-205](../source/engine/client/renderer/models/AliasModelRenderer.ts#L100-L205)),
  and `EntityLighting` traces the BSP for its light and reads `lerp.origin` once per dlight slot (32), each read a new
  `Vector` ✓ ([EntityLighting.ts:50-61](../source/engine/client/renderer/lighting/EntityLighting.ts#L50-L61),
  [ClientEntities.ts:410-450](../source/engine/client/ClientEntities.ts#L410-L450)). Shadow maps, planar reflections
  and the transparent pass walk the visible entities again. IQM models skin on the CPU, cached per pose.
- **Prediction**: `#setupPredictionPhysents` builds a `new PhysEnt` per solid entity every frame
  ([CL.ts:473-500](../source/engine/client/CL.ts#L473-L500)), the client's version of the server's physents problem.
- `R.DrawEntities` groups by renderer into a new `Map` and new arrays each call ([R.ts:93-109](../source/engine/client/R.ts#L93-L109)).

### What there is to measure with

- Client: `r_speeds` sections, `r_bench`, `gpu-bench.mjs` (docs/frame-profiling.md). The draw call counter counts brush
  draws only; `c_entities` also counts culled entities ([R.ts:123-128](../source/engine/client/R.ts#L123-L128)).
- Server: nothing numeric. `host_speeds` wraps the server frame in `console.profile`; `status` and `edictcount` count
  edicts. No bytes-per-frame counter anywhere (`cl_shownet` prints per message).
- No way to spawn many monsters: `give` places one entity, and id1's `canGive` allows `item_*` and `weapon_*` only.
  Hellwave keeps 20 monsters alive per player (`hw_monsters_alive`) and spawns one every 0.5 s at most.
- `scripts/simulate-monster-chase.mts` runs real `ServerMovement` and `Navigation` headlessly, against world collision
  only (no entities); a model for the benchmark's loading code.

## Goals

- Edicts above 4095 play their sounds on the right entity (Phase 1).
- A cheat that places many monsters at once (`ent_create`, Phase 2).
- A repeatable headless measurement of the server with N monsters chasing K clients on a Hellwave map, broken down by
  section, and the counters and spawn command to measure the client in a browser.
- Baseline numbers at several N, recorded here, and the fix phases ordered by them.
- Then: 1k monsters chasing up to 4 coop players inside the budgets decided after Phase 3.

## Non-goals (this pass)

- Hellwave's own pacing (`hw_monsters_alive`, the round totals, its spawn rate): game design, decided by the
  developer in Hellwave once the engine copes.
- Acknowledged entity deltas and a per-client rate limit (G2's "Acknowledged entity deltas"); this plan measures the
  bandwidth and names it, a protocol redesign gets its own plan.
- Fixes not named by a measurement.

## Design

### A. Sounds for every edict number (Phase 1)

FTE's and DarkPlaces' shape (`NQSND_LARGEENTITY`, bit 3 of the field mask): when the edict is 8192 or more, or the
channel 8 or more, the flag is set and the entity goes as a `uint16` and the channel as a byte; otherwise the packed
short as now, read **unsigned** on the client (8191 instead of today's 4095). `svc.stopsound` gets the same treatment
(neither FTE nor DarkPlaces has a large form of it: decision 6). Protocol 48. Both ends in `ServerMessages.ts` and
`ClientServerCommandHandlers.ts`; the stop-sound parse too.

### B. The `ent_create` cheat (Phase 2, Q2)

Planned as `spawn`, which is already the client's signon command: named `ent_create` (decision 7).
`ent_create <classname> [count]`, an engine cheat next to `give` in `ServerHost.ts`: places `count` entities on free spots in
front of and around the player (each spot checked with a hull trace and the world's contents at the point, as `give`
does), asking the game through a new optional `ServerGameInterface.canSpawn(classname)` (no hook: nothing may be
spawned). id1 and Hellwave answer for `monster_*`. A spot that does not fit is skipped and counted in the reply.
Documented with `give` in `docs/game-module-contract.md` (`docs/console.md` lists no commands).

### C. Server frame timers (Phase 2)

A small server-side counterpart of the client's frame sections: `sv_speeds 1` prints, once a second, the average
milliseconds per server frame of the sections physics and thinks, player movement, entity sends (summed over clients),
navigation requests issued, plus the edict count and the average datagram bytes per client. Lives in `server/`, works
in the worker and on the dedicated server, costs nothing when off. (`host_speeds` keeps its `console.profile` meaning.)
Docs in `docs/frame-profiling.md`, a new "Server" section.

### D. The headless benchmark (Phase 2)

`scripts/measure-horde.mts`: boots the server realm in Node on a Hellwave map (`hw_e1m2` by default), connects K
stub clients over the loopback driver that send a still or circling usercmd each frame and read their datagrams,
spawns N monsters through the game (with `ent_create`), lets them wake and chase, runs F frames and prints per section the
median and p95 milliseconds (from C), the edict count, bytes per client datagram, waiting entity updates, navigation
requests per second, and the heap. `--cpu-prof` gives a profile for attribution. Arguments `map=`, `monsters=`,
`clients=`, `frames=`. How much of the dedicated server's boot it reuses is worked out in the phase; it must load the
real game code, not mocks.

### E. Client counters (Phase 2)

`r_speeds` counts alias, mesh and skeletal draw calls with the brush ones, the visible entities (`num_visedicts`)
and only entities actually drawn; the client counts bytes received per frame, shown with `r_speeds 2`. Docs in
`docs/frame-profiling.md`.

### F. Baseline (Phase 3)

The benchmark at N = 100, 250, 500, 1000, 2000 with K = 1 and 4, three runs each, on the developer's machine; the
numbers and a CPU profile's top functions at N = 1000 recorded here. One browser run (asked for first: GPU runs heat the
notebook) with the server in the worker, `ent_create monster_* <count>` in batches, `r_speeds 2`, a few views. From these the
developer decides the budgets (Q4) and the fix phases' order.

### G. Fix candidates (Phase 4 on, chosen by Phase 3's numbers)

Named so the numbers can be read against them; none is built unless a measurement names it:

1. Player movement against the physents the move can reach, through the server's broad phase (and the same on the
   client's prediction), instead of every solid edict.
2. Entity sends in one walk over the PVS, states reused instead of allocated, the client's states indexed by number.
3. Navigation: share paths between monsters chasing the same player (a flow field from each player over the graph, the
   usual answer for hordes), more than one worker, or both.
4. A think queue instead of visiting every edict each tick.
5. The broad phase: crowds in high octree nodes.
6. Client: lerp values computed once per frame, entity light cached per frame, alias model batching or instancing.
7. `Edict.Alloc` with a free list; an index for the lookups by field (plan-file-sync.md decision 19), engine-side.
8. Bandwidth: smaller coordinates or a rate, handed to a protocol plan if it dominates.
9. (added by Phase 3) Blocked chasers: a monster in a crowd that cannot step tries up to a dozen directions, each with
   its traces and a relink, and does so again at its next think.

What Phase 3's numbers say to each: see its entry, "What the numbers name".

## Phasing

1. **Sounds above edict 4095** (A). Engine only, protocol 48. Tests: a sound and a stop-sound for edicts 4095, 4096,
   8191, 8192 and 65000 reach the client with the right entity and channel (fails today), an unchanged small one keeps
   its old size.
2. **Measuring tools** (B to E). Engine, with `canSpawn` in id1 and Hellwave. Tests: `ent_create` refuses without cheats and
   without the game's yes, places `count` entities and skips spots that do not fit; `sv_speeds` sections add up and
   cost nothing when off; the benchmark runs in CI-free form only (not an npm test). Browser: `ent_create` and the new
   `r_speeds` counters, one run.
3. **Baseline** (F). No code beyond fixes to the tools. Numbers recorded here; the developer picks the budgets and the
   order of the fix phases, written into this plan as Phases 4 and on.
4. **The broad phase** (G5), engine only: the octree lookup, 48% of the server's time. A query for a monster-sized box
   tests 87 items, most of them in big nodes that keep what straddles their children. **Done**, see its entry.
5. **Blocked chasers** (G9): 45% of the time is under `newChaseDir`, partly the same milliseconds as Phase 4's, so measure
   what is left first. Fewer tries change how monsters move: ask the developer before building (decision 11). Measured
   after Phase 4: 34% under `newChaseDir`, and the budget needs another 11 of 36 ms (30%). **Done**, see its entry.
6. **The client's model draws** (G6), shadow maps first. **Done**, but the budget is missed by about 3.5 ms, see its entry.
7. **Done**, see its entry. (Thought no longer needed for the server's budget after Phase 5, 4.8 of 22 ms; it was, with more than one usercmd per
   frame.) **Player movement** against the physents in reach (G1), server and client prediction. After Phase 4 it is 16% of the
   server's time (6 ms of 36), 9% of it `_setupPhysents`: more than Phase 3's table made of it.
8. **The client's budget with 200 monsters drawn**: measure first, instance the skeletal view pass only if it is over. **Done**, it is met
   without instancing, see its entry.

Each phase is re-measured with the same benchmark before and after, against the budgets (decision 10).

## Documentation

- Phase 1: the protocol version and `svc.sound`/`svc.stopsound` wherever the protocol is documented (`docs/` checked in
  the phase); JSDoc on the changed writers and readers.
- Phase 2: `docs/game-module-contract.md` (`ent_create`, as shipped: `docs/console.md` lists no commands), `docs/frame-profiling.md` (a "Server" section for `sv_speeds`, the new
  `r_speeds` counters, the benchmark script), `docs/game-module-contract.md` and `GameInterfaces.ts` JSDoc
  (`canSpawn`), the tooling line of `README.md` (`sv_speeds`, the benchmark; first planned as not affected).
- Phase 3: numbers in this plan only.
- Later phases: per fix.

## Testing

Unit tests per phase as listed under Phasing. The benchmark is a dev tool, run by hand, like
`simulate-monster-chase.mts`. Browser runs: Phase 2 (the command and counters), Phase 3 (the client baseline), each
fix phase that touches the client; one run at a time, asked for first.

## Decisions

1. (2026-12-21, Q1) The target scene is a **Hellwave horde**: 1k monsters chasing 1 to 4 coop players on a Hellwave
   map, many in view, with the server in the browser's worker and on a dedicated server.
2. (2026-12-21, Q2) In-game spawning is an **engine `spawn` cheat** (shipped as `ent_create`, decision 7) with a count, the game answering through
   `canSpawn`; id1's `give` rules stay.
3. (2026-12-21, Q3) The sound limit is fixed **in this plan, as Phase 1**, protocol 48, in the FTE/DarkPlaces shape.

7. (2026-12-21, Phase 2) **The cheat is `ent_create <classname> [count]`**, DarkPlaces' and Source's name, because
   `spawn` is the signon command. The count as the second argument differs from their key/value form. The game's hook
   keeps the planned name, `canSpawn`.
8. (2026-12-21, Phase 2) **The benchmark places the horde from vantage points.** `ent_create` places only where the
   player sees a free spot, and around one spawn on `hw_e1m2` some 70 soldiers fit. The script moves each stub player
   (straight `setOrigin`, a dev tool's liberty) to nodes of the navigation graph picked farthest first, places a batch
   there (what is still missing, shared among the points left) and waits for it to see the player, then moves the player
   back. The horde wakes the way it would in the game and chases the players through the map. The result says how many
   were placed against how many were asked for.
9. (2026-12-21, Phase 2) **`sv_speeds` has a `players` section.** Pmove runs in `ServerPhysics.physics`
   (`physicsClient`), not in `Server.RunClients`, so design C's "player movement" is timed there, apart from the rest of
   the physics; `RunClients` is `messages`.

6. (2026-12-21, Phase 1) **`svc.stopsound` opens with the field mask of `svc.sound`** and takes the same large form:
   FTE and DarkPlaces send it as a bare short and have nothing for large entities, so there was no standard to adopt. It
   costs one byte more than protocol 47 for every stop (4 instead of 3, 5 in the large form); the alternative, a
   sentinel short (0xffff) followed by the large form, keeps 3 bytes but needs entity 8191 channel 7 to go large too,
   which is the kind of cleverness the style guide rules out. Every `startSound` broadcasts a stop to every spawned
   client, so the byte is paid per sound per client; Phase 3's numbers say whether that matters.

10. (2026-12-22, Q4) **Budgets**: a server frame of at most 25 ms on average (half the 50 ms tick) at 1000 monsters and 4
    clients in `measure-horde.mts` (107 ms in Phase 3), and at most 16 ms of client CPU per drawn frame with 200
    monsters drawn (34 ms in Phase 3, 7 ms without any). The GPU is left out: it needs 37 ms at 1080p without a monster.
11. (2026-12-22, Q5) **Order of the fix phases**: the server first, Phases 4 to 7 under "Phasing". Phase 5 goes back to the
    developer before it changes how monsters move.
12. (2026-12-22, Phase 5) **A monster blocked by another keeps a sidestep that worked for 2 to 5 more steps, and pauses its search
    for 0.3 to 0.7 s when no direction worked.** Chosen over queueing (as cheap, but the crowd walks less than half as fast), the
    pause alone and no change in behavior (both over the budget).
13. (2026-12-22, Phase 5) **Only between monsters**: blocked by a wall, a ledge or anything else, a monster chases as before.
14. (2026-12-22, Phase 5) **`ServerCollision` keeps `startsolid`** when a nearer hit follows, as Quake 2 does.
15. (2026-12-22, Phase 6) **Skeletal models are skinned on the GPU, and their shadow casters are instanced.** The joints are posed on the
    CPU once per entity and drawn frame and go to the GPU in one float texture; a shadow map gets all casters of a mesh in one draw.
    Chosen over uploading the CPU-skinned vertices once per frame and over fewer casters. This is Phase 9 of skeletal-models.md.

16. (2026-12-22, Phase 8) **The skeletal view pass is not instanced**: the developer's rule was to build it only if the client is over 16 ms
    with 200 drawn, and it is not.
17. (2026-12-22, Phase 8) **Good enough for now**: a planar mirror in view, about 2 ms over the budget, gets no phase of its own.

## Open questions

None.

## Phase log

### What actually shipped in Phase 1 (2026-12-21)

**Shipped** (committed on `many-npcs`; engine only, no game repo touched):

- `source/engine/network/SoundMessage.ts` (new): `SoundMessage.writeStart`/`readStart` and `writeStop`/`readStop`, the
  `SoundField` bits (`volume`, `attenuation`, `largeEntity` = bit 3), `MAX_START_SIZE` (20) and `MAX_STOP_SIZE` (5) for
  the `hasRoom` checks. The server writer and the client reader share it, as `PrecacheMessage` does. The packed form is
  read with `readUint16` now.
- `ServerMessages.startSound` writes both messages through it and lost its own field mask code; its `channel` assert
  (0 to 7) went, the codec asserts 0 to 255 and entities 0 to 65535. JSDoc added (it had none).
- `ClientServerCommandHandlers`: `parseStartSoundPacket` and `handleStopSound` read through it.
- `Protocol.version` 48.

**Deviations**: `svc.stopsound` gained a field mask byte (decision 6); the design had left its encoding to the phase.
Channels 8 to 255 are accepted end to end (FTE's shape); no game uses them, `Sound` treats a channel as an opaque number.

**Tests**: `test/common/sound-message.test.ts` (new): every entity of 0, 1, 4095, 4096, 8191, 8192, 65000, 65535 with
channels 0, 1, 7, 8, 255 round-trips through both messages with nothing left over; volume and attenuation survive the
large form; a sound that fits is byte for byte protocol 47's; only entity ≥ 8192 or channel ≥ 8 goes large, one byte
longer. `test/client/client-server-command-handlers.test.ts`: a stop and a start for entities 4095, 4096, 8191, 8192,
65000 reach the mocked `S.StopSound`/`S.StartSound` with the right entity and channel (fails with the old reader: 4096
became -4096, and the stop's new mask byte misaligned it). `test/physics/server-messages.test.ts`: the stop's mask byte
in the existing tests, and edict 65000 goes out in the large form through `startSound`. `test/common/protocol.test.ts`:
48. Last runs: `npm test` 4094/4094 passing, `npm run typecheck` zero errors, ESLint clean on every touched file.

**Verification**: one headless Chromium pass (2026-12-21, through the `browser-ui-verification` subagent) against the
running watch build (rebuilt after the last edit, its bundle contains `SoundMessage`), which is built for Hellwave, so
`map hw_doom` stood in for id1's `e1m1`: the listen server in the worker spawned the map and the client reached signon
4 under protocol 48. With `S.StartSound` wrapped, axe swings, hits and jumps arrived with entity 1 and channels 1 and 4,
the right sounds, volume and attenuation 1; no `Unknown server message`, bad read, protocol mismatch or `HostError` in
the browser or game console. `svc.stopsound` was not hooked, but every sound is preceded by one, and a stop read with
the wrong length would have misaligned the sound after it: so the new stop format parses too. Not reached in a
browser: entities from 4096 on (needs Phase 2's `spawn`; worth one run there) and anything audible (no real audio
device).

**Docs**: `docs/game-module-contract.md`, a bullet after the sound precache one (any entity number, channels 0 to 255,
protocol 48, the large form). There is no protocol reference in `docs/`; protocol changes are documented in that page,
as 43 to 47 were. JSDoc on `SoundMessage` and `ServerMessages.startSound`.

**Left open**: nothing for Phase 1. Saved games keep edict references as `writeShort(num)` (32767 at most, Context,
"Limits"), unchanged. Demos recorded with protocol 47 no longer play (the version check refuses them), as with every
protocol bump.

### What actually shipped in Phase 2 (2026-12-21)

**Shipped** (committed on `many-npcs`, engine and the id1 submodule; Hellwave untouched, it
inherits id1's hook):

- **`ent_create <classname> [count]`** (B, decision 7): `ServerHost.entCreate`, registered with the server commands and
  added to `ALLOWED_CLIENT_COMMANDS` in `Server.ts` (without it a forwarded one was refused). Spots come from
  `server/SpawnSpots.ts` (new): a grid of 72-unit cells laid along the player's yaw, centered 128 units in front, ring
  by ring out to 24 rings. A spot is used when its contents are empty or water, a hull-2 box fits there (a box trace
  that starts and ends there) and a world-only trace from the player reaches it; each entity faces the player. The
  reply is `Created N <class>[, no room for M]`, or `Cannot create <class>` when the game refuses it or cannot create
  any. `ServerGameInterface.canSpawn?(classname)` (`GameInterfaces.ts`), id1's `ServerGameAPI.canSpawn` answers
  `monster_*`.
- **`sv_speeds`** (C, decision 9): `server/ServerSpeeds.ts` (new), owned by `Server` (`sv.speeds`, its cvar registered
  in `Server.Init`). `ServerHost.ServerFrame` marks the sections, `ServerPhysics.physics` marks `players` around
  `physicsClient`, `ServerMessages.sendClientDatagram` counts the datagram bytes. `lastFrame` holds the last frame's
  cost for the benchmark. `Navigation` counts `pathRequestCount` (`findPath` and `findPathAsync`) and `pathAnswerCount`,
  and has `openPathRequestCount`.
- **Client counters** (E): `RenderStats.c_model_draws` and `c_model_shadow_draws` (incremented beside every `gl.draw*` of
  the alias, mesh and skeletal renderers), `c_visible_entities`. `R.DrawEntities` counts an entity as drawn only when
  its `render` made a draw call (the renderers cull inside `render`, so `c_entities` counted culled ones, as Context
  said). `clientStaticState.bytesReceived`, summed by `ClientConnection.readFromServer` per read. Two new `r_speeds 2`
  lines, the first now says "brush draw calls".
- **`scripts/measure-horde.mts`** (D, decision 8): boots `createServerRuntime` and `DedicatedHost` in Node with a
  simulated clock and a `StubDriver` (the `NET` `createDrivers` hook) of K stub connections; the stubs sign on, `god`,
  place the horde, send usercmds (`motion=still|circle`). Prints median and p95 per section, edicts, bytes per client
  datagram, waiting entity updates, paths per second and the heap, or one JSON line (`json=1`). Hellwave runs on
  `librequake` (`base=`, default `VITE_BASE_DIR` or `librequake`). The script reads the mesh itself for the vantage
  points: the server's `Navigation` only hands it to the worker.

**Deviations**: the name (decision 7); the vantage points (decision 8); the `players` section and `messages` for
`RunClients` (decision 9); `pace=realtime` (default) and `pace=fast` in the benchmark, because in fast mode the
navigation worker answers far fewer paths per simulated second than it would. Shadow-map draws of models are counted on
their own line, not with the view's.

**Tests**: `test/common/server-host.test.ts`, `ent_create`: places the count, the first at the center, each facing the
player, on distinct spots; keeps a hull-2 box out of a wall; skips spots out of sight; reports `no room for`; one without
a count; refuses what the game does not allow, without cheats, and a class the game cannot create.
`test/server/server-speeds.test.ts` (new): a frame's time goes to the right sections against a scripted clock (a bug
that times physics as players fails), the players' movement is a section of its own in the real physics loop, the print
once a second with averages, edicts and bytes per datagram, nothing measured or printed while off.
`test/client/render-stats.test.ts`: `R.DrawEntities` counts a culled entity as visible but not drawn, and leaves a
mirrored view's entities out. `test/client/client-connection.test.ts`: `bytesReceived` sums the messages of one read
and starts over every read. id1 `test/core/game-api.test.ts`: `canSpawn`. Last runs: `npm test` 4110/4110 passing,
`npm run typecheck` zero errors, ESLint clean on every touched file and the script.

**Verification**: one headless Chromium pass (2026-12-21, `browser-ui-verification` subagent, software GL) against the
running watch build with the server in the page's worker, `hw_e1m2`: `ent_create item_shells 5` answered `Cannot
create item_shells`, `ent_create monster_army 50` answered `Created 50 monster_army` and the soldiers stood around the
player facing it and attacked; `r_speeds 2` showed `60 model draw calls, 60 into shadow maps`, `58 of 73 visible
entities drawn`, `4832 bytes received from the server`; `sv_speeds 1` printed every second (`22 frames, 6.39 ms per
frame (messages 0.04, players 0.27, physics 5.53, sends 0.54, other 0.01)`, paths asked and answered). No errors of
this change. The `r_speeds` overlay and the console's notify lines draw over each other at the top of the screen
(cosmetic, not new). Not reached: entities numbered 4096 and up (Phase 1's open check: the benchmark reached about
1000 edicts on `hw_e1m2`), GPU timings.

The benchmark ran end to end: `node --import tsx scripts/measure-horde.mts` with 20, 200 (4 clients, circling), 300,
500 and 1000 soldiers. First looks, not the baseline (fast pace, one run each, developer's machine): 1000 asked, 773
placed, frame 110 ms median (physics then still held pmove); 300 asked, about 280 placed, real-time pace: 37.9 ms per
frame, `players` 10.8 and `physics` 26.7, for one player standing still. Pmove against every solid edict (Context)
shows already.

**Docs**: `docs/frame-profiling.md` (the counters of `r_speeds 2`, new sections "Server: `sv_speeds`" and "The horde
benchmark"), `docs/README.md` (its entry), `README.md` (the tooling line), `docs/game-module-contract.md` (`canSpawn`
and `ent_create` beside `canGive`), id1's `README.md` (`canSpawn`), JSDoc on everything new.

**Left open**:

- `hw_e1m2` holds about 770 of 1000 soldiers with `ent_create`'s rule (in sight, hull 2 free). Phase 3 decides: a larger
  `spread=`, a bigger map, smaller monsters, or N = 1000 counted as placed. Hellwave's own spawner stays idle during the
  benchmark (quiet phase, and the placed monsters count toward its round limit).
- The benchmark loads the boot's `config.cfg`/`autoexec.cfg` (as the dedicated server does) and prints the console's
  warnings, the game's "found no path" lines among them, to stderr.
- Phase 1's browser check of entities numbered 4096 and up is still open.

### What actually shipped in Phase 3 (2026-12-22)

**Shipped** (committed on `many-npcs`, engine only): the numbers below, and fixes to the tools:

- `scripts/drop-console.mts` (new): a preload that drops every `console.*` call from `source/` as it loads, as the
  production builds do. Phase 2's first looks timed the assertions and debug output: at 250 monsters `players` read 9.5 ms
  instead of 1.5 and the frame 28.7 instead of 14.7. **Phase 2's numbers are void.**
- `scripts/measure-horde.mts`: loading and placing always run back to back (only the warm-up and the measured frames
  are paced); means next to the medians, and the mean of each half of the run; an outdated navigation mesh (`hw_doom`:
  version 3, expected 5) no longer ends it, the horde is then placed around the spawn points.

**The server.** `hw_e1m2`, `monster_army`, clients standing still, 200 frames after 100 of warm-up, `pace=realtime`,
`spread` = monsters / 5 (200 at most), `hold=4` with 1 client and 10 with 4, Ryzen AI 9 HX 370, Node 24.14, pinned to two
of its fast cores, one run at a time. Milliseconds are medians, the median of three runs (one run at 2000), in brackets
the lowest and highest run:

| Clients | Asked | Placed | players | physics | sends | frame | frame p95 | Edicts | Datagram bytes, median / p95 | Paths/s | Heap MiB |
|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| 1 | 100 | 100 | 1.1 | 5.2 | 0.2 | 6.3 (6.0–6.8) | 10.6 | 264 | 72 / 283 | 48 | 90 |
| 1 | 250 | 250 | 1.6 | 19.7 | 0.3 | 21.3 (15.0–24.8) | 26.6 | 446 | 272 / 719 | 123 | 93 |
| 1 | 500 | 499 | 1.9 | 34.8 | 0.5 | 36.9 (30.5–39.4) | 44.5 | 770 | 458 / 846 | 220 | 98 |
| 1 | 1000 | 1000 | 2.4 | 61.8 | 1.0 | 65.4 (63.1–66.2) | 71.8 | 1570 | 586 / 1037 | 309 | 107 |
| 1 | 2000 | 1650 | 3.5 | 168.4 | 1.6 | 173.3 | 187.6 | 2402 | 1148 / 1870 | 628 | 119 |
| 4 | 100 | 126 | 1.7 | 5.5 | 0.4 | 7.4 (6.3–10.2) | 14.8 | 297 | 144 / 178 | 53 | 92 |
| 4 | 250 | 254 | 2.3 | 12.0 | 0.6 | 15.1 (13.7–20.5) | 26.2 | 438 | 364 / 694 | 104 | 95 |
| 4 | 500 | 506 | 2.9 | 41.4 | 0.9 | 45.5 (42.7–46.0) | 52.9 | 712 | 654 / 1180 | 232 | 101 |
| 4 | 1000 | 993 | 5.1 | 100.1 | 1.8 | 106.7 (103.9–108.0) | 119.3 | 1302 | 1167 / 1771 | 462 | 111 |
| 4 | 2000 | 1500 | 9.0 | 206.0 | 2.7 | 217.2 | 235.2 | 1871 | 2380 / 3022 | 757 | 121 |

- Monsters think every second frame, so with few of them the median jumps between cheap and expensive frames. The means,
  one more run each: 6.2 ms (100 monsters, 1 client), 6.0 (126, 4 clients), 15.2 (250, 1) and 15.2 (254, 4). Compare
  means in the fix phases.
- No entity update waited, and the navigation worker answered every path in every run.
- Frames over 50 ms leave the server no pause. Those under it are measured on a CPU that clocks lower for idling: two runs
  side by side read 18% less than one alone. Never compare runs taken in parallel with these.

**CPU profile**, 1000 monsters, 4 clients, the last 20 s of the run, share of the main thread's busy time (inclusive rows
overlap):

| Inclusive | | Self | |
|---|--:|---|--:|
| monsters' run frames (`AI.run`) | 75.1% | `OctreeNode.iterateInAABB` | 41.2% |
| `moveToGoal` | 56.6% | `ServerEdict` `absmin` and `absmax` getters | 6.5% |
| `Octree.iterateInAABB` | 48.3% | garbage collector | 4.5% |
| `ServerCollision.move` | 46.3% | `BrushTrace._recursiveHullCheck` | 4.1% |
| `newChaseDir` | 44.6% | `Vector` constructor | 3.8% |
| `linkEdict` (its `touchLinks` 18.9%) | 23.9% | `_setupPhysents` | 2.0% |
| `_isVisible` | 14.3% | | |
| `_runSharedPmove` (its `_setupPhysents` 5.0%) | 8.0% | | |
| `sendClientMessages` | 2.9% | | |

The navigation worker was busy 5.0 s of those 20 s, some 1.2 ms per path, half of it in `Octree.iterateInSphere` (finding
the nearest node), a third in A*.

**The octree**, counted in the same scene over 890,000 queries: a query visits 9 nodes and tests **87 items**, most of
them in big nodes that hold what straddles their children (33 of the 87 in the nodes of half size 1024, 13 in larger
ones), for boxes the size of a monster.

**The client.** One headless Chromium run on the Radeon 890M (2026-12-22, 86 s, 81 °C at most), production build,
1920x1080, `gl_msaa 4`, server in the worker, the player at the spawn of `hw_e1m2` with `god`. `ent_create` placed 228 around
one spot, not 1000 (the page cannot move the player of a server in the worker). `r_speeds 2`, one half-second window each:

| View | Models drawn | Draws into shadow maps | CPU ms | GPU ms | ms between frames |
|---|--:|--:|--:|--:|--:|
| no monsters | 2 | 0 | 6.8 | 37.4 | 53.7 |
| 76 placed | 73 | 265 | 22.3 | 29.4 | 31.8 |
| 228 placed, the crowd ahead | 200 | 582 | 33.8 | 46.7 | 49.8 |
| the same, turned 120° away | 5 | 157 | 27.8 | 26.7 | 33.6 |
| the same, turned 240° | 99 | 198 | 21.4 | 35.1 | 41.7 |

- With 200 drawn the CPU goes to `skeletal models` (9.5 ms), the `top-down` shadow map (8.7), `prediction` (4.2, summed over
  1.8 host frames; 14.4 with a worst of 55 in the view turned 120°) and the `point lights`' shadows (3.7). The top-down
  shadow map costs 7.5 ms even with 5 models in view.
- The GPU is slow without monsters: full-screen passes at 1080p, not the horde. Single windows, so differences of a few
  ms between the views mean nothing (the first view, right after the load, reads slower than the second).
- The server in the worker took 8.7 to 9.7 ms per frame at 97 to 106 frames per second: it runs a frame per command of
  the local player (`docs/server-worker.md`), so in a listen game what a fix saves turns into more frames first.

**What the numbers name** (section G):

| Candidate | Verdict |
|---|---|
| 1 player movement | Small on the server (5 ms of 107), though Context called it the likely worst. Matters on the client (`prediction`). |
| 2 entity sends | No: 1.8 ms for 4 clients. |
| 3 navigation | No: about half a thread at 1000 monsters once the server keeps up, nothing waits. The nearest-node search is the cheap half if it ever matters. |
| 4 think queue | No: idle entities do not show in the profile. |
| 5 broad phase | **Yes, first**: 48% of the server's time. |
| 6 client models | **Yes**: shadow maps and skeletal draws are over half of the client's CPU time with 200 drawn. |
| 7 `Alloc`, field index | No: neither shows up. That answers plan-file-sync.md decision 19: no index. |
| 8 bandwidth | No: 1.8 KB per datagram at most (p95) at 1000 monsters, of 64 KiB. |
| 9 blocked chasers | **Yes**: 45% under `newChaseDir`, overlapping with 5. |

**Deviations** from design F: one run instead of three at 2000 (the map holds 1500 to 1650 and it is past the target); 200
measured frames; the client was measured with 228 monsters, not 1000.

**Tests**: none added, no engine code changed. Last runs: 4110/4110 passing (engine 3568, games 542, run side by side),
`npm run typecheck` zero errors, ESLint clean on both scripts.

**Verification**: the browser run above is the measurement; its screenshot shows the crowd and the `r_speeds` table. The
script was run on `hw_doom` with its outdated mesh.

**Docs**: `docs/frame-profiling.md`, "The horde benchmark": the preload, one run at a time, means.

**Left open**:

- The client with 1000 monsters, and entities numbered 4096 and up in a browser (Phase 1's open check): neither fits
  around one spot. A way to move the player of a server in the worker (a `setpos` cheat) would allow both.
- `hw_doom.nav` is out of date (version 3): the console command `nav` rebuilds it on the running map.

### What actually shipped in Phase 4 (2026-12-22)

**Shipped** (committed on `many-npcs`, engine only):

- `source/shared/Octree.ts`, the tree every user shares (the server's area, the triangles of mesh, alias and skeletal
  collision, the navigation graph):
  - **Loose**: an item goes to the child its *center* is in, when it is no bigger than the child, even if it sticks out.
    Before, whatever straddled two children stayed in the parent, for a crowd often one of the biggest nodes.
  - **Queries go by the box the items fill**, not by the node's cube. Each node keeps that box; it grows with every insert
    and starts over when the node is empty. `iterateInSphere` (navigation) prunes by it too.
  - **Each node holds its items' boxes in a flat list**, so a query reads an item only when it hits.
  - **`getItemsInAABB(mins, maxs, items = [])` replaces the generator `iterateInAABB`** and appends to the array it is
    given. An item is found by the box it had when it was inserted: remove it before changing its box (`linkEdict`
    always did).
- `ServerCollision.move` reuses one array for its queries; `ServerArea.touchLinks` walks an array of its own and checks each
  trigger's overlap again when its turn comes, because a touch can teleport the entity or remove another trigger. The
  generator read both live, so this keeps what the game sees.
- `scripts/measure-horde.mts`: the map gets 60 s to start instead of 2000 frames. With a cold disk cache the frames ran out
  before the map was read.

**The numbers.** Phase 3's scene and arguments (`hw_e1m2`, `monster_army`, `frames=200 warmup=100 pace=realtime`, clients still,
`taskset -c 0,1`, `drop-console.mts`, one run at a time), mean milliseconds per frame:

| Clients | Monsters | `spread` / `hold` | frame before | frame after | physics after | players after |
|--:|--:|--:|--:|--:|--:|--:|
| 4 | 1000 | 200 / 10 | 71.5 (72.8, 70.3) | **36.1** (37.4, 35.3, 35.7) | 27.3 | 6.7 |
| 1 | 1000 | 200 / 4 | not taken | 24.5 | 20.8 | 2.6 |
| 4 | 250 | 50 / 10 | 15.2 (Phase 3) | 9.7 | 6.6 | 2.4 |
| 1 | 250 | 50 / 4 | 15.2 (Phase 3) | 9.8 | 7.8 | 1.6 |

- **The budget (25 ms on average at 1000 monsters and 4 clients) is not met yet.** Phase 3's 107 ms is a median, which jumps
  between the expensive and the cheap frames; the mean of the same scene was 71.5. Medians: 109 and 72 before, 48 to 51 after.
- In steps, at 1000 monsters and 4 clients: 41.5 ms with the loose tree and the filled boxes, 36.4 with the boxes in the node.
  Smaller nodes (capacity 4, minimum 16 instead of 16 and 64) measured 39.8 against 41.6 in one run each, within the
  runs' spread: left alone.
- The tree by itself, 427,000 recorded queries of this scene (and the relinks between them) replayed against each version:
  2005 ms before, 276 ms after, the same items found by every version.
- A last change after those runs (a splitting node files its items by the boxes it holds, not by reading them again) was
  measured once more at 1000 monsters and 4 clients: 34.7 ms.

**CPU profile after**, same scene, the last 12 s, share of the main thread's busy time:

| Inclusive | before | after | Self, after | |
|---|--:|--:|---|--:|
| the octree's box query | 48.3% | 8.5% | `getItemsInAABB` | 8.5% |
| monsters' run frames (`AI.run`) | 75.1% | 58.6% | `_recursiveHullCheck` | 8.1% |
| `moveToGoal` | 56.6% | 43.9% | `Vector` constructor | 8.0% |
| `ServerCollision.move` | 46.3% | 43.0% | garbage collector | 5.5% |
| `newChaseDir` | 44.6% | 33.9% | `_setupPhysents` | 4.6% |
| the world trace of each move (`#createMoveClip`) | | 20.8% | `_traceToLeaf` | 3.8% |
| `linkEdict` (its `touchLinks` 3.2% after) | 23.9% | 11.5% | | |
| `_runSharedPmove` (its `_setupPhysents` 9.3% after) | 8.0% | 15.8% | | |

**Deviations**: none from the phase; the design had left the shape of the fix open.

**Tests**: `test/common/octree.test.ts`: 3000 fixed random steps of points and boxes coming and going, where the box query and
the sphere query must find what a full scan finds after each (catches a stale or too tight node box, an item lost in a
split or merge); a crowd across the middle leaves the root empty and is found from both sides of a border; an item outside
the tree is refused; the query appends to the given array; the straddling test became one for a box too big for a child.
`test/physics/server-collision.test.ts`: a touch that removes the other triggers, or teleports the entity, spares the
triggers after it. `createMockEdict` has the `origin`, `absmin` and `absmax` a `ServerEdict` has; the fake trees return arrays.
Last runs: 4115/4115 passing (engine 3573, games 542), `npm run typecheck` zero errors, ESLint clean.

**Verification**: the real server and game in Node (the benchmark runs above). **No browser run**: nothing UI-facing changed, but
the client's prediction traces mesh models through the same tree, covered by the unit tests only.

**Docs**: none affected; the octree's contract is in its JSDoc.

**Left open**:

- 11 ms to the budget at 1000 monsters and 4 clients. Phase 5's question to the developer (how a blocked monster may behave:
  fewer directions tried, or a pause before it tries again) is to be put with options at the start of that phase.
- Entities touching several triggers or caught in a blast (`FindInRadius`) are met in another order than before; no order was
  ever promised.
- From Phase 3: the client with 1000 monsters, entities numbered 4096 and up in a browser, `hw_doom.nav` out of date.

### What actually shipped in Phase 5 (2026-12-22)

**Measured before building.** A throwaway preload (not kept in the repo) wrapped `ServerMovement` in the benchmark, with
Phase 4's scene and arguments: 1000 monsters, 4 clients, one timed run at a time.

**What a blocked monster costs**, stock, one run with counters (41.0 ms per frame, 40.1 without them):

- 393 `moveToGoal` calls per frame, 288 of them (73%) end in `newChaseDir`: 13.9 ms, a third of the frame.
- 6.5 directions tried per `newChaseDir`, 25% of them already tried in the same call. 24% of the calls find no way at all,
  after 11.4 tries (5.4 ms).
- 91% of the failed tries hit another monster, 7% the world, 1% a ledge.

**Candidates**, means of three runs in mirrored order (`forward` and `none`: one run), milliseconds per frame:

| Candidate | frame | runs | `newChaseDir` per frame | units/s walked | stood still | degrees/s turned |
|---|--:|---|--:|--:|--:|--:|
| stock | 34.4 | 31.5, 34.1, 37.4 | 287 | 54 | 124 | 249 |
| `lean` | 27.3 | 26.0, 26.3, 29.7 | 293 | 55 | 104 | 250 |
| `lean` + pause | 25.9 | 24.3, 28.5, 25.0 | 216 | 45 | 148 | 169 |
| `lean` + commit | 27.5 | 24.3, 24.0, 34.1 | 143 | 67 | 50 | 135 |
| `lean` + commit + pause | 23.1 | 23.3, 22.9, 23.1 | 100 | 62 | 53 | 92 |
| `lean` + queue | 23.0 | 22.4, 23.7, 22.8 | 90 | 23 | 154 | 75 |
| `lean` + forward only | 26.6 | 26.6 | 371 | 13 | 582 | 160 |
| `lean`, `newChaseDir` does nothing | 22.0 | 22.0 | 0 | 0 | 855 | 0 |

"Stood still" counts monsters that walked under 16 units in the 10 s. No candidate brought the horde measurably closer to
the players than stock; the noise there is larger than the differences.

- `lean`: same outcome, less work. One tree query per think collects the monsters around; a direction whose end lies inside one
  of them in both of `movestep`'s traces fails without a trace; a direction already tried only turns the monster; one relink per
  think instead of one per failed try (a trigger it stands in is touched once per think, not once per try). It also covers the
  direct step of `moveToGoal`. Run against stock on the same state and dice: `newChaseDir` 113,833 of 113,833 calls equal
  (soldiers, knights, ogres), `moveToGoal` all equal for soldiers and wizards, 40,321 of 40,322 for dogs (17 more in a second
  dog run). The logged dog cases are the bug below.
- pause: after every direction failed, only the direct step is tried for 0.3 to 0.7 s.
- commit: a sidestep that worked is kept for 2 to 5 more thinks while it stays free (DOOM's `movecount`).
- queue: beside another monster, it looks for a way around only every fourth think.

**A bug found on the way**: `ServerCollision.#updateClipTrace` replaced a trace that started solid with a nearer hit that did not,
and forgot `startsolid`. Quake 2's `SV_ClipMoveToEntities` keeps it. In a dense pack of dogs a monster stepped into another one
(47 of 135,015 rejected directions in one run, none in the two others).

**Shipped** (committed on `many-npcs`, engine only):

- `source/engine/server/physics/ChaseAttempt.ts` (new): what a monster learns while it looks for a direction in one think: the
  boxes around it (`isOccupied`), the directions that failed (`hasFailed`), and whether another monster was in the way
  (`blockedByMonster`).
- `ServerMovement`: `moveToGoal` runs on one attempt per think and holds the new behavior (`#keepSidestep`, `#goAround`; the numbers
  are `KEPT_STEPS_MIN`/`MAX` and `PAUSE_MIN`/`MAX`). `stepDirection` and `newChaseDir` take the attempt as an optional last
  parameter. A failed `stepDirection` no longer relinks; `moveToGoal` does it once.
- `ServerCollision`: `startsolid` stays (decision 14); `passesThrough(mover, touch)` is split off `#shouldSkipTouch`.
- `scripts/simulate-monster-chase.mts` runs again: its `ChaseNavigator` policy crashed before this phase (no `gameAI` in its game).

**The numbers**, HEAD against the working tree, alternating, three runs each, the scene and arguments above, mean milliseconds:

| | frame | runs | physics | players | sends | p95 |
|---|--:|---|--:|--:|--:|---|
| before | 33.2 | 32.7, 33.4, 33.5 | 26.1 | 5.0 | 2.0 | 52.5 to 55.8 |
| after | **22.0** | 22.7, 21.5, 21.7 | 15.3 | 4.8 | 1.8 | 31.0 to 36.6 |

The machine drifts between sessions: the same "before" read 36.1 in Phase 4 and 40.1 in this session's first run. Compare only runs
taken in turns. At 40 ms before, the same saving (a third) would leave about 26.5, over the budget.

**Deviations**: `closeEnough` is asked before a kept sidestep (the measured prototype asked after). Flying and swimming monsters
keep today's behavior between monsters too: their steps climb and dive, so the box check leaves them out.

**Tests**: `test/physics/server-movement.test.ts`: a sidestep is kept, then dropped after its steps or when blocked; boxed in, it
searches once, faces its goal, and walks on when the way is free; what is not a monster causes neither; one relink and no trace
when boxed in; in 400 fixed random crowds `ChaseAttempt` refuses only what the real traces refuse; owners, points and triggers do
not block. `test/physics/server-collision.test.ts`: `startsolid` survives a nearer hit. `mockedSV` has an empty area by default.
Last runs: `npm test` 4123/4123, `npm run typecheck` zero errors, ESLint clean.

**Verification**: the shipped `newChaseDir` against HEAD's on the same state and dice in hordes of soldiers and dogs: 22,176 of 22,176
calls equal. `simulate-monster-chase.mts` (`e1m1` and `e1m3`, 60 paths): output identical to HEAD's, so a lone monster chases as
before. **No browser run**: nobody has looked at a horde moving this way yet.

**Docs**: none affected; the behavior is described in the JSDoc of `ServerMovement.moveToGoal`.

**Left open**:

- How the horde looks in the game: the developer's eye on it.
- Only soldiers on `hw_e1m2` were timed.
- `ClientEngineAPI`'s client trace merges hits the way `ServerCollision` did and can lose `startsolid` as well. It traces points,
  so no monster steps through it; not touched.
- From Phase 3: the client with 1000 monsters, entities numbered 4096 and up in a browser, `hw_doom.nav` out of date.

### What actually shipped in Phase 6 (2026-12-22)

**Measured before building** (Node, 228 soldiers, 613 vertices and 30 joints each): posing 0.6 ms, skinning on the CPU 3.7 ms. The
rest of the cost was sending and drawing: in Phase 3's scene the skinned vertices were uploaded 782 times per frame, about 14 MiB,
once per shadow map face and once for the view.

**Shipped** (committed on `many-npcs`, engine only):

- `source/engine/client/renderer/models/SkeletalPoses.ts` (new): the poses of a frame in one RGBA32F texture, made once per entity and
  drawn frame. `R.RenderView` starts the frame with `SkeletalPoses.beginFrame()`.
- `shaders/include/skeletal-pose.glsl`, `shadow-skeletal.vert`/`.frag` (new), `skeletal.vert`: the vertex shader skins.
- `SkeletalModelRenderer`: the mesh is uploaded once, in its bind pose; `prepareEntities` uploads the view's poses together;
  `renderShadowCasters` draws all casters of a mesh as instances. `ModelRenderer` has these hooks with defaults that do what was done
  before.
- `ShadowMap`: `collectShadowCasters` runs once per light instead of once per cube face, `renderShadowCasters` per face.
- `SkeletalMeshData.joints` (`SkeletalAnimation.jointsOfMesh`): only the joints that place a vertex, and their parents, are posed for
  drawing. Tags sample their own joint chain, so they are not affected. The shambler has 613 joints and needs 269: 12.1 to 5.6 ms for 228 of them; a
  crowd mixed evenly of the twelve monsters 2.4 to 1.8 ms.
- `LightSampler`: the trace works on numbers instead of a vector per node, and does not read a lightmap color that the light grid
  replaces. `Lightgrid.findCellInto` walks the octree once for the eight corners of a cell. 12.5 to 4.4 µs per point on `hw_e1m2`.
- `EntityLighting` takes the exponential of the smoothing once per entity instead of 15 times.
- `SkeletalAnimation.skinMeshInto` is gone, nothing used it anymore.

**The numbers**, real GPU (Radeon 890M, 1920x1080, `gl_msaa 4`, `hw_e1m2`, soldiers), one run each, milliseconds of CPU per drawn frame,
means of five half-second windows:

| | before | GPU skinning | shipped |
|---|--:|--:|--:|
| models drawn | 281 to 290 | 235 to 239 | 220 to 229 |
| top-down shadow | 9.9 | 2.6 | 2.3 |
| point light shadows | 22.8 | 0.5 | 0.9 |
| skeletal models | 13.4 | 5.8 | 4.4 |
| prediction | 3.2 | 3.8 | 3.6 |
| **total** | **57.7** (30.7 to 94.4) | **20.6** (18.7 to 21.8) | **19.5** (17.5 to 22.3) |

The runs differ in the models drawn and in how many point lights were on, so the columns are no exact comparison: "before" had more of
both. On software GL, with the same scene and about 265 models, the first step took the total from 16.7 to 11.2 ms, and the second, in
a pair of runs of its own, from 12.9 to 11.7. The GPU needs 19 to 35 ms in the last run (40 to 100 before); it is not part of the budget.

What is left of the 19.5 ms, by CPU profile (sampled, so it does not add up with the sections): drawing the entities 5.7 (their light 1.8,
their reflection probes 1.6, half of that tracing lines of sight again after 8 units of movement), posing 2.8, prediction 3.6.

**Deviations** from design G6: more than shadow maps, since skinning, posing and entity light were the larger part once the shadow
draws were cheap.

**Tests**: `test/renderer/skeletal-model-renderer.test.ts` skins the recorded uploads as the shader does (poses once per frame, shared by
shadows and view, a horde beyond the first texture, instanced casters by mesh); `shadow-map.test.ts` (casters found once per light);
`skeletal-animation.test.ts` (`jointsOfMesh`); `lightgrid.test.ts` (a cell's corners are where `findPoint` finds them);
`light-sampler.test.ts` (two floors one above the other). Last runs: 4127/4127 (engine 3585, games 542), `npm run typecheck` zero errors,
ESLint clean on the changed files.

**Verification**:

- Old and new light sampler on `hw_e1m2` (light grid and deluxemap, 380,000 points) and `test2` (neither, 180,000 points): no difference.
  Skinning matrices with and without the joint list, thirteen models: 128,232 numbers, no difference.
- Software GL, 26 frozen monsters of nine models, before against after: only the sky and the clock of the picture differ visibly.
- Real GPU: a picture of the horde with two point light shadow maps active looks right. Nobody has compared the shadows of a moving
  horde by eye.
- Not looked at in a browser: players (shirt and pants colors, spine bend), view weapons and translucent skeletal models.

**Docs**: `docs/skeletal-models.md` ("Drawing", mesh data), `docs/shader-chunks.md`, `docs/frame-profiling.md`, `docs/README.md`, `README.md`.

**Left open**:

- **The budget**: 3.5 ms too much. Prediction (3.6 ms, Phase 7) alone will not close it, since it cannot go to zero. Next candidates:
  one instanced draw per mesh and material in the view (uniforms, binds and light are per entity now), and choosing the
  reflection probes of an entity less often, which can be seen and needs the developer's decision.
- A check of the budget with 200 models drawn.
- Three ESLint errors that were there before (`no-unsafe-enum-comparison` in `ScreenFrame.ts` and `Viewport.ts`), not touched.
- Phase 5's horde has been seen in a still picture only, not in motion by a person.

### What actually shipped in Phase 7 (2026-12-22)

**Measured before building** (Node, `hw_e1m2`, the real `CL.SetUpPlayerPrediction` and `CL.PredictMove`, 228 monsters and 20 to 60 brush
models). Per replayed command: 0.03 ms against the world, 0.43 to 0.64 against the 228 boxes, 0.22 to 0.27 against 60 brush models. Building
the physents took 0.08 to 0.10 ms, twice per host frame, and nothing read the second build.

**Shipped** (committed on `many-npcs`, engine only):

- `Pmove`: a trace or a position test skips a physent whose bounds the move does not touch (`PhysEnt.canBeTouched`).
  `Pmove.limitReach(origin, velocity, msec, commands)` has `addEntity` leave out what the coming commands cannot reach: QuakeWorld's 256
  units plus what speed, acceleration and steps add.
- `_snapPosition` stops at the first candidate nothing can beat; its `break` left only the innermost of three loops.
- `CL.SetUpPlayerPrediction` runs once per frame instead of twice and collects nothing when no command is pending.
- `ServerClientPhysics._setupPhysents` limits the reach too.
- `measure-horde.mts`: `moves=`, the usercmds per stub and server frame. `Pmove.MAX_PHYSENTS`, used nowhere, is gone.

**The numbers.** Client, one build of the physents and the prediction, 228 monsters and 20 brush models, milliseconds:

| | 1 command pending, standing | running | 4 pending, standing | running |
|---|--:|--:|--:|--:|
| before | 0.56 | 0.75 | 1.94 | 2.90 |
| after | 0.08 | 0.12 | 0.19 | 0.25 |

Server, Phase 3's scene (1000 monsters, 4 clients, clients still), mean milliseconds, one run at a time:

| usercmds per frame | | runs | frame | players |
|--:|---|--:|--:|--:|
| 3 | before | 2 | 32.8, 41.0 | 14.7, 18.2 |
| 3 | after | 2 | 20.9, 22.5 | 2.8, 3.1 |
| 1 | before | 1 | 26.0 | 5.7 |
| 1 | after | 1 | 23.4 | 1.7 |

The client in a browser, one GPU run with Phase 6's script (Radeon 890M, 1920x1080, `gl_msaa 4`, 86 °C at most), milliseconds of CPU per drawn
frame, means of five half-second windows. Phase 6's column is its last run, so one run each:

| | Phase 6 | Phase 7 |
|---|--:|--:|
| models drawn | 220 to 229 | 227 to 234 |
| prediction | 3.6 | 0.8 |
| skeletal models | 4.4 | 4.2 |
| top-down shadow | 2.3 | 2.6 |
| point light shadows | 0.9 | 1.0 |
| dynamic lightmap | 1.1 | 1.5 |
| **total** | **19.5** (17.5 to 22.3) | **17.2** (15.8 to 19.3) |

The two windows above 18 ms had the most expensive point light shadows. On average 1.1 commands were pending, 2 at most.

**What instancing the skeletal view pass could save**, by the CPU profile of that run: at most 1.2 ms per drawn frame (0.8 of GL calls, 0.4 of
probe uniforms and binds), less what filling an instance buffer costs. Entity light (0.9), the choice of probes (0.5) and posing (0.5) stay.

**The server's budget was met in Phase 5 only because a stub sends one usercmd per server frame.** A client at 60 frames per second sends three,
and the server collects the physents for each: that was 33 to 41 ms. It is met with three now.

**Deviations** from design G1: the server does not ask its broad phase for the physents. An entity that turns solid without being
linked again (id1's zombie getting up) is missing from the octree until it moves, and players would walk through it. It walks the edicts
and leaves out the distant ones before building anything.

**Kept on purpose**: a player inside *world* solid is `allsolid` only when no entity is listed, however far away. It decides what fall speed a stuck
player keeps. Skipped entities count as before, so nothing changes.

**Tests**: `pmove.test.ts` (an entity a trace hits is never skipped, 6000 random moves with turned doors; the `allsolid` rule),
`pmove-determinism.test.ts` (random runs with and without the limit end in the same state), `cl.test.ts` (reach by pending commands
and speed), `server-client-physics.test.ts` (a solid entity that is not linked is collected), `client-host.test.ts` (order). Four planted bugs were
each caught. Last runs: 4133/4133 (engine 3591, games 542), `npm run typecheck` zero errors, ESLint clean on the changed files.

**Verification**: old against new movement on `hw_e1m2` (with brushes and with hulls only) and `hw_village`, 7,225 random commands in crowds, about 2,900 of them
free and the rest stuck in something: every state equal. 738 brush models of 60 maps: none is solid outside its bounds.

In a browser on software GL (12 to 17 frames per second, server in the worker): walking, stairs, a jump, walls, a secret door and 20 standing
monsters. The player stops at a monster without entering its box and without jitter, and at rest the predicted and the server origin are equal.
Not checked: lifts and moving brushes, a chasing crowd that pushes, jitter at 60 frames per second, mouse look.

**Docs**: `docs/frame-profiling.md` (`moves=`).

**Left open**:

- The client's budget. Scaling only the skeletal and top-down sections from 230 to 200 models gives about 16.3 ms: an estimate, and inside
  the spread of the windows.
- Instancing the skeletal view pass, at most 1.2 ms. Light and probes become per-instance values in shader chunks that alias and mesh models
  share, so it is a phase of its own.
- Choosing an entity's probes less often (at most 0.5 ms) can be seen: the developer's decision.
- How it feels to walk through a chasing horde: the developer's eye on it.

### What actually shipped in Phase 8 (2026-12-22)

**Shipped**: no code. The measurement below, and this plan (committed on `many-npcs`).

**How it was measured.** Phase 7's scene (Radeon 890M, 1920x1080, `gl_msaa 4`, `hw_e1m2`, soldiers, server in the worker, production build with
readable names), two GPU runs, 84 and 86 °C at most. A throwaway script recorded every half-second window of `r_speeds 2` by itself, instead of
typing `r_profile` five times. In run 2 it counted the monsters drawn in the view and placed more until there were 200.

**Model draw calls are not monsters.** The counter Phases 6 and 7 read as "models drawn" also counts dropped weapons, torches and what mirrored
views draw. In run 2, 230 draw calls were 201 monsters, so those phases measured fewer monsters than their tables suggest.

**The numbers**, milliseconds of CPU per drawn frame. The error is the standard error over blocks of 2.5 s:

| | windows | monsters in the view | total | windows over 16 |
|---|--:|--:|--:|--:|
| **run 2** | 61 | 199 (193 to 202) | **15.66 ± 0.16** (13.6 to 19.6) | 18 |
| run 1, no mirrored view | 35 | not counted, 202 draw calls | 15.30 | 11 |
| run 1, mirrored view in every frame | 10 | not counted | 18.10 | 9 |
| run 1, all windows | 61 | not counted | 16.25 ± 0.37 (12.6 to 20.8) | 33 |

- **The budget is met as an average**, by 0.3 ms. It is not a ceiling: 18 of the 61 windows of run 2 are over 16.
- **Point light shadows explain most of the swing.** Fitted over run 2: 14.9 ms with 200 monsters and no point shadow, plus 1.5 for each point
  light with a shadow (its shadow map and the dynamic lightmap that comes with it). A frame had 0.57 of them on average.
- Phase 7's 17.2 ms at as many draw calls came from five windows with more point lights: 0.8 ms more dynamic lightmap and 0.5 more point light
  shadows, 0.3 more in the skeletal models, 0.2 in the overlays.
- Run 2 by section: skeletal models 3.9, top-down shadow 2.9, collecting the transparent pass 0.8, prediction 0.7, entity list 0.7, dynamic
  lightmap 0.7, world 0.6, point light shadows 0.5.

**The mirrored view.** In run 1 a planar reflection (`r_planar_reflections`, 1 by default) switched on and off, probably as the crowd hid and
uncovered its plane. It draws some 80 models again. The planar sections cost 4.0 ms of CPU instead of 0.2, and the skeletal models 1.2 less,
because the poses are then made in the mirrored view, which comes first. The frame's total was 2.8 ms higher; those windows also had more point
lights (1.06 against 0.56 with a shadow). No mirrored view appeared in run 2 or in Phase 7's tables.

**Deviations**: none; the measurement decided against the instancing.

**Tests**: none added or run, no source file changed.

**Verification**: the two GPU runs are the measurement; run 1's screenshot shows the crowd drawn correctly.

**Docs**: none affected. `docs/frame-profiling.md` already says that the draws of mirrored views count and their entities do not.

**Left open**:

- With a mirrored view the client is over its budget, by about 2 ms. Instancing would help there twice (the view and the mirror), but its gain is only
  estimated: at most 1.2 ms for the view (Phase 7), not measured for the mirror. Accepted for now (decision 17).
- The margin is 0.3 ms on one machine, one map and one monster. Monsters with several materials or more joints cost more.
- From Phase 7: choosing an entity's probes less often (at most 0.5 ms, can be seen), and the developer's eye on a chasing horde.
- From Phase 3: the client with 1000 monsters, entities numbered 4096 and up in a browser, `hw_doom.nav` out of date.

### After the pre-merge review (2026-12-22): brush entities no longer stretch the octree's nodes to the map's origin

**Shipped** (committed on `many-npcs`), `source/shared/Octree.ts`:

- A node's box grew by every item's `origin` as well as by its box, so that the sphere query, which went by the origin, stayed right.
  A brush entity (door, trigger, plat) has its origin at (0,0,0) and its box elsewhere: every node on the way down to one reached to the
  map's origin, and box queries passing between the two could not skip it.
- Now an item with a box is filed and found by the box alone. `iterateInSphere` yields the items whose box touches the sphere, with the
  distance of the box from the point (zero inside it), the same meaning "touches" has in `getItemsInAABB`; an item without a box is still the
  point at its origin. It reads the boxes the node keeps beside its items instead of each item's `origin`, and no longer allocates a vector
  per item tested. `Octree.nearest` follows (its JSDoc says so). No signature changed.
- Who is affected: nobody's results. The only sphere queries are the navigation graph's (`Navigation.ts`, `nearest` and
  `iterateInSphere`), on nodes without a box. The server's edicts and the collision triangles are only asked by box. The distance is now
  a square root instead of `Math.hypot`, which can differ in the last digit.

**Measured** (Node, throwaway scripts, three runs each, the same items found before and after):

| | before | after |
|---|--:|--:|
| 300,000 box queries, 1000 monster boxes and 300 brush boxes with their origin at (0,0,0) | 109 to 138 ms | 50 to 63 ms |
| the same, the brushes' origins inside their boxes | 47 to 68 ms | 52 to 54 ms |
| 200,000 sphere queries of radius 256 over 8000 points (2.2 million found) | 3.0 to 4.0 s | 1.2 to 1.5 s |
| 200,000 `nearest` within 512 over the same points | 11.9 to 12.9 s | 3.7 to 4.2 s |

The scene is synthetic: how many of a real map's nodes hold a brush entity was not counted, and the headless benchmark was not run again.

**Tests**: `test/common/octree.test.ts`, 9 pass. New: a door whose origin is far from its box is found at its box and not at its origin, by
box, sphere and `nearest`; 3000 fixed random steps of points and of boxes with their origin at (0,0,0) coming, moving and going through
splits and merges, both queries and the distances compared with a full scan, every other query at the map's origin. The existing 3000
steps now expect the sphere query to go by the box. The full suite and `typecheck` are run by the session that merges.

**Left open**: a node's box only grows until the node is empty, so a tree whose items wander for long prunes worse over time (as before
this change, not measured).

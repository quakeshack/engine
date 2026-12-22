# More than 1k NPCs: measure, then fix what the numbers name

## Status

Plan written 2026-12-21 on the branch `many-npcs` (engine, id1 and Hellwave), stacked on `engine-structure` while
G1's PRs are in review (quakeshack/engine#20, quakeshack/game#3, quakeshack/hellwave-game#2); rebased onto `main` once
they merge. Q1 to Q3 decided (see "Decisions").

Done: **Phase 1** (2026-12-21, sounds for every edict number, protocol 48), committed on `many-npcs`. Checked in a browser with small entity numbers only (see its entry).
**Phase 2** (2026-12-21, measuring tools: the `ent_create` cheat, `sv_speeds`, `scripts/measure-horde.mts`, the client
counters), committed on `many-npcs` (engine and id1); checked in a browser (see its entry).

Next: **Phase 3** (baseline): run the benchmark at the N and K of design F, record the numbers and a profile here, one
browser run (asked for first). Read Phase 2's "Left open" first: `hw_e1m2` holds only some 770 of 1000 soldiers.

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
4. and on: from G, one candidate per phase, each re-measured with the same benchmark before and after.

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

## Open questions

4. **Budgets** (after Phase 3): what the server frame may cost at 1k monsters and 4 clients (proposed: half the 50 ms
   tick, in Node on the developer's machine), and the client's frame rate with how many in view.
5. **Order of the fix phases** (after Phase 3), from section G.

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

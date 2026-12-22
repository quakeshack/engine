# Model precache during play: a model or sound precached while the map runs reaches every client

## Status

Planned 2026-12-21. G1 design item 6 ("Model precache during play", finding F2) in
[plan-file-sync.md](plan-file-sync.md), picked by the developer as the next design item after the quit fixes
(2026-12-21).

- **Branch:** `engine-structure` (all of G1 is on one branch, plan-file-sync.md decision 3). Engine only: no game
  precaches a model during play today (see "Context"), and the decisions change neither game.
- **Decided 2026-12-21:** Q1 to Q7, each as recommended (see "Decisions"). No open questions.
- **Phases 1 to 3 done 2026-12-21**, all three in the plan's own session at the developer's request ("in one rush"
  while away), not one per fresh session. Reviewed by the developer and committed on `engine-structure`, one commit
  per phase. See the phase entries below.
- **The plan is done**, and with it G1 design item 6. Not checked in a browser (Q7, and no run was asked for):
  see each phase's Verification.
- Line references are as of `1c07fe34`. Nothing was run for this plan; everything below was read from the code.

## Context

Researched 2026-12-21 from the code at `1c07fe34`, and from FTE and Quake 2 for prior art.

### The server already handles a precache during play

`ServerEngineAPI.PrecacheModel` ([ServerEngineAPI.ts:372](../source/engine/server/ServerEngineAPI.ts#L372)) appends
the name and its `ModelPrecacheFlags` to `server.modelPrecache`, starts an asynchronous load and stores the promise
(`#storeLoadingModel`, [:425](../source/engine/server/ServerEngineAPI.ts#L425)), which swaps the promise for the
model when it resolves. While a map loads, `Server.WaitForPrecachedResources`
([Server.ts:990](../source/engine/server/Server.ts#L990)) does that for the whole list instead. `Edict.setModel`
([Edict.ts:718](../source/engine/server/Edict.ts#L718)) takes a model that is still loading and sets the size when
it arrives. So a model precached during play works on the server: in a worker, in the page's thread and on a
dedicated server alike (each has its own `Mod`; `ModelScope.server`).

Nothing tells a client. The model list goes out once, in `svc.serverdata`
([ServerMessages.ts:249](../source/engine/server/ServerMessages.ts#L249), `ModelPrecacheList`), and the client
resolves model indexes against what it loaded from that list: `model_precache[modelindex] || null` in
`parseStaticEntity` ([ClientServerCommandHandlers.ts:316](../source/engine/client/ClientServerCommandHandlers.ts#L316))
and `parsePacketEntities` ([:429](../source/engine/client/ClientServerCommandHandlers.ts#L429)). An entity whose
index the client does not know gets `model = null` and stays invisible: the index goes out again only when it
changes (`u.model`, [ServerMessages.ts:505](../source/engine/server/ServerMessages.ts#L505)), so nothing fills it in
later. That is F2.

### Sounds have a message, and it does not work either

`svc.loadsound` (102, [Protocol.ts:118](../source/engine/network/Protocol.ts#L118)): `[byte] index [string] name`,
read by `handleLoadSound` ([ClientServerCommandHandlers.ts:706](../source/engine/client/ClientServerCommandHandlers.ts#L706)).
The server sends it in one place only: `ServerMessages.startSound`
([ServerMessages.ts:124](../source/engine/server/ServerMessages.ts#L124)), when the sample is not in
`soundPrecache`. Three problems:

1. **`PrecacheSound` during play sends nothing.** It only appends the name
   ([ServerEngineAPI.ts:355](../source/engine/server/ServerEngineAPI.ts#L355)). id1's `BaseEntity.startSound` and
   `spawnAmbientSound` call `PrecacheSound` before every sound (id1 `entity/BaseEntity.ts:682`, `:690`), so for id1
   the sample is always in the list by the time `startSound` looks, and `svc.loadsound` never goes out. A sound id1
   first plays during play has an index no connected client knows: the client drops it
   (`parseStartSoundPacket`, `if (sound)`), until the client connects again.
2. **It goes unreliably.** `svc.loadsound` is written to `server.datagram`, the shared unreliable part of each
   client's datagram. A lost packet loses the mapping for the rest of the map.
3. **It arrives after the sound that needs it.** The sound itself goes into each client's `expedited_message`,
   and `sendClientDatagram` writes that before `server.datagram`
   ([ServerMessages.ts:923-950](../source/engine/server/ServerMessages.ts#L923-L950)). The client parses
   `svc.sound` for an index it does not have yet, drops it, then learns the index. The first play is lost even when
   the message arrives. The test pins the shared datagram (`test/physics/server-messages.test.ts`, "broadcasts the
   loadsound notification on the shared datagram"), not what the client hears.

### What games do today

No game precaches a model during play. id1's `BaseEntity.setModel` precaches only while `IsLoading()` (id1
`entity/BaseEntity.ts:560`), so a model that was not precached at load throws `Edict.setModel: ... not precached`.
Hellwave spawns monsters and items during play and precaches every class up front for that reason
(`HellwaveServerGameAPI`, hellwave `GameAPI.ts:145-159`). Sounds are precached during play all the time, through
id1's `startSound` (above).

### How the client loads models

`parseServerData` reads the lists and stops reading the connection (`processingServerDataState = 1`,
[ClientConnection.ts:319](../source/engine/client/ClientConnection.ts#L319)) while it loads every model and sound
asynchronously, in chunks of ten; then it replaces `model_precache` and `sound_precache` in one go
([ClientServerCommandHandlers.ts:239](../source/engine/client/ClientServerCommandHandlers.ts#L239)) and resumes the
rest of the packet. Messages that arrive meanwhile wait in the driver, so a precache message after `serverdata` is
read only once the list is in place.

Loading is `Mod.ForNameAsync(name, false, ModelScope.client, { collisionGeometry: false, sidecar, playerColors })`
with the hints from the flags byte. A load takes a file fetch (the asset layer caches it), so during play it is not
instant, unlike in FTE or Quake 2, which load synchronously.

What a model needs before it is drawn, besides loading:

- **Brush models** (`.bsp` items such as id1's ammo boxes): `R.PrepareModels` ([R.ts:714](../source/engine/client/R.ts#L714)),
  run once per map by `R.NewMap`, gives their faces a place in the lightmap atlas (`Lightmaps.AddModel`), uploads
  the atlas and builds their display lists (`BrushModelRenderer.prepareModel`). `Lightmaps.AllocBlock` throws
  `SysError('Lightmaps.AllocBlock: full')` when the atlas is full ([Lightmaps.ts:344](../source/engine/client/renderer/lighting/Lightmaps.ts#L344)),
  which ends the page. `EnvProbes.NewMap` runs after `PrepareModels` and assigns batches from the display lists.
- **Mesh models** (`.obj`): `MeshModelRenderer.prepareModel` uploads their buffers, also only from `PrepareModels`.
- **Alias, sprite and skeletal models**: nothing; the loader uploads, or the renderer builds on first draw.

Who reads `model_precache` besides the entity parsers: `ClientEngineAPI.GetModel` ([ClientEngineAPI.ts:474](../source/engine/client/ClientEngineAPI.ts#L474))
throws `HostError` for a name it does not find and reads `.name` of every slot (a hole would throw a `TypeError`);
the games call it from client entity handlers and the HUD (id1 `ClientAPI.ts:225` for the view model,
`Gibs.ts`, `Bubbles.ts`, `EffectEvents.ts`; Hellwave `MuzzleFlash.ts`). `ClientEntities.deserialize`
([ClientEntities.ts:1169](../source/engine/client/ClientEntities.ts#L1169)) looks models up by name for a savegame.
`ClientCollisionModelSource` reads slots with `?? null`. The development command `viewmodel`
([ClientHost.ts:598](../source/engine/client/ClientHost.ts#L598)) overwrites the viewthing's slot with a model the
client loaded on its own.

### Ordering of reliable and unreliable messages

`sendClientMessages` ([ServerMessages.ts:988](../source/engine/server/ServerMessages.ts#L988)) sends each client's
datagram first and its reliable `client.message` after it, and the reliable one only when `CanSendMessage` (the
last one was acknowledged). `server.reliable_datagram` goes into every connected client's `client.message`
(`updateToReliableMessages`). So the entity update that carries a new model index always reaches the client before
a reliable precache message written in the same frame, and over a real network possibly several frames before.
Whatever the client does with the index, it has to fill the model in when the precache message and the load
complete.

### Protocol and demos

- `Protocol.version` is 46 ([Protocol.ts:3](../source/engine/network/Protocol.ts#L3)); the client refuses any other
  version in `serverdata` and `svc.version`. Every change to the messages so far bumped it without compatibility
  (46 removed `svc.temp_entity`, "demos of older protocols no longer play", docs/game-module-contract.md).
- Model indexes are one byte on the wire (`u.model`, `svc.spawnstatic`, the player's model in clientdata), sound
  indexes too (`svc.sound`, `svc.spawnstaticsound`). Nothing on the server stops either list at 256 entries; the
  257th model would go out as index 0 or wrap.
- A demo records every message as the client received it (`ClientDemos.writeDemoMessage`, called from
  `ClientConnection`), and `record` must start before the connection (`CL.Record_f`), so a demo always holds
  `serverdata` and would hold a precache message where it arrived. Playback runs the same parser. Nothing in the
  demo code itself has to change; old demos stop playing with the version bump, as they did at 46.

### Savegames

A savegame stores each entity's fields, `modelindex` among them (id1 `BaseEntity`, `@serializable modelindex`), and
`ServerSavegame.load` starts the map again (`SpawnServer`), which builds a fresh precache list from the map's spawn
functions, then puts the saved fields back ([ServerSavegame.ts:106-140](../source/engine/server/ServerSavegame.ts#L106-L140)).
A model precached during play before the save is not in the fresh list: the restored `modelindex` names another
model or none, and `setModel` with the model's name would throw. Today this cannot happen for models (no game
precaches one during play); once this plan lands, it can. Sounds are looked up by name at every `startSound`, so
they are not affected. `Def.gamestateVersion` (3) is checked strictly on load ([ClientHost.ts:534](../source/engine/client/ClientHost.ts#L534)):
a change to the saved format refuses older saves.

### Prior art (checked in the source, `~/Work/private/fteqw`, `~/Work/private/Quake-2`)

- **FTE and DarkPlaces**: one message for every kind of late precache, `svcfte_precache` (77) and `svcdp_precache`
  (54): `[short] index [string] name`, the top two bits of the index giving the kind (`PC_MODEL 0x0000`,
  `PC_SOUND 0x8000`, `PC_PARTICLE 0x4000`; fteqw `engine/common/protocol.h:596`). `PF_precache_model_Internal` and
  `PF_precache_sound_Internal` write it to `sv.reliable_datagram` whenever `sv.state != ss_loading`
  (`engine/server/pr_cmds.c`). A sound started before it was precached is precached on the spot and the sound
  itself is sent reliably too, "so it doesn't arrive before the precache" (`engine/server/sv_send.c:1317-1326`).
  The client loads synchronously (`CL_ParsePrecache`, `engine/client/cl_parse.c`).
- **Quake 2**: models and sounds are config strings; `SV_FindIndex` sends `svc_configstring [short] index [string]`
  to everyone reliably (`MULTICAST_ALL_R`) when `sv.state != ss_loading` (`server/sv_init.c:32-61`).

Both broadcast reliably, both key the index as a short, both send only outside loading. Neither has to wait for a
load on the client.

## Goals

- A model precached while the map runs reaches every connected client, reliably, and is drawn on every entity that
  uses it once it has loaded, including entities that got its index before the model arrived.
- The same for sounds (if Q3 says so): a sound precached during play, explicitly or by `startSound`, is known to
  every client before the client is asked to play it in the same frame.
- Clients that connect later get the model in `serverdata`, as now; a demo replays the precache message where it
  was received.
- A precache that cannot work fails loudly on the server: list overflow at 256, and brush models (Q4).

## Non-goals (this pass)

- Static entities and ambient sounds made during play. `Edict.makeStatic` ([Edict.ts:804](../source/engine/server/Edict.ts#L804))
  and `ServerEngineAPI.SpawnAmbientSound` ([ServerEngineAPI.ts:91](../source/engine/server/ServerEngineAPI.ts#L91))
  write to `server.signon`, which only clients connecting later read: one made during play never reaches a
  connected client. A separate gap, recorded as F14 in plan-file-sync.md.
- Wider indexes on the wire (more than 256 models or sounds). The new message can carry a short; the entity
  updates stay one byte.
- Downloading a file the client does not have; the asset layer fetches every file on demand anyway.
- Changing either game to precache lazily. A game change, if any, is decided separately (Q7).

## Design

### A. The message (Q1)

Decided (Q1): one message in the FTE and DarkPlaces shape, replacing `svc.loadsound`:

```
svc.precache  [short] index | kind   [string] name   ([byte] ModelPrecacheFlags, models only)
```

Kind in the top two bits as in FTE (`0x0000` model, `0x8000` sound; `0x4000` and `0xc000` refused). The flags byte
after a model's name is ours: the same hints `serverdata` carries (`noSidecar`, `playerColors`). It reuses number
102 (`loadsound` gone, no alias, as with `temp_entity`) or takes the next free number; the phase picks, the
version goes to 47. A new `PrecacheMessage` class next to `ModelPrecacheList`
(`source/engine/network/PrecacheMessage.ts`) writes and reads it, so server and client share one format and the
test covers both ends.

### B. Server: what a precache during play sends

In `ServerEngineAPI.PrecacheModel` and `PrecacheSound`, when `server.loading` is false:

- A new entry writes `svc.precache` straight into the reliable `client.message` of every client at `CONNECTED` or
  later (Quake 2's `MULTICAST_ALL_R`; not `server.reliable_datagram`, which is copied into those messages only after
  the game wrote the frame's reliable sounds, see Phase 1). A model precached again with more options while the map runs (new `playerColors` or
  sidecar flags) sends the message again with the merged flags; collision geometry is server-only and sends
  nothing.
- A client that connects in the same frame gets the name in `serverdata` and the message as well; the client's
  handler ignores a message for a slot that already holds the same name with the same flags.
- Overflow: a list that would reach 256 entries throws `HostError` naming the model or sound (both lists, loading
  or not), since the wire cannot carry the index.
- `ServerMessages.startSound` for a sample not in the list goes through `PrecacheSound` instead of writing its own
  message, and a sound whose precache went out in this frame is written to each client's reliable `client.message`
  instead of `expedited_message`, after the precache (FTE's rule). Its "was not precached" print stays (as a
  developer print or warning, the phase decides).
- Brush models (Q4): `PrecacheModel` of a brush model while the map runs throws `HostError` ("precache it while
  the map loads"), decided from the name (`.bsp`) before any load starts. While loading nothing changes.

### C. Client: loading a model during play

`ClientState.model_precache` becomes `(BaseModel | null)[]`, with `null` for an index the client has heard of but
not loaded (or failed to load), and a parallel `model_names: string[]` so a slot is known by name while it loads.
Every reader is null-safe (`GetModel`, `deserialize`, `R.PrepareModels`, the viewthing).

The handler for a model:

1. Validates the index (1 to 255, refuse otherwise like `svc_lightstyle`), records name and flags.
2. Starts `Mod.ForNameAsync(name, false, ModelScope.client, options)` without blocking the parser; the game keeps
   running.
3. When the load resolves, and only if it still belongs to this map (the client's map `Scope`,
   [ClientState.ts:226](../source/engine/client/ClientState.ts#L226), or a generation number like `Sound.#generation`;
   a load that finishes after a disconnect or map change is dropped):
   - prepares it for drawing: a new `R.PrepareModel(model)` that does for one model what `PrepareModels` does per
     model (mesh buffers; nothing for alias, sprite, skeletal; brush models never get here, Q4);
   - stores it in its slot;
   - fills it in on every entity that has its index and no model: a `ClientEntities` method that walks the dynamic
     and static entities (`modelindex === index && model === null`), sets `model` and `syncbase` as the parsers do.
4. A failed load prints a warning with the name and leaves the slot `null`.

The handler for a sound stays what `handleLoadSound` does (`S.PrecacheSound` starts the load; `S.StartSound`
already waits for a sound that is loading).

### D. What an entity shows until its model arrives (Q2)

Decided (Q2): nothing, as an entity with model index 0 does today, and its model from the first frame after the load
(C.3). The entity is otherwise live on the server and the client: it moves, its sounds play, only its model is missing.

### E. The client game while a model loads (Q6)

`GetModel(name)` throws `HostError` for a name not in the list. A model precached during play is in the list (by
name) before it has loaded. Decided (Q6): `GetModel` keeps its contract for a loaded model, throws with a message
that says "still loading" instead of "not precached" for one that is loading, and a new `FindModel(name):
BaseModel | null` (the `find*` naming rule) answers `null` for both, for game code that may run before a late
model arrives. Both engine API sides of the contract (`source/shared/GameInterfaces.ts`) and
`docs/game-module-contract.md`. Neither game has to change, since neither precaches during play.

### F. Protocol, demos

Protocol 47 (A). Demos need no code: the precache message is recorded and replayed where it arrived, and playback
loads the model through the same handler while the demo runs on. Tests cover a precache message read from a
recorded message buffer.

### G. Savegames (Q5)

Decided (Q5): `ServerSavegame.load`, after putting the fields back, gives each restored entity that has a `model`
the index of that name, precaching the model first if the fresh list lacks it (with `meshCollision` when the entity
is `SOLID_MESH`). No client is connected then: `ClientHost.RestoreGame` disconnects, has the server restore, and
only then connects (`ClientLifecycle.resumeGame`), so the model goes out in `serverdata` and the save format stays
as it is (no `gamestateVersion` bump). But `server.loading` is already false (`#finalizeServerSpawn` runs inside
`SpawnServer`, [Server.ts:1011](../source/engine/server/Server.ts#L1011)), so to `PrecacheModel` this is "during
play": the broadcast reaches nobody (harmless), and the brush model refusal (Q4) must not apply here. The phase
either does the remap before the server counts as running, or precaches through a path that skips the refusal;
it picks, and a test with a saved brush model entity (an id1 ammo box) pins it.

### H. `viewmodel`

The development command `viewmodel` writes its own model into the viewthing's precache slot on the client
([ClientHost.ts:598](../source/engine/client/ClientHost.ts#L598)), which also changes every other entity using that
slot. With a real precache during play it can ask the server instead (precache and `setModel` on the viewthing,
through the server controller like `setViewthingFrame`). Left as it is in this plan (Q7: no browser check of the
model path); worth doing when a test map with a `viewthing` exists.

## Phasing

Each phase leaves `npm test`, `npm run typecheck` and ESLint green and is committed on `engine-structure` only after
the developer says yes.

1. **The message, and sounds** (A, B for sounds, protocol 47): `PrecacheMessage`, `svc.precache` replaces
   `svc.loadsound`, `PrecacheSound` during play broadcasts, `startSound` goes through it and sends the first sound
   reliably, the 256 limit for sounds. Fixes the live sound gap on its own.
2. **Models** (B for models, C, D, E): the server broadcasts models with their flags and refuses brush
   models (Q4), the client loads, prepares and fills in entities, the 256 limit for models, `FindModel`.
3. **Savegames** (G). Closes G1 design item 6 in plan-file-sync.md.

## Documentation

- `docs/game-module-contract.md`: precaching during play (what reaches clients, when the model is there, brush
  models, the 256 limit, `FindModel`), protocol 47 and the removed `svc.loadsound` (Phases 1 and 2).
- `docs/client-entities.md`, "Models have to be precached by the server": a model precached during play arrives
  later, `FindModel` (Phase 2).
- `docs/server-worker.md`: nothing (the viewthing calls stay, H).
- JSDoc of `ServerEngineAPI.PrecacheModel`, `PrecacheSound`, `ClientEngineAPI.GetModel`, `FindModel`,
  `ClientState.model_precache`, `PrecacheMessage` (the phase that changes each).
- `README.md`: no feature list entry; nothing a player sees changes.
- `docs/events.md`: no event (none planned).

## Testing

- A new `test/common/precache-message.test.ts`, next to `model-precache-list.test.ts`: `PrecacheMessage` round
  trip for a model with flags and a sound; a kind of `0x4000` refused.
- `test/physics/server-messages.test.ts`: replace the loadsound test. A sound precached during play is broadcast on
  `reliable_datagram`; one precached while loading is not; `startSound` of an unknown sample puts the precache and
  then the sound into the reliable message, not the expedited one (fails on today's code); overflow throws.
- `test/common/server-engine-api.test.ts`: `PrecacheModel` during play writes the message with flags, again with
  merged flags, not while loading; a brush model during play throws (Q4), while loading it does not.
- `test/client/client-server-command-handlers.test.ts`: an entity update with an unknown index, then the precache
  message, then the load: the entity has the model (fails on today's code); a load that finishes after a map change
  is dropped; a repeat message for a loaded slot is ignored; `GetModel` while loading, `FindModel`.
- `test/server/server-savegame.test.ts` (or `test/common/savegame.test.ts`, whichever drives
  `ServerSavegame.load`): a model precached during play, saved, loaded: the entity's index names it.
- Browser (Q7): the model path is covered by unit tests only, with a live check later when a game precaches a
  model during play. Phase 1 may check in a browser that a sound id1 first plays during play reaches the client
  (the precache message with `developer 1`, the sound's channel), if such a sound can be found; a run is asked for first (one at a time). Each phase log says what was not checked.

## Decisions

Asked 2026-12-21, each answered with the recommended option.

1. **Q1. The message**: one `svc.precache` in the FTE/DarkPlaces shape (`[short] index | kind`, name, a flags byte
   for models), replacing `svc.loadsound`; protocol 47. (Not chosen: a separate `svc.loadmodel` beside
   `svc.loadsound`.)
2. **Q2. Until the model arrives**: the entity shows nothing, and gets its model as soon as the load finishes;
   entities that got the index first are filled in (C.3). (Not chosen: a placeholder box; the server holding the
   index back until every client acknowledged.)
3. **Q3. Sounds**: in this plan, Phase 1: `PrecacheSound` during play broadcasts reliably, and the first play of a
   sound precached in that frame goes reliably after the precache (FTE's rule).
4. **Q4. Brush models during play**: refused on the server, `HostError` telling the game to precache the `.bsp` at
   load. Supporting them (atlas append, display lists, env probes) is left for when a game needs it.
5. **Q5. Savegames**: at load, each restored entity's `modelindex` is set from its `model` name, precaching the
   model first if the fresh list lacks it; no format change, no `gamestateVersion` bump.
6. **Q6. The client game while a model loads**: `GetModel` keeps its contract and says "still loading" when it
   throws for a loading model; a new `FindModel(name): BaseModel | null` on `ClientEngineAPI` answers `null` for a
   model not precached or still loading. Neither game changes.
7. **Q7. Browser check**: unit tests only for the model path in this plan; a live check later, when a game
   precaches a model during play. `viewmodel` stays as it is (H). (Not chosen: `viewmodel` through the server,
   which needs a test map with a `viewthing`; a cheat command `precache`.)

## Phase log

### What actually shipped in Phase 1 (2026-12-21)

Done in the same session as the plan and Phases 2 and 3, at the developer's request ("in one rush", while away), so
not in a fresh session.

- **Shipped**: `source/engine/network/PrecacheMessage.ts` (`PrecacheKind`, `PrecacheMessage.write`/`read`,
  `MAX_INDEX` 255). `Protocol.version` 47, `svc.precache` is 112 (102, `loadsound`, left free with a comment, as 23
  is). Server: `ServerEngineAPI.PrecacheSound` announces a new sound while `!server.loading` through
  `ServerMessages.broadcastPrecache` (straight into the reliable `client.message` of every client at `CONNECTED` or
  later, which is the state `sendServerData` leaves a client in) and remembers it in
  `server.soundsAnnouncedThisFrame`; `ServerEngineAPI.StartSound` precaches a sound that was not precached (a
  developer print instead of the old `Print`); `ServerMessages.startSound` no longer precaches, asserts the index,
  and writes the sound to `client.message` instead of `expedited_message` when its index was announced this frame.
  `sendClientMessages` clears the set after the messages went out, `#setupModelPrecache` at a map start. The 256th
  sound throws `HostError`. Client: `handlePrecache` replaces `handleLoadSound`; a model announcement only prints a
  developer message (Phase 2).
- **Deviations**: the announcement does not go through `server.reliable_datagram` (Design B said so): that buffer is
  copied into the clients' messages only at the start of `sendClientMessages`, after the game wrote the sound
  straight into `client.message`, so the sound would have come first. Writing each client's message directly is what
  FTE's reliable multicast does. Design B is corrected.
- **Noticed**: `#finalizeServerSpawn` sets `loading = false` and then runs two physics frames before it sends
  `serverdata` again to the clients that were connected through the map change. A sound precached in those frames is
  announced to them ahead of the new `serverdata`; harmless (the new list holds it and replaces the client's), and
  Phase 2's map guard drops a model load started that way.
- **Tests**: new `test/common/precache-message.test.ts` (round trip, the kind bits as FTE lays them out, unknown
  kinds and indexes refused). `test/physics/server-messages.test.ts`: the loadsound test replaced by "a sound started
  during play without a precache is announced first, and goes reliably after it" (fails on the old code: the
  announcement went to the shared datagram) and "a sound precached while the map loaded goes unreliably".
  `test/common/server-engine-api.test.ts`: announced once, to `CONNECTED` clients only; the 256th sound refused.
  `test/client/client-server-command-handlers.test.ts`: a sound announced in a packet plays from the next message of
  the same packet; svc 102 refused. `test/common/protocol.test.ts` pins 47; `test/server/paused-datagrams.test.ts`'s
  fake server got the new set. Last run: `npm test` 4044 of 4044, `npm run typecheck` 0 errors, ESLint clean on
  every changed file.
- **Verification**: no browser run (not asked for while the developer was away). Whether id1 plays a sound during
  play that it did not precache at load was not looked for.
- **Docs**: `docs/game-module-contract.md`, "A sound can be precached at any time".
- **Left open**: a later play of an announced sound goes unreliably and can still overtake the announcement when
  the reliable channel is waiting for an acknowledgement (FTE has the same window).

### What actually shipped in Phase 2 (2026-12-21)

Same session as Phase 1.

- **Shipped**: server: `ServerEngineAPI.PrecacheModel` announces a new model while `!server.loading` with its
  `ModelPrecacheFlags` (`#announceModel`, through `ServerMessages.broadcastPrecache`), and again when a later precache
  changes the flags (`sidecar`, `playerColors`; collision geometry alone announces nothing); it refuses a `.bsp`
  while the map runs and the 256th model in any state (`HostError`); a brush model is never announced. Client:
  `ClientState.model_precache` is `Array<BaseModel | null>`, with `modelNames`, `modelFlags` (filled from
  `serverdata` too) and `modelLoads`, all cleared by `clear()`. `loadPrecachedModel` in
  `ClientServerCommandHandlers.ts` starts `Mod.ForNameAsync` without blocking, ignores an announcement it already has
  (loaded or loading, same flags), keeps the slot's old model while a re-announced one reloads, and on arrival (only
  if `modelLoads[index]` is still that load, so a map change or disconnect drops it) calls the new
  `R.PrepareModel(model)` (mesh buffers; `false` for a brush model, which then stays out with a warning), stores the
  model and calls the new `ClientEntities.assignLateModel(index, model, previous)` (server and static entities with
  that index and no model, or the slot's previous one; sync base as the parsers set it). `ClientEngineAPI.FindModel`
  (`null` while not loaded); `GetModel` goes through it and says "has not loaded" for a known name. Null-safe readers:
  `ClientCollisionModelSource`'s state type; the others already were (`?.`/`instanceof`), except `GetModel`.
- **Deviations**: none from the design. The design's guard ("map `Scope` or a generation number") became the
  pending load itself in `modelLoads`, which `clear()` empties.
- **Tests**: `test/common/server-engine-api.test.ts`, "PrecacheModel": announced with its hints during play, nothing
  while loading, announced again only for changed hints, a brush model refused during play and taken while loading,
  the 256th refused. `test/client/client-server-command-handlers.test.ts`, "svc.precache": an entity that got the
  index first gets the model once it has loaded (with `FindModel` `null` and `GetModel` saying "has not loaded"
  while it loads; fails on Phase 1's code, which only printed), a load finishing after a map change is dropped (the
  next map's entity with the same index stays empty), a repeat announcement starts no second load, a model the
  renderer cannot prepare stays out with a warning. The real `Mod` is patched with `patchMembers` (the engine mocks
  only hold `Mod`). `alias-collision-geometry.test.ts` and `precache-sidecar.test.ts`: their server stand-ins say
  `loading: false` and have a `broadcastPrecache` stub; `entity-tags.test.ts` and `sprite-sequence-queries.test.ts`
  follow the slot type. Last run: `npm test` 4053 of 4053, `npm run test:game` 532 of 532, `npm run typecheck` 0
  errors, ESLint clean on every changed file.
- **Verification**: unit tests only (Q7). Not seen in a browser: a model arriving during play, mesh models
  (`R.PrepareModel` uploads their buffers outside `R.NewMap` for the first time), a demo carrying the message.
- **Docs**: `docs/game-module-contract.md`, "A model can be precached while the map runs"; `docs/client-entities.md`,
  the precache bullet (`FindModel`).
- **Left open**: the client game is not told when a late model arrives (no event; a handler that wants it polls
  `FindModel`). `viewmodel` still overwrites a shared slot on the client (Design H).

### What actually shipped in Phase 3 (2026-12-21)

Same session as Phases 1 and 2.

- **Shipped**: `ServerSavegame.restore` hands `#applyEdicts` a lookup (`#modelIndexOf`) that, after each entity's
  `deserialize` and before it is linked, sets a non-zero `modelindex` from the entity's `model` name; a model missing
  from the fresh list is precached first (`meshCollision` for a `SOLID_MESH` entity) with `server.loading` set for
  that call only, so it is not announced and a brush model is not refused, and goes out in `serverdata` when the page
  connects. No save format change.
- **Deviations**: the design left the brush model case to the phase ("before the server counts as running, or a
  path that skips the refusal"): it is the second, by setting `loading` around the one precache. An entity saved
  with index 0 keeps it, whatever name its `model` holds (a hidden entity stays hidden).
- **Tests**: `test/server/server-savegame.test.ts`, "ServerSavegame.restore" › "model indexes": a model precached
  during play before the save is precached again and the index names it (fails on the old code: not precached), a
  model now at another index gets its index from its name (fails on the old code), a missing brush model is
  precached, an entity hidden with index 0 stays at 0. Last run: `npm test` 4057 of 4057, `npm run test:game` 532 of
  532, `npm run typecheck` 0 errors, ESLint clean on every changed file, `npm run build:production` and
  `npm run dedicated:build:production` succeed.
- **Verification**: unit tests only. A real save and load of a game that precached a model during play needs a game
  that does, which neither does.
- **Docs**: none beyond Phase 2's (the save format did not change).
- **Left open**: nothing of this plan. For a live check later: a game precaching a model during play, seen on a
  second client, in a demo, and across a save and load; id1's sounds precached during play heard on a remote client.

# Game Module Contract

A game module is a directory under `source/game/<name>/` whose `main.ts` hands the engine three things: an `identification`, a `ServerGameAPI` class and a `ClientGameAPI` class. This page describes what the engine calls on them, in which order, and how the compiler keeps a game and the engine in agreement.

Game modules never import engine files. Everything they need from the engine arrives through the API objects below, and the shared types live in [`source/shared/GameInterfaces.ts`](../source/shared/GameInterfaces.ts). That file is the source of truth: every member there documents who calls or writes it and when.

## Two directions

| Types | Direction | What it is |
| :--- | :--- | :--- |
| `ServerEngineAPI`, `ClientEngineAPI` | game → engine | Objects the engine passes to a game's constructor and `Init`. Everything a game may use from the engine hangs off them. `ServerEngineAPI` is an instance that belongs to one server (`source/engine/server/ServerEngineAPI.ts`), so a server running in a worker hands the game the instance of its own realm; always use the one you were given and do not keep it in a module-level variable shared with the client side. `ClientEngineAPI` is an instance too (`source/engine/client/ClientEngineAPI.ts`; both are built on `CommonEngineAPI` in `source/engine/common/CommonEngineAPI.ts`): the page has exactly one, the composition root creates it and the client hands it to the game's `Init` and constructor. The types are derived from the real classes. |
| `ServerGameInterface`, `ClientGameInterface` | engine → game | What the engine calls, reads and writes on a running game instance. |
| `ServerGameConstructor`, `ClientGameConstructor` | engine → game | The class itself: the constructor plus the static hooks (`Init`, ...). |
| `GameModuleInterface` | engine → game | The whole module: `identification` plus both constructors. This is what `main.ts` exports. |

## Making the compiler check a module

A game declares that its classes implement the instance interfaces, and its `main.ts` asserts the whole module against the engine's contract:

```typescript
// source/game/<name>/main.ts
import type { GameModuleIdentification, GameModuleInterface } from '../../shared/GameInterfaces.ts';

import { ServerGameAPI } from './GameAPI.ts';
import { ClientGameAPI } from './client/ClientAPI.ts';

export const identification = {
  name: 'My Game',
  author: 'me',
  version: [1, 0, 0],
  capabilities: [],
} satisfies GameModuleIdentification;

export {
  ClientGameAPI,
  ServerGameAPI,
};

// Compile-time check only: fails the typecheck when this module drifts from the engine's contract.
({ identification, ServerGameAPI, ClientGameAPI }) satisfies GameModuleInterface;
```

```typescript
export class ServerGameAPI implements ServerGameInterface { /* ... */ }
export class ClientGameAPI implements ClientGameInterface { /* ... */ }
```

- `implements` reports instance-side drift on the class member. The `satisfies` line covers what `implements` cannot: the constructor signature, the static hooks and the identification.
- A game that extends another game's API class inherits the `implements` but still asserts `satisfies` in its own `main.ts`, because its statics and constructor can differ.
- `npm run typecheck` runs these checks. It gates the Cloudflare build (`npm run build:wrangler`) and the Docker `test` stage, because Vite and esbuild strip types without checking them.
- A game's unit tests (`source/game/<mod>/test/`) are `.test.ts` files and are checked by the same command, so a test double that mirrors an outdated signature fails the typecheck. Their typed stand-ins (an edict, an engine API, a game API) are in the engine's `test/support/`.

## Identification and capabilities

- `name` and `author` must be identical on client and server. The server announces them, and the client refuses to connect on a mismatch.
- `version` is `[major, minor, patch]`. The client hands the server's version to `ClientGameAPI.IsServerCompatible`.
- `capabilities` lists optional engine behaviors the game opts into, from the `gameCapabilities` enum in `source/shared/Defs.ts`. Unknown values are rejected when the module loads. The enum is empty at the moment, so every game declares `[]`: the last capability, `CAP_ENTITY_BBOX_ADJUSTMENTS_DURING_LINK`, became the entity member `linkPadding` (see [Entities](#entities)).

## Lifecycle

### Loading, once per process

1. `ClientHost.Boot` (the page) or `DedicatedHost.Init` (a dedicated server) calls `GameModule.Init()`. It picks the game directory (`-game <dir>`, `?game=<dir>` in the browser, or the build-time default), loads its `main.ts`, and checks the runtime shape: identification, supported capabilities, both classes present.
2. `ServerGameAPI.Init(ServerEngineAPI)` runs. It is static, and the place to register cvars.
3. On a client, `ClientGameAPI.Init(ClientEngineAPI)` runs next (for example to register menu pages), followed by `ClientGameAPI.GetStartGameInterface(ClientEngineAPI)`. Return `null` to keep the engine's default way of starting a game.

From then on the optional static `ClientGameAPI.DrawLoading(ClientEngineAPI, progress)` draws the loading screen, every frame while the client is connecting or changing level. It is static because most of that time there is no game instance: the server is still being started or has not answered. It returns whether it showed the progress; if not, the engine draws its own bar.

### Server, per map

`SV.SpawnServer` runs for `map`, `restart`, `changelevel` and loading a savegame:

1. `new ServerGameAPI(ServerEngineAPI)` creates a fresh instance. Nothing carries over except `serverflags` and the players' spawn parameters (see below).
2. The engine calls `prepareEntity(edict, 'player')` for every player slot and asks `getClientEntityFields()`.
3. `init(mapname, serverflags)` runs.
4. The worldspawn entity is created with `prepareEntity` followed by `spawnPreparedEntity`.
5. Every entity in the map's entity lump gets the same two calls. `prepareEntity` returns the entity it created (or reused) and the engine attaches it to the edict (`edict.entity`) before `spawnPreparedEntity`; `null` skips the entity. `ServerEngineAPI.SpawnEntity` uses the same pair when the game spawns entities at runtime.

### Server, every frame

- `frametime` is written once per frame. `time` is written right before every call into the game.
- `startFrame()` runs first. Then, for each entity, the engine runs physics and calls the entity's own methods (`think`, `touch`, ...), and for each connected client it calls `PlayerPreThink`, runs the movement physics, then calls `PlayerPostThink`.
- While `force_retouch` is non-zero the engine re-links every entity so stationary triggers re-check their contacts, and decrements it once per frame.

### Server, per player

1. When a client asks to spawn, the engine calls `prepareEntity(edict, 'player', { netname, colormap, team })`, then the player entity's `restoreSpawnParameters(data)`, then `ClientConnect(edict)` and `PutClientInServer(edict)`. While a savegame is being restored, the last two are skipped.
2. When the client reports that it finished loading, the optional `ClientBegin(edict)` runs.
3. The `kill` command calls `ClientKill(edict)`.
4. A command the game's client sent with `ClientEngineAPI.SendCommand(name, ...args)` arrives at the optional `ClientCommand(edict, name, args)`, as in Quake 2 and GoldSrc. It is for what an impulse, a single number, cannot say, such as a place. It comes reliably and in order, but not together with the player's movement: when it is read, the commands that move the player in this frame have not run. The engine's own commands (`say`, `kill`, ...) go to the engine first. The arguments are whatever the player's client sent, so check them.
5. When a spawned client leaves and the engine can still talk to it (it disconnected, was kicked, or the server shut down), `ClientDisconnect(edict)` runs. It is not called for a client dropped because its connection failed.
6. The `give` cheat (with `sv_cheats`) asks the optional `canGive(classname)` before it spawns an entity of the class in front of the player. Without the hook it gives nothing; id1 allows `item_*` and `weapon_*`.
   The `ent_create <classname> [count]` cheat asks the optional `canSpawn(classname)` the same way before it places `count` entities of the class on free spots around the player, facing the player. Without the hook it creates nothing; id1 (and Hellwave, which inherits it) allows `monster_*`.
7. `aim` and `say_team` ask the optional `areTeammates(first, second)`: `aim` never picks a teammate as its target, `say_team` reaches the sender and their teammates. `say_team` first asks the optional `usesTeams()` whether the game is played in teams right now: without that hook, or while it answers false (id1 with `teamplay 0`), team chat reaches everybody and `areTeammates` is not asked. Without `areTeammates` nobody is a teammate, so `aim` takes every target and `say_team` reaches everybody. The engine knows no team rule itself: the `color` command writes `team` (pants color + 1), the game decides what it means (id1: the same `team` other than 0 while its `teamplay` is on).
8. Voice chat asks the optional `getVoiceReach(speaker, listener, hostReach)` how a player's voice reaches another one: `voiceReach.none`, `voiceReach.proximity` (from where the speaker is, within hearing) or `voiceReach.global`. It is asked for every pair of spawned players, both ways separately, in each server frame in which the speaker talks, so the answer may change in the middle of a sentence: a game that mutes the dead cuts them off when they die. `hostReach` is what the host has set with `sv_voip_proximity`; return it to leave the choice to the host, ignore it to force your own. Without the hook the host's setting applies. The server enforces the answer, a client is never sent a voice it must not hear. How far a voice by proximity carries is `sv_voip_range`, which a game may set with `SetCvar`.

### Changing level and shutting down

- On `changelevel` the engine first reads `serverflags` and asks every connected player entity for `saveSpawnParameters()`, then runs the per-map steps above. The old game instance is replaced, and `shutdown` is **not** called on it.
- `shutdown(isCrashShutdown)` runs when the server is shut down: quitting, `map` and `restart`, a local player leaving their own listen server (loading a savegame during a local game does this too), or a failed map load.

### Savegames

`serialize()` and `deserialize(data)` carry game-wide state. Entities are saved separately through their own `serialize()`/`deserialize()`. On the client, `saveGame()` and `loadGame(data)` do the same for client state.

### Client, per map

Every `serverdata` message starts this sequence, on connect and after every `changelevel`:

1. The server announces its game `name`, `author` and `version`. The client rejects a different name or author, then asks `ClientGameAPI.IsServerCompatible(version)`.
2. `new ClientGameAPI(ClientEngineAPI)` creates a new instance. The previous one is replaced without `shutdown()`.
3. The client loads the map's models and sounds, then calls `init()`, followed by `loadGame(data)` when a savegame is being restored.
4. While connected, the engine writes the server's `clientdata` updates into `clientdata` and forwards client events to `handleClientEvent(code, ...args)`.
5. Every frame: `startFrame()`; the view is calculated (by the game's `calcView(input, result)` when it has one, by the engine otherwise), then `updateRefDef(refdef)`; `draw()` for the HUD (not with `nohud`), then the optional `drawOverlay()` (also with `nohud`, for what must stay visible such as a pause sign). The engine reads `viewmodel` to draw the first-person weapon.
6. `GetClientEdictHandler(classname)` is asked when a client entity is assigned a classname. That covers both entities mirrored from the server and client-only ones a game spawns itself with `ClientEngineAPI.SpawnClientEntity(classname, { persistent })`: a client-only classname has no server entity class, so the game resolves it from its own table (for example a registry of handler classes keyed by classname). A persistent client-only entity is captured by savegames, including its model name and whatever its handler's `serialize()` returns. See [Client Entities](client-entities.md).
7. When the client disconnects, `shutdown()` runs, if `init()` ran: a client that leaves (or quits) while the map is still loading drops the instance without either, so `shutdown()` may rely on what `init()` set up.

## Who writes what

| Member | Written by | Read by | Notes |
| :--- | :--- | :--- | :--- |
| `ServerGameInterface.time` | engine | game | Right before every call into the game. |
| `ServerGameInterface.frametime` | engine | game | Once per frame. |
| `ServerGameInterface.force_retouch` | game sets, engine decrements | engine | While non-zero, every entity is re-linked each frame. |
| `ServerGameInterface.serverflags` | game | engine | Game-defined bits that survive a changelevel (for example Quake's episode runes). Passed to `init`. |
| `ClientGameInterface.clientdata` | engine writes its contents | game | Must be non-null before the first server update arrives. |
| `ClientGameInterface.viewmodel` | game | engine | A `null` model draws nothing. `sequence`, `animtime` and `framerate` are optional and play a sequence of a skeletal model; see [The first-person weapon](skeletal-models.md#the-first-person-weapon). |
| `ClientGameInterface.calcView(input, result)` | game | engine | Optional. Calculates the first-person view in place of the engine's: the eye and the weapon go into `result`. `ClientEngineAPI.View.CalculateDefault(input, result)` is the engine's own, for a game that adjusts it. The engine does the pitch drift before, and the weapon's model and frame, `updateRefDef` and the chase camera after. |
| `ClientGameInterface.hudReservedHeight(viewsize)` | game | engine | Optional. Pixels at the bottom of the screen that the HUD keeps, so the 3D view is drawn above them. Without it the view has the whole height. |

## Entities

A game's server entities are its own classes. What the engine expects of one, the object on `ServerEdict.entity`, is
the interface `ServerEntity` in `source/shared/ServerEntity.ts`, re-exported by `GameInterfaces.ts`. Each member's JSDoc
says who writes it and what the engine does with it. Optional members are ones a game may leave out: the engine then
does without. `GameTrace.entity` and the edicts the lookups return carry the same interface.

| Members | Written by | Read by | Notes |
| :--- | :--- | :--- | :--- |
| `origin`, `angles`, `velocity`, `avelocity`, `flags` | game and engine physics | engine | The physics moves entities and sets or clears `FL_ONGROUND` (with `groundentity`). |
| `mins`, `maxs`, `size`, `model`, `modelindex` | engine (`setSize`, `setModel`) | engine | |
| `absmin`, `absmax` | engine | engine | Every time an entity is linked into the world. |
| `linkPadding` | game | engine | Optional. How much wider `absmin`/`absmax` are made on each side when the entity is linked, so triggers and touches reach it from that far (Quake: 1 unit, 15 horizontally for items). No padding when absent or `null`; collision still uses `mins`/`maxs`. |
| `movetype`, `solid`, `gravity`, `nextthink`, `ltime`, `owner`, `goalentity`, `enemy`, `ideal_yaw`, `yaw_speed` | game | engine | The engine clears `nextthink` before calling `think`; the step movement writes `ideal_yaw`. |
| `frame`, `skin`, `effects`, `alpha`, `colormap`, `sequence`, `animtime`, `framerate` | game | engine | Sent to clients. |
| `health`, `takedamage`, `team`, `deadflag` | game | engine | `health <= 0` is dead to the engine (`checkclient`, `kill`, savegames). |
| Player: `netname`, `v_angle`, `button0`-`button2`, `impulse` | engine | game | From the client and every user command. |
| Player: `view_ofs`, `punchangle`, `weaponframe`, `frags`, `dmg_take`, `dmg_save`, `dmg_inflictor`, `fixangle`, `clientdataFields` | game | engine | Sent to the client; the engine clears `dmg_take`, `dmg_save` and `fixangle` once sent. |
| Worldspawn: `message`, `sounds` | game | engine | The level name and the CD track, sent when a client connects. |
| `think`, `touch`, `blocked`, `saveSpawnParameters`, `restoreSpawnParameters`, `clear`, `free`, `equals` | game implements | engine calls | `touch` from a trigger gets the entity that entered (`null` once freed) and no push vector. |
| `navigationTeleport()` | game implements (optional) | engine calls | Once per map, by the navigation build: a teleporter returns its `destination` and whether `monsters` use it, `null` when it sends nobody. The engine links the nodes around the entity's box to the destination ([Navigation](navigation.md)); which entities teleport, where to and whom is the game's (id1's `trigger_teleport`). |
| `enteringWater(contents)`, `leavingWater(contents)`, `touchingLand(fallSpeed)` | game implements (optional) | engine calls | From the toss and step physics: a liquid entered or left (any liquid, `contents` says which), and a `MOVETYPE_STEP` entity landing after a fall faster than a tenth of `sv_gravity` (`fallSpeed`, the downward speed before the move). The engine plays no sound of its own there; Quake's splash and landing sounds are the game's (id1 plays them). |

A game's entity class declares `implements ServerEntity`, so that `npm run typecheck` reports drift between the two (id1's
`BaseEntity` does). The engine attaches an entity to its edict itself, from what `prepareEntity` returns, so a game never
writes `edict.entity`, which it sees read-only. What the engine hands back is typed as `ServerEntity`; a game narrows it to
its own class in one place, with `instanceof` its base class (id1: `BaseEntity.fromEngine`), not with casts. A game's
code outside its tests imports nothing from `source/engine/` (`test/common/engine-boundaries.test.ts`).

**Names the engine knows.** Three classnames: `player` (every client slot) and `worldspawn` (edict 0) are created by the
engine, and the `view*` development commands act on the first `viewthing` on the map, so a game that wants them defines
one. Map keys reach `prepareEntity` as the map spells them, except `angle`, which becomes `angles` (yaw only). Quake's
`light` key is the game's to store: id1 keeps it as `light_lev`, the name QuakeC had to give it.

## Player movement

Server and client run the same movement code (`Pmove`) on the same commands and have to get the same result, so a game tunes it in
two places and the engine carries both to the client:

- **Behavior switches:** `SetPmoveConfiguration(config)` on the server API and on the client API (prediction needs it too), with a
  `PmoveConfiguration` (QuakeWorld-style, the default) or a `PmoveQuake2Configuration`, both in `source/shared/Pmove.ts`.
- **Tuning values:** the `sv_*` cvars `sv_gravity`, `sv_stopspeed`, `sv_maxspeed`, `sv_spectatormaxspeed`, `sv_accelerate`,
  `sv_airaccelerate`, `sv_wateraccelerate`, `sv_friction`, `sv_waterfriction` and `edgefriction`. Changing one takes effect on the server
  and, through the usual cvar sync, in the prediction of every connected client. A game sets them with `SetCvar`; a Quake 2 game
  applies `PmoveQuake2MoveVars` (same file) for the values of `qcommon/pmove.c`.

## What is not part of the contract

- **Static helpers a game adds for its own use**, such as lists of maps or start-server entries for its menus. The engine never calls them, so they can be named and shaped freely.
- **The static `Shutdown` hooks.** Both constructors declare them, but the engine has no module-unload path yet and never calls them.
- **Entity members only the game uses**, such as `spawn`, `use` or `interact`: the engine never calls them, so they are not in `ServerEntity`. A game calls `spawn` from its own `spawnPreparedEntity`.

## Current behavior worth knowing

- A changelevel replaces the game instance on both sides without calling `shutdown`. Do not rely on `shutdown` for per-map cleanup.
- `isCrashShutdown` is never `true` today: no engine path raises it.
- `ClientDisconnect` is skipped for clients whose connection failed, so a game cannot rely on it to clean up after every departing player.
- **The server keeps only the bounds of a model it precaches**, which is all `setModel` reads. An alias model's triangles and poses (about 70 times larger in memory than in the file) are only kept when the game says so: `ServerEngineAPI.PrecacheModel(name, { meshCollision: true })`. Every entity that is solid as `SOLID_MESH` needs its model precached that way, from `_precache` or from `setModel` while loading (set `solid` first). Without it the entity is traced as its bounding box and the server prints a warning once per model. Precaching a model again with the option reloads it with its geometry, so the order of calls does not matter. Brush and mesh (`.obj`) models are not affected. Players run into the triangles too, once the entity has a size (`mins` and `maxs` differ). A skeletal model (IQM) works the same way, and a trace that hits one reports the joint it hit in `GameTrace.joint` (-1 otherwise; `docs/skeletal-models.md`, "Collision").
- **`PrecacheModel(name, { sidecar: false })` says an image sprite has no settings file** (`<name>.json`), which saves the lookup on the server and, as a flags byte after each model name in `serverdata` (`ModelPrecacheFlags`, protocol 43), on every client. Leaving it out looks for the file, and precaching the model again without it loads the file after all. See [Sprites](sprites.md).
- **`PrecacheModel(name, { playerColors: true })` marks a model players wear** (`ModelPrecacheFlags.playerColors`, protocol 46): the clients build the shirt and pants translation of its skins (an alias model's; other types ignore it) and draw it in each player's colors, and player updates leave out the model index of a player wearing it (`PF_MODEL`). The engine used to give the colors to `progs/player.mdl` by name. Precaching a model again with more options reloads it with what every precache asked for. id1 precaches its player model this way.
- **A model can be precached while the map runs**, except a brush model (`.bsp`), which throws `HostError` then: its faces need room in the clients' lightmap atlas, which is built when the map loads. The model is announced to every connected client (`svc.precache`, protocol 47) with the hints of its options, and a later precache that changes the hints (`sidecar`, `playerColors`) announces it again. A client loads it without holding up the game; an entity that wears it shows no model until it has loaded and gets it then. On the client, `ClientEngineAPI.FindModel(name)` answers `null` for a model that has not loaded (yet), and `GetModel(name)` throws, saying whether the model was not precached or has not loaded. A map has at most 255 models (entity updates carry the index as a byte); one more throws `HostError`.
- **A sound can be precached at any time.** `PrecacheSound` while the map runs announces the sound to every connected client (`svc.precache`, protocol 47, which replaced `svc.loadsound`), and `StartSound` with a sound that was not precached precaches it first (a developer message says so). A sound started in the frame it was precached is sent reliably, after its announcement, so the first play is not lost; later plays go unreliably as usual. A map has at most 255 sounds (the index is a byte); one more throws `HostError`.
- **`StartSound` takes any entity number and a channel from 0 to 255.** Until protocol 48 `svc.sound` and `svc.stopsound` packed the entity and channel into one short, read signed: an entity from 4096 on played its sounds on a wrong entity and a channel above 7 did not fit. Both messages now open with a field mask whose bit 3 (FTE's and DarkPlaces' `NQSND_LARGEENTITY`) sends the entity as a `uint16` and the channel as a byte when the short cannot hold them (an entity from 8192 on, a channel from 8 on); a sound that fits costs what it did (`network/SoundMessage.ts`).
- **Static entities and ambient sounds are made while the map loads only.** `makeStatic()` and `SpawnAmbientSound` go into the signon, which a client reads once, when it connects; while the map runs both throw `HostError` (one would be missing on every client already connected, and after loading a savegame). An entity placed during play stays an entity (`IsLoading()` tells which case it is), and a sound looping on an entity replaces an ambient sound.
- **`registered`** (both APIs, and the read-only console variable) is true when the game data has `gfx/pop.lmp`, as Quake's registered `pak1.pak` and LibreQuake do; the content is not checked, as in FTE. The engine knows no other edition: Quake's mission packs would be game modules of their own, chosen with `-game` (`-rogue`, `-hipnotic` and `gameFlavors` are gone).
- **`GetSequenceDuration(modelName, sequence)` and `GetSequenceIndex(modelName, name)`** exist on both `ServerEngineAPI` and `ClientEngineAPI`: how long a sequence plays (so an effect can remove itself when it is over), and the number of a named sequence. They answer for every model that has sequences, image sprites and skeletal models (a Quake `.spr` has none, and its number is its `frame`); they replaced `GetSpriteSequenceDuration` and `GetSpriteSequenceIndex` in protocol 44, without aliases. The model has to be precached; on the server it also has to have finished loading, so ask while the map runs. See [Sprites](sprites.md) and [Skeletal models](skeletal-models.md#sequences).
- **`GetTagIndex(modelName, tagName)` on both engine APIs and `GetEntityTag(entity, tagName, outOrigin, outAngles)` on `ClientEngineAPI`** find a tag of a model (every joint of a skeletal model is one) and where it is in the world for the pose the entity is drawn in this frame, so a game can put an effect on a muzzle or a hand without copying the animation. `GetEntityTag` fills the two vectors and returns `false` when the entity has no model with that tag; the angles are in the convention of an entity's `angles`. See [Skeletal models](skeletal-models.md#tags).
- **`ClientEngineAPI.SetEntityJointAngles(entity, jointName, angles)`, `ClearEntityJointAngles(entity)` and `SetEntityPitchesBody(entity, pitchesBody)`** let a game's client handler turn joints of an entity's skeletal model on top of its animation (a spine that bends with the look pitch) and keep the body from tilting with the pitch as well. They work from client state only, with no wire traffic; the weapon on a tag follows. `SetEntityJointAngles` returns `false` for a model or joint that is not there, which is how a game falls back for an alias model. See [Skeletal models](skeletal-models.md#joint-rotations-bending-a-model-with-the-game).
- **`ClientEngineAPI.GetMuzzleFlashOrigin(entity, outOrigin)`** gives the place of the muzzle flash of an entity with `EF_MUZZLEFLASH`: its own `tag_flash`, else the `tag_flash` of an entity attached to it (the weapon a player holds), as drawn this frame; `false` when there is none and the game uses its own place. The engine's default handler uses it, and so should a game's own handler that allocates the light (id1's player handler does).
- **`ServerEdict.setAttachment(parent, tagName)` and `clearAttachment()`, and `ClientEdict.setAttachment(parent, tagName)` and `clearAttachment()`** attach an entity to a tag of another (or to its origin with `null`) so that it follows it: the child's `origin` and `angles` become its offset in the tag's space, it is sent and drawn exactly when its parent is, and it is let go of, where it was in the world, when the server frees the parent. The entity update word carries it with `u.attachment` since protocol 45, and savegames keep it. `GetEntityTag` answers for attached entities through their parents. See [Skeletal models](skeletal-models.md#attachments).
- **Entities may declare `sequence`, `animtime` and `framerate`** (all optional in `ServerEntity`): which sequence a model plays (-1, the default, none: the model follows `frame`), the server time it started and a speed multiplier (default 1). The engine reads them for every entity it sends. A game that declares none sends nothing extra; one that declares `animtime` has it sent and used (`animtime = game.time` restarts, `game.time - elapsed` resumes), one that leaves it `null` (or undefined) gets the client's own stamp from the moment the model or the sequence changes. A static entity (`makeStatic()`) takes the members it has along. The entity update flag word is 32 bits wide since protocol 44, with one bit (`u.sequence`) for these.
- **Effects in the world are the game's, from client events.** The engine knows no temporary entities since protocol 46: `svc.temp_entity` (number 23, refused now), `Protocol.te`, `ServerEngineAPI.DispatchTempEntityEvent` and `DispatchBeamEvent` are gone, without aliases, and demos of older protocols no longer play. The server sends what happened as its own client event (`BroadcastClientEvent(EventDelivery.effect, opcode, origin, ...)`), and the client game draws it with `ClientEngineAPI.Effects`: `ParticleBurst(origin, color, count)`, `Explosion`, `ColorExplosion(origin, colorStart, colorLength)`, `BlobExplosion`, `LavaSplash`, `TeleportSplash`, and `Beam(entityNum, model, start, end)`, which draws for 0.2 s, starts at the entity's muzzle when it has one and replaces the entity's last beam. A sound that belongs to no entity is `PlaySoundAt(sfx, origin, volume?, attenuation?)`, left out when the listener cannot hear the place; a light is `AllocateDynamicLight`. The beam's model comes from `GetModel`, so the server precaches it; nothing is kept across maps. id1's `client/EffectEvents.ts` is the example.
- **A datagram that cannot hold every entity update leaves the rest for later.** A client gets one unreliable datagram per frame, at most 64 KiB (`ServerMessages.MAX_DATAGRAM`). The entity updates leave room for the frame's sounds and events that follow them; an update that does not fit waits for a later datagram, and the entity stays on that client as it was until then (it is not removed, and nothing of the change is lost: the next update carries everything that changed since the last one sent). The server warns once when updates start to wait. The order is a priority, as in DarkPlaces: first the player's own entity and what hangs on it, entities new to the client, removals and muzzle flashes (`EF_MUZZLEFLASH` lasts one frame), then the rest by distance from the player, an update rising a level for every datagram it waited, so none waits forever.
- **A client event says how it is delivered** (`EventDelivery`, `source/shared/EventDelivery.ts`; until protocol 48 a boolean, `expedited`, whose `false` meant "reliable" for one player and "droppable" for everyone): `BroadcastClientEvent(delivery, opcode, ...)` sends to everyone, `DispatchClientEvent(player, delivery, opcode, ...)` to one player.
  - `reliable`: arrives once, and in the order of all reliable events, whether sent to everyone or to that player. For state the client keeps (a counter, the phase of a round, the start of the intermission) and for what the player has to read. It is not ordered with the entity updates and may arrive after those of its frame.
  - `expedited`: unreliable, in front of the entity updates of the next datagram. For what is over in a moment.
  - `effect`: unreliable, behind the entity updates, and dropped first from a full datagram. For effects in the world; `BroadcastClientEvent` only.
  - An unreliable event is lost with its datagram, and a datagram that comes late is refused with everything in it: an event that must arrive has to be `reliable`.
  - Reliable broadcasts reach a player from `PutClientInServer` on, so before they are in the game (`IterateClients` lists them later): send how things stand from there, and every change after it arrives behind it. `DispatchClientEvent` to a player who has not come that far does nothing.
  - A client's reliable message holds 16000 bytes per frame, and a client whose message overflows is dropped: send a sum, not an event for each of hundreds of things.
- **`ClientEngineAPI.LoadSprite(filename, options?)` and `DrawSprite(x, y, playback, options?)`** draw a sprite file on the screen (a HUD element, a screen effect). `LoadSprite` returns a `SpritePlayback`, one handle per element over images that are loaded once per file and kept for the page; the game never constructs one (`SpritePlayback` is re-exported from `GameInterfaces.ts` as a type). `DrawSprite` takes `scale`, `region` (a name from the sprite's settings file or Aseprite slices), `tint` and `alpha`. See [Sprites](sprites.md#on-the-screen-hud-elements-and-screen-effects).
- **`ClientEngineAPI.DrawModel(x, y, width, height, model, options?)`** draws a precached model into a rectangle of the screen, for a menu or the HUD, in screen pixels like `DrawPic`. It takes `skin`, `frame`, `angles` and `brightness` (`DrawModelOptions`, re-exported from `GameInterfaces.ts` as a type), fits the model to the rectangle and lights it independently of the map. See [Menu system](menu-system.md#models-in-a-page).
- **`ClientEngineAPI.Voice`** is voice chat for the HUD and the menus. `IterateSpeakers()` walks the slots of the players who can be heard right now, for a list that the game draws; muted players and voices the distance has taken away are left out, so do not add players from elsewhere: it would give away who is around. `status` is a `voiceStatus` (`unavailable` with `unavailableReason`, `closed`, `ready`, `talking`), `inputLevel` the level of the microphone from 0 to 100 on the scale of `cl_voip_vad_threshold`, `IsMuted(slot)` and `SetMuted(slot, muted)` are for a player list, `OpenMicrophone()` has the browser ask for the microphone from a menu, and `GetMicrophones()` lists what `cl_voip_capturedevice` can be set to. The sign that the player's own microphone is being sent is the engine's and not for the game to draw. See [Voice chat](voice-chat.md).

## Naming

Every member of `ClientEngineAPI`, `ServerEngineAPI` and `CommonEngineAPI` follows one rule, so a game author can tell from a name what it is:

- **Methods are PascalCase** (`DrawPic`, `GetModel`, `Session.SetIntermission`), the convention of the engine's static facades (`Con.Print`). **Properties are camelCase** (`registered`, `Time.local`, `Session.maxClients`), read like fields, and most are read-only.
- **Namespaces are PascalCase and named for a topic**, not for an engine module: `View` (where the view is, what it looks at, the part of the screen it takes), `Screen`, `Time`, `Session`, `Effects`, `PostProcess`, `Menu`, `Multiplayer`, `SaveSlots`, `Voice`, `Key`.
- **Words are spelled out**: `AllocateDynamicLight`, `levelName`, `maxClients`, not `AllocDlight`, `levelname`, `maxclients`. Acronyms stay (`PVS`, `RGB`), and so do Quake's terms that are words of their own (`Pic`, `Traceline`, `Lightstyle`).
- **A generator's name starts with `Iterate`** (`IterateEntities`), and so does a method that returns an iterator; the lint rule `quakeshack/iterate-prefix` checks both. It walks lazily and sees what changes while the loop runs, so a loop that spawns or frees what it walks collects into an array first, and a second loop needs a second call. `Find*` returns one result or `null`, a plural noun or `Get*` an array.
- **Three clocks, named for what they count**: `Time.local` is the client's own clock (client entity lifetimes, a light's `die`, animations), `Time.game` the server's time of the newest message (what the server counts: a level's time, a round's end), `Time.frame` the length of the frame being drawn.

The client API took these names in G1's `engine-api-names` pass, without aliases: `CL`, `SV`, `VID` and `SCR` became `View`, `Screen`, `Time` and `Session` (`CL.time` is `Time.local`, `CL.gametime` `Time.game`, `SV.active` `Session.hosting`, `CL.intermission` and `CL.intermissionState` the one `Session.intermission`, an `intermissionMode` from `source/shared/Defs.ts`, set with `Session.SetIntermission`), `ModForName` `GetModel`, `AllocDlight` `AllocateDynamicLight`, `GetEntities` `IterateEntities`, and the camelCase methods of `Effects`, `PostProcess`, `View`, `Key` and `Menu.ToScreenPosition` took capitals. `ModById` and `AllocEntity` are gone (`SpawnClientEntity` replaces the latter).

The server API followed: `FindAllByFieldAndValue` is `IterateByFieldAndValue`, `FindAllByFilter` `IterateByFilter`, `GetClients` `IterateClients` (none takes a start index any more), `maxplayers` `maxPlayers`. `FindByFieldAndValue(field, value, after)` is QuakeC's `find`: the first match after the edict `after` (`null`, the default, searches from the world on), no longer deprecated. `DeterminePointContents` and `DetermineWorldContents` are gone for the one name both APIs share, `DetermineStaticWorldContents`, and so is `TracelineLegacy`. `ServerEngineAPI` extends `CommonEngineAPI` as the client API does: the console variables and prints, `registered` and `ParseQC` are the same members on both sides, a server's prints going to its own console and its variables flagged `Cvar.FLAG.SERVER`.

## Changing the contract

1. Add, change or remove the member in `GameInterfaces.ts`, with a JSDoc that says who calls or writes it and when. Check that statement against the call sites: the compiler cannot verify lifecycle claims.
2. Run `npm run typecheck`. It lists every game that needs updating.
3. Update this page if the call order or the ownership changed.
4. The game's tests (`source/game/<mod>/test/`) are type-checked too, so step 2 lists a test double that mirrors an outdated signature.

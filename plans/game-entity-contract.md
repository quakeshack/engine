# One compiler-checked contract for entities between the engine and game modules

## Status

Planned 2026-12-19. The first design item of G1 in
[plan-file-sync.md](plan-file-sync.md); it follows [game-module-contract.md](game-module-contract.md),
which made the game API classes compiler-checked and left the entity side out on purpose.

- **Branch:** `engine-structure` (all of G1 is on one branch, decided 2026-12-12). The id1 phases
  also need a branch `engine-structure` in `source/game/id1` (`submodule-aware-commit`). Hellwave
  only if a phase changes what it relies on (see "Hellwave" under Context).
- **Decided 2026-12-19:** Q1 to Q7, all of them (see "Decisions" under Context; Q6 after the session
  that shipped Phase 1, with the callbacks named after what happens).
- **Phase 1 done 2026-12-19** (engine side only; see "What actually shipped in Phase 1" at the end),
  committed on `engine-structure` as "Engine: ServerEntity, the shared entity contract
  (game-entity-contract Phase 1)", the code, docs and plans together. Not pushed, no PR.
- **Phase 2 done 2026-12-19** (engine and id1; see "What actually shipped in Phase 2" at the end),
  committed on `engine-structure` in both: id1 `b2fab5f`, then the engine with the pointer bump as
  "Engine: prepareEntity returns the entity, id1 implements ServerEntity (game-entity-contract Phase 2)".
  Not pushed, no PR.
- **Phase 3 done 2026-12-19, as E and G only** (engine, id1 and Hellwave; see "What actually shipped in Phase 3"
  at the end). Q8 to Q11 decided at its start. F was written as designed, then taken out again in the same session:
  the developer chose temp entities as client events instead (Q12 to Q15), now Phase 4. Committed: id1 `a990c2e`
  (and `04bd8d9`, id1 names no mod, decision 16) on `engine-structure`, Hellwave `7d85538` on `main`, then the engine
  with the pointer bump as "Engine: link padding and physics sounds move to the game (game-entity-contract Phase 3)".
  Not pushed, no PR. **Browser run parked by the developer** (they will do it): splashes, a monster landing, item
  pick-up distance on e1m1 with id1.
- **Phase 4 done 2026-12-20** (engine, id1 and Hellwave; see "What actually shipped in Phase 4" at the end). Q17 to
  Q19 decided at its start. One headless browser run done (see the phase log). Committed after the developer's review:
  id1 `19b06f9` on `engine-structure`, Hellwave `977c18b` on `main`, then the engine with the pointer bump as "Engine:
  temp entities become client events of the game (game-entity-contract Phase 4)". Not pushed, no PR.
- **Phase 5 done 2026-12-20** (engine, id1; Hellwave unchanged; see "What actually shipped in Phase 5" at the end). Q20 to
  Q22 decided at its start. One headless browser run done. Committed with the developer's go-ahead: id1 `607a292` on
  `engine-structure`, then the engine with the pointer bump as "Engine: names move to the game, player colors become a
  precache flag (game-entity-contract Phase 5)". Not pushed, no PR.
- **Next:** none in this plan: all five phases are done. The branch carries all of G1 so far; the PR waits for the rest of G1
  ([plan-file-sync.md](plan-file-sync.md)). F13 (the navigation test race) fires more often since this phase, see its log.
- Line references are as of `39dcb34c` (engine) and the id1 commit checked out with it.

## Context

Researched 2026-09-19 (stub) and 2026-12-19 (this plan). Two experiments were run in a scratch
worktree and thrown away; their results are below, marked as such.

### The entity boundary today

- The engine reaches a game's entities through `ServerEdict.entity`, typed as a hand-written
  `BaseEntity` interface in [Edict.ts:22-94](../source/engine/server/Edict.ts#L22-L94) with
  `// FIXME: we should improve this interface and make the actual BaseEntity implement it`.
  It extends `SerializableEntity` (`GameInterfaces.ts:496`, an abstract class with a
  `Symbol.hasInstance` marker).
- The game's own class, [id1 BaseEntity.ts:64](../source/game/id1/entity/BaseEntity.ts#L64)
  (`export default abstract class BaseEntity`), declares no `implements`.
  **Experiment:** adding `implements` (the engine interface) to it gives zero type errors today.
  The class already matches; the declaration is just missing.
- Games get `ServerEdict` as `Readonly<…>` of the engine class through `GameInterfaces.ts:34`, so
  `entity` is read-only on the game's side. id1 writes it anyway, in `prepareEntity`, through
  `edict as unknown as MutableServerEdict` ([id1 GameAPI.ts:604](../source/game/id1/GameAPI.ts#L604),
  type at line 70).
- Everything the engine hands back as an entity is typed as the engine interface: `edict.entity`,
  `GameTrace.entity` (`BaseEntity | ClientEdict | null`, [GameApiSupport.ts:43](../source/engine/common/GameApiSupport.ts#L43)),
  the edicts of `FindByFieldAndValue`/`FindAllByFieldAndValue`. id1 casts those back to its class
  with `as unknown as BaseEntity` in 10 places outside tests ([BaseEntity.ts:590](../source/game/id1/entity/BaseEntity.ts#L590),
  [:811](../source/game/id1/entity/BaseEntity.ts#L811), [:825](../source/game/id1/entity/BaseEntity.ts#L825),
  [:839](../source/game/id1/entity/BaseEntity.ts#L839), [GameAPI.ts:599](../source/game/id1/GameAPI.ts#L599),
  [Player.ts:1010](../source/game/id1/entity/Player.ts#L1010), [AI.ts:667](../source/game/id1/helper/AI.ts#L667),
  [BaseMonster.ts:201](../source/game/id1/entity/monster/BaseMonster.ts#L201),
  [Weapons.ts:170](../source/game/id1/entity/Weapons.ts#L170), [:392](../source/game/id1/entity/Weapons.ts#L392)).
  The `unknown` step is needed only because the two types are unrelated; with `implements` in
  place, a downcast `as BaseEntity` (or an `instanceof` check) is enough.

### Imports across the boundary

- **Engine → game:** [Edict.ts:2](../source/engine/server/Edict.ts#L2) imports id1's
  `WorldspawnEntity` type and re-exports it as an alias at line 96, which nothing reads.
  **Experiment:** deleting both lines gives zero type errors, and afterwards nothing in
  `source/engine/` or `source/shared/` imports from `source/game/`.
- **Game → engine:** [id1 BaseEntity.ts:4](../source/game/id1/entity/BaseEntity.ts#L4) imports
  `ServerEdict` from `engine/server/Edict.ts` and casts `this.edict! as RuntimeServerEdict` in five
  calls (`StartSound`, `Traceline`, `equals`). **Experiment:** deleting the import and the five
  casts gives zero type errors. It is the only engine import in id1 outside tests; Hellwave has none.

### What the engine calls and reads on an entity

- **Calls:** `think` ([ServerPhysics.ts:150](../source/engine/server/physics/ServerPhysics.ts#L150), [:499](../source/engine/server/physics/ServerPhysics.ts#L499)),
  `touch` (ServerPhysics.ts:168, :172; [ServerArea.ts:164](../source/engine/server/physics/ServerArea.ts#L164)),
  `blocked` (ServerPhysics.ts:455), `restoreSpawnParameters` ([Server.ts:470](../source/engine/server/Server.ts#L470)),
  `serialize`/`deserialize` ([ServerSavegame.ts:66](../source/engine/server/ServerSavegame.ts#L66), [:182](../source/engine/server/ServerSavegame.ts#L182)),
  `clear` ([Edict.ts:256](../source/engine/server/Edict.ts#L256)), `free` (Edict.ts:596), `equals`
  (ServerPhysics.ts:382). `spawn`, `use`, `interact` and `assignInitialData` are declared; the
  phase that writes the JSDoc checks who calls them.
- **Fields:** the interface lists about 60 members without saying who writes which. Besides it,
  the engine declares local entity shapes that widen it:
  - `ServerMessageEntity` ([ServerMessages.ts:32-71](../source/engine/server/ServerMessages.ts#L32-L71))
    adds Quake player fields. Of them the server reads `weaponframe` (lines 446, 493),
    `dmg_take`/`dmg_save`/`dmg_inflictor` (804-814, and writes `dmg_take`/`dmg_save` back to 0),
    `frags` (989); `ammo_*`, `armorvalue`, `currentammo`, `items`, `items2`, `weapon` and
    `weaponmodel` are declared and never read.
  - `WorldspawnMessageEntity` (ServerMessages.ts:27): `message` (the level name in `serverdata`,
    line 296) and `sounds` (the CD track, line 318).
  - `PlayerClientdataEntity` and `DynamicSpawnClientEntity` ([Server.ts:37-42](../source/engine/server/Server.ts#L37-L42)),
    `ServerClientEntity` ([Client.ts:24-25](../source/engine/server/Client.ts#L24-L25)): the engine writes
    `button0`, `button1`, `button2`, `v_angle` and `impulse` from every user command
    ([Server.ts:665-672](../source/engine/server/Server.ts#L665-L672)) and reads `clientdataFields`.
  - `ServerEntity` in [Navigation.ts:118](../source/engine/server/Navigation.ts#L118): `target`,
    `targetname`, `spawnflags`.

  These are the protocol of a Quake-like game as much as one game's fields (`svc.damage`,
  `svc.updatefrags`, the level name). The contract should declare them once, optional where a
  game may not have them, with who writes them.

### Game knowledge in the engine (the three from the audit)

1. **The id1 type import** (above): a deletion, no decision.
2. **`FL_ITEM`** in [ServerArea.ts:230-238](../source/engine/server/physics/ServerArea.ts#L230-L238):
   with the game capability `CAP_ENTITY_BBOX_ADJUSTMENTS_DURING_LINK` (id1 declares it in
   `main.ts:12`, Hellwave does not), every linked entity's absolute box grows by 1 unit on each
   side, and an entity with `FL_ITEM` grows to 15 units horizontally and 0 vertically, Quake's
   wider pick-up box for items. The `// TODO: should be a feature flag for the game` is half done:
   the capability gates it, but the engine still knows what an item is and how much wider its box
   is. `FL_ITEM` lives in `source/shared/Defs.ts:67` with the other `FL_*` bits.
3. **Ricochet sounds.** The audit's description was wrong: the engine does not play them. The client
   preloads `weapons/tink1.wav`, `ric1.wav`, `ric2.wav`, `ric3.wav` at startup
   ([ClientEntities.ts:899-908](../source/engine/client/ClientEntities.ts#L899-L908), declared at
   lines 59-67, called from `ClientLifecycle.ts:43`), and nothing reads them: `te.spike`,
   `te.superspike` and `te.gunshot` only spawn particles
   ([ClientServerCommandHandlers.ts:444-452](../source/engine/client/ClientServerCommandHandlers.ts#L444-L452)).
   Quake's client played `tink1` on four of five spike impacts and a random ricochet on the fifth
   (FTEQW still does, `engine/client/cl_tent.c:1243-1254`), so id1 players hear no nail impacts
   here (tracked as F11 in plan-file-sync.md). On the game side, [id1 Weapons.ts:93-102](../source/game/id1/entity/Weapons.ts#L93-L102)
   precaches them "(used in c code)" under `// FIXME: move “use in c code” precache commands back
   to the engine`; that note is stale. Hellwave plays the ricochets itself with `StartSound`
   (`hellwave/entity/Weapons.ts:10-14`, `:44`) and relies on id1's precache. The same preload also
   holds the sounds the engine does play: `wizard/hit.wav` (`te.wizspike`), `hknight/hit.wav`
   (`te.knightspike`, which id1 never sends: its knight spike uses `TE_SPIKE`) and
   `weapons/r_exp3.wav` (the explosions); and the beam models `progs/bolt.mdl`, `bolt2.mdl`,
   `bolt3.mdl` and `progs/beam.mdl`, which no Quake data has (lines 910-917). A game without these
   files loses the sound or the beam silently; nothing crashes.

### Game knowledge in the engine (found in this plan's search)

A read-only sweep of `source/engine/` and `source/shared/` on 2026-12-19; every item below was
checked against the source by hand except where marked. Sorted by what it would take.

**Server gameplay sounds** (entity behavior, in this plan's scope):

- [ServerPhysics.ts:582](../source/engine/server/physics/ServerPhysics.ts#L582), [:591](../source/engine/server/physics/ServerPhysics.ts#L591):
  `misc/h2ohit1.wav` when a toss or step entity enters or leaves water.
- [ServerPhysics.ts:717](../source/engine/server/physics/ServerPhysics.ts#L717): `demon/dland2.wav`,
  the Fiend's landing sound, on every `MOVETYPE_STEP` landing, whatever the monster.
- id1 precaches both ([Worldspawn.ts:109-110](../source/game/id1/entity/Worldspawn.ts#L109-L110));
  a game that does not gets one "was not precached" print per map and a late `svc.loadsound`.

**Classnames, key names and model names** (in scope):

- Navigation links teleporters by Quake's rules: `trigger_teleport`, `target` → `targetname`,
  spawnflag 1 as "players only", a `targetname` as "inactive until fired"
  ([Navigation.ts:1717-1773](../source/engine/server/Navigation.ts#L1717-L1773), constant at :127-128),
  and reads `centerPoint` (:1738), a getter of id1's class (`BaseEntity.ts:188`) that the engine
  interface does not declare: a game whose teleporter lacks it fails the navigation build with a
  `TypeError` (from reading).
- `give` accepts only `item_*` and `weapon_*` classnames ([ServerHost.ts:957](../source/engine/server/ServerHost.ts#L957));
  the `// CR:` at :937 says so.
- The `viewmodel`, `viewframe`, `viewnext`, `viewprev` commands look for a `viewthing` entity
  ([ServerHost.ts:227](../source/engine/server/ServerHost.ts#L227)), which id1 defines (`Misc.ts:77`).
- The entity key `light` is renamed to `light_lev` while parsing ([Edict.ts:421-422](../source/engine/server/Edict.ts#L421-L422)),
  QuakeC's field name clash; id1 reads `light_lev`.
- `progs/player.mdl` is the only model that gets shirt and pants colors
  ([AliasMDLLoader.ts:299](../source/engine/common/model/loaders/AliasMDLLoader.ts#L299), used in
  `AliasModelRenderer.ts:121`, `:169`), and the only one that saves `PF_MODEL` in player updates
  ([ServerMessages.ts:423](../source/engine/server/ServerMessages.ts#L423)). A game with a player
  model of another name loses team colors.
- `FL_MONSTER` widens missile traces against monsters ([ServerCollision.ts:796](../source/engine/server/physics/ServerCollision.ts#L796)),
  Quake's `sv_world.c` behavior; a comment names id1's bosses. Convention, keep.
- `'player'` and `'worldspawn'` are named by the engine on purpose (`docs/game-module-contract.md`),
  as are its own renderer entities (`func_fog`, `env_cubemap`, `light` with `_color`). Keep.

**Fields** (in scope, part of A): the local entity shapes listed under "What the engine calls and
reads", and two members of the engine interface no engine code uses: `interact?` (id1's use key,
`Player.ts:1471`) and `chain` ([Edict.ts:63](../source/engine/server/Edict.ts#L63), [:32](../source/engine/server/Edict.ts#L32)).

**Dead id1 leftovers** (no decision, deletions; [engine-structure-cleanup.md](engine-structure-cleanup.md) Phase 7, decision 7):

- `Def.stat` ([Def.ts:36-52](../source/engine/common/Def.ts#L36-L52)) only sizes an array nothing
  fills (`ClientState.ts:39-40`, `:189`); `Def.it`, `Def.rit`, `Def.hit` (Def.ts:57-120) and
  `clientStat` ([Defs.ts:228](../source/shared/Defs.ts#L228)) have no readers.
- Client state that nothing reads ([ClientState.ts:189-213](../source/engine/client/ClientState.ts#L189-L213)):
  `stats`, `items`, `item_gettime`, `faceanimtime` (written in `FirstPersonView.ts:93`),
  `completed_time` (written in `ClientServerCommandHandlers.ts:974`, `:983`, `:993`), `gametype`.
  None is exposed through `ClientEngineAPI`, and id1 reads none.
- The `ammo_*`, `armorvalue`, `currentammo`, `items`, `items2`, `weapon`, `weaponmodel` members of
  `ServerMessageEntity` (above).
- Protocol constants nothing outside `Protocol.ts` uses: `su.items`, `su.armor`, `su.weapon`
  (lines 51-56), `svc.updatestat`, `svc.killedmonster`, `svc.foundsecret` (lines 68, 92-93).

**A bug found on the way** (no plan; tracked as F10 in plan-file-sync.md): `svc.sellscreen` runs the console command `help`
([ClientServerCommandHandlers.ts:1001-1003](../source/engine/client/ClientServerCommandHandlers.ts#L1001-L1003)),
which nothing registers (id1 has a menu *page* `help`). id1 sends it at the end of the shareware
episode (`Player.ts:1711`), and the player gets `Unknown command "help"`.

**Bigger than this plan** (G1 design items of their own, decision 7):

- **Quake's data editions:** `COM.CheckRegistered` tests `gfx/pop.lmp` against Quake's checksum
  ([Com.ts:282-300](../source/engine/common/Com.ts#L282-L300)), `-rogue`/`-hipnotic` add mission
  pack directories (`Com.ts:309-315`, `:715-719`), and games get `registered` and `gameFlavors`
  (`GameFlavors`, [GameApiSupport.ts:6-10](../source/engine/common/GameApiSupport.ts#L6-L10);
  `ServerEngineAPI.ts:71-96`, `CommonEngineAPI.ts:25-50`) plus `ShowSellScreen`. Any data set
  without Quake's `pop.lmp` is "shareware" to id1, which changes behavior on it (`Player.ts:1710`,
  `Knights.ts:329`, `Weapons.ts:905`, `Triggers.ts:454`); Hellwave inherits that.
- **`teamplay`** is registered by the engine ([Server.ts:298](../source/engine/server/Server.ts#L298):
  "actually a game cvar, but we need it here") for QuakeC's `aim` (`Edict.ts:1038`, `:1062`) and
  `say_team` (`ServerHost.ts:569`).
- **Temp entities as a whole:** the `te.*` effects are Quake's protocol, with Quake's monster names
  in it (`wizspike`, `knightspike`, `tarexplosion`); `ServerEngineAPI.DispatchBeamEvent` is already
  `@deprecated use client events instead` (`ServerEngineAPI.ts:620-625`).
- **Menu art and the start map:** `M.Init` awaits `gfx/menudot1-6.lmp` and fails without them
  (`Menu.ts:580-587`, from the sweep); the default single player start runs `map start`
  (`ClientLifecycle.ts:24-28`). Every Quake data set, LibreQuake too, has both.

**Conventions, keep** (listed so they are not taken for leaks): the `te.*` numbers and particle
effects, `svc.intermission`/`finale`/`cutscene`, `health <= 0` as dead in QuakeC ports
(`checkclient`, `kill`, savegame), the QuakeC movement builtins (`ServerMovement.ts`, `aim`),
`FL_GODMODE`/`FL_NOTARGET` toggled by `god`/`notarget`, the BSP29 ambient sounds
(`Sound.ts:331`), UI assets (`gfx.wad`, `conback`, `palette.lmp`), `defaultGame = 'id1'`.

### Client side

`BaseClientEdictHandler` is a class in `source/shared/ClientEdict.ts` that a game's handlers
extend, and `ClientGameConstructor.GetClientEdictHandler` returns `typeof BaseClientEdictHandler`
(`GameInterfaces.ts:452`), so the client-side handler boundary is checked by `extends` already.
`ClientEdict` itself is an engine class re-exported read-only (`GameInterfaces.ts:33`).

### Hellwave

Hellwave builds on id1: 19 of its non-test files import id1, and its items and monsters extend
id1's classes (`HellwaveBackpackEntity extends Id1BackpackEntity`, `HellwaveDogMonsterEntity extends
DogMonsterEntity`, ...), so a change to id1's `BaseEntity` reaches it. It is its own repository and
is untracked in this one; a phase that changes a type Hellwave uses runs `npm run typecheck` with
it checked out and says so in its log. Hellwave declares no capabilities (`main.ts:10`), so its
items, which carry `FL_ITEM` from id1, get neither the 1-unit link epsilon nor the item widening
(intended, the developer confirmed on 2026-12-19).

### Decisions (with the developer, 2026-12-19)

1. **(Q1)** The shared interface is `ServerEntity` in a file of its own, `source/shared/ServerEntity.ts`,
   re-exported by `GameInterfaces.ts` so games keep importing from one place.
2. **(Q2)** `prepareEntity` returns the entity (`null` to skip it, today's `false`) and the engine
   assigns `edict.entity`. id1 moves with it (Hellwave inherits id1's `GameAPI`).
3. **(Q3)** One narrowing helper per game (`instanceof` its `BaseEntity`) replaces the casts; the
   engine types stay plain.
4. **(Q4)** The capability `CAP_ENTITY_BBOX_ADJUSTMENTS_DURING_LINK` goes. id1 widens the box per
   entity; Hellwave's narrower item box is a deliberate choice and stays as it is.
5. **(Q5)** (b) in this plan: the game names the sound and model of each temp entity type through
   `ClientEngineAPI`, the engine keeps the particles. (c), temp entities as client events, is the
   direction for later (a G1 design item of its own, decision 7). The nail and gunshot impact
   sounds come back, played by id1's own code, not through the table.
   *Superseded by Q12 on 2026-12-19: (b) was built in Phase 3 and taken out again; (c) is this plan's Phase 4.*
6. **(Q6)** Optional entity callbacks the physics code calls where it played `h2ohit1` and `dland2`,
   and plays nothing itself: the suggestion of 2026-12-19, accepted the same day with one change, names
   for what happens rather than for the sound. `enteringWater`, `leavingWater` and `touchingLand`
   (Design G); id1 plays today's sounds in them.
7. **(Q7)** (a): this plan takes the entity-related items (H, the fields). The dead id1 leftovers
   become Phase 7 of [engine-structure-cleanup.md](engine-structure-cleanup.md). The sell screen
   bug gets its own commit (F10 in plan-file-sync.md). Quake's data editions, `teamplay` and temp
   entities as client events become G1 design items of their own, after this plan.
8. **(Q8, Phase 3)** Hellwave opts out of id1's link padding with an id1 feature flag,
   `'unpadded-link-boxes'` in `id1/featureFlags.ts`, which Hellwave pushes next to its other flags
   (`hellwave/GameAPI.ts`). Overrides on Hellwave's side were ruled out: Hellwave registers all of id1's
   entity classes, most of them without a subclass of its own.
9. **(Q9, Phase 3)** id1 plays the nail impact sounds on the server, with `startSound` where `BaseSpike`
   dispatches its temp entity, as Hellwave's ricochets do; no engine API for it.
   *Superseded by Q15 on 2026-12-19.*
10. **(Q10, Phase 3)** Only `te.spike` and `te.superspike` impacts sound, as in Quake (and FTEQW): `te.gunshot`
    (shotgun pellets, the Laser) stays silent. The plan's "nail and gunshot" was wrong about Quake.
11. **(Q11, Phase 3)** The game capability mechanism stays (`identification.capabilities`, its check in
    `GameModule.ts`, `Server.gameCapabilities`) with an empty `gameCapabilities` enum; `CL.gameCapabilities`,
    which nothing reads, goes.
12. **(Q12, Phase 3, after the developer read the code of F)** Temp entities become client events, in this
    plan, as its own phase (Phase 4, fresh session); (b) "sat between two worlds": the engine still knew Quake's
    `te.*` types and their assets. Phase 3 ships E and G only. Names (H) move to Phase 5.
13. **(Q13)** `svc.temp_entity`, `Protocol.te`, `ServerEngineAPI.DispatchTempEntityEvent` and `DispatchBeamEvent`
    are removed, with a protocol bump and no aliases (as protocol 44 did). Demos of the old protocol stop playing.
14. **(Q14)** The engine gives the client game generic primitives: a positional sound, its particle effects as a
    library (a point burst with color and count, the explosion, the explosion with a color range, the blob explosion,
    the lava splash, the teleport splash), and a beam (a key, a model, start and end) drawn with its segment renderer.
    The game composes its effects from them; `AllocDlight`, `LoadSound` and `ModForName` exist already.
15. **(Q15)** id1's client handler of the spike impact event plays `tink1` or a ricochet, picked on the client as
    Quake's client did: no sound message per impact. Q10 holds: gunshots stay silent.
16. **(Developer, 2026-12-19)** id1 never mentions Hellwave: not in code, comments, tests or docs. A mod is named
    as "a mod", generically.
17. **(Q17, Phase 4)** The particle effects and the beam are a namespace `Effects` on `ClientEngineAPI`, camelCase like
    `View` and `PostProcess`: `particleBurst`, `explosion`, `colorExplosion`, `blobExplosion`, `lavaSplash`,
    `teleportSplash`, `beam`. The positional sound is flat, `PlaySoundAt`, next to `PlaySound` and `LoadSound`.
    `RocketTrail` and `PlaceDecal` stay flat (moving them changes game callers; G1 design item 2).
18. **(Q18, Phase 4)** A beam model is the game's `ModForName` when the event arrives, as id1's gib and bubble handlers
    do: a game precaches its beam models on the server (Quake's convention; id1 does, `Weapons.ts`, `Shambler.ts`,
    `Worldspawn.ts`). Nothing is kept across maps: `ModDependencies.keptClientModels` and its use in `ClientHost` go.
19. **(Q19, Phase 4)** `BroadcastClientEvent`'s flag is fixed to what its first JSDoc (3fb3325b) said and
    `DispatchClientEvent` does: `true` writes to `expedited_datagram`, sent before the entity updates. It was inverted
    since it was written. Callers keep their values, which read right under that meaning (id1's and a mod's stats and
    obituaries expedited; gibs, decals, bubbles not), so on the wire those swap places. The new effect events pass
    `false`, which puts them after the entity updates, where `svc.temp_entity` went. Both buffers stay unreliable.
20. **(Q20, Phase 5)** Teleporters: an optional `ServerEntity` method `navigationTeleport?()` returning the destination
    point and whether monsters use it, or `null`. id1's `trigger_teleport` resolves its own target and rules; the engine
    walks the edicts, takes the source center from `absmin`/`absmax`, and drops the classname, the `target` lookup and the
    spawnflag.
21. **(Q21, Phase 5)** `give`: an optional `ServerGameInterface` method `canGive?(classname)`. id1 keeps its `item_*`/`weapon_*`
    rule there; a game without the hook gets `give` refused with a message.
22. **(Q22, Phase 5)** The engine drops the `light` → `light_lev` rename; id1's light class takes the map key `light` into its
    saved field `light_lev` (savegames unchanged). `viewthing` stays engine-named, documented with `player` and `worldspawn`.
    The player model check becomes the precache flag as H says, without a question.

## Goals

1. What the engine expects of an entity is one interface under `source/shared/`, with JSDoc
   saying who reads or writes each member and when, including the fields the engine reads today
   through local shapes (`ServerMessageEntity`, `PlayerClientdataEntity`, ...).
2. id1's `BaseEntity` declares `implements` on it, so `npm run typecheck` reports drift.
3. No `as unknown as` at the boundary, no engine import of a game, no game import of an engine
   file.
4. The engine stops knowing id1's notions that this plan takes on (items, temp entity assets,
   gameplay sounds, the classnames and model names above), or keeps them behind an explicit,
   documented switch a game opts into.

## Non-goals (this pass)

- Redesigning the entity classes, changing runtime behavior other than what goal 4 moves, or the
  savegame format.
- Renaming the Quake API namespaces of `ClientEngineAPI` (G1 design item 2).
- Strong entity references with handles or generations (`owner`, `enemy` as `WeakRef`; plan-file-sync
  section C).
- The client entity architecture beyond typing (`client-entity-architecture.md`).

## Design

Each part names the decision it follows (see "Decisions" under Context).

### A. The shared entity interface (decision 1)

Move `BaseEntity` from `Edict.ts` into `source/shared/ServerEntity.ts` as the interface
`ServerEntity`, with the members of the local shapes folded in (Navigation's local `ServerEntity`
type goes with it). Every member gets a JSDoc line: written by the engine, by the game, or both;
read by whom; when. Members only some games have stay optional. `GameInterfaces.ts` re-exports it.
`Edict.ts` re-exports nothing of a game and types `ServerEdict.entity` with the shared interface.

### B. Attaching an entity to an edict (decision 2)

`prepareEntity(edict, classname, initialData)` returns the entity it created, or `null` when there
is none for the classname, and the engine assigns `edict.entity`. The game no longer writes the
read-only field through a cast. Callers today: `Edict.ts:491`, `ServerEngineAPI.ts:589`,
`ServerHost.ts:759`, `ServerSavegame.ts:163`, `Server.ts:883`, `:971`. Engine and id1 change in one
step, because it is a contract change.

### C. Getting a game's own class back (decision 3)

`edict.entity`, `trace.entity` and the lookups return the shared interface. With `implements` in
place, the game narrows them in one helper of its own (`instanceof` its `BaseEntity`), not with
casts spread over the code.

### D. id1 implements it

`implements` on id1's `BaseEntity`, the five `RuntimeServerEdict` casts and the import go, the
`as unknown as` casts become the helper of C. Experiments say the type errors start at zero, so
the work is in the helper and the JSDoc, not in reshaping the class.

### E. Link box padding per entity (decision 4)

The capability `CAP_ENTITY_BBOX_ADJUSTMENTS_DURING_LINK` goes (`Defs.ts:239`, id1 `main.ts:12`,
the two tests that name it), and with it the engine's `FL_ITEM` rule in `ServerArea.linkEdict`.
An optional entity member, a padding the engine adds to the absolute box when linking (`null` or
absent for none), replaces both. It is data, not a call, because `linkEdict` runs for every move.
id1 sets the 1-unit epsilon on every entity and 15/15/0 on its items, exactly the boxes of today.
Folding the epsilon into the same member is this plan's reading of "id1 widens per entity": the
alternatives (the engine always adds 1 unit, or nobody does) would change Hellwave's or id1's boxes.

Hellwave's entities extend id1's classes, so they would inherit id1's padding. Hellwave keeps its
current boxes (no epsilon, no widening; decided). Phase 3 designs the opt-out: an id1 switch
Hellwave's `GameAPI` sets, or overrides on Hellwave's side. A Hellwave change is its own commit in its
own repository; the developer is told before it.

### F. Temp entities as client events (decisions 12 to 15; replaces the table of decision 5)

The engine stops knowing temp entities. The game sends its effects as its own client events and draws them on the
client from generic primitives the engine offers.

- **Engine, removed (Q13):** the `svc.temp_entity` parser (`parseTemporaryEntity`, `parseBeam` in
  `ClientServerCommandHandlers.ts`), `Protocol.te`, `svc.temp_entity` itself (the number stays unused), the preloads
  and `tempEntitySounds`/`tempEntityModels` in `ClientEntities.ts` (with `initTempEntities`, its call in
  `ClientLifecycle.init` and `keptClientModels` in `ClientHost.ts`, which then keeps the game's beam models some other
  way, see below), `ServerEngineAPI.DispatchTempEntityEvent` and `DispatchBeamEvent`. Protocol version bump.
- **Engine, added to `ClientEngineAPI` (Q14):** a positional sound (sfx from `LoadSound`, origin, volume,
  attenuation; `S.StartSound` with entity -1 as the parser did, audible check included); the particle effects of
  `Particles` the parser used (`RunParticleEffect`, `ParticleExplosion`, `ParticleExplosion2`, `BlobExplosion`,
  `LavaSplash`, `TeleportSplash`), under names that say what they draw, not which `te` used them; a beam: a key (the
  edict number the beam belongs to, so a new beam of the same key replaces the old one, as `parseBeam` did), a model,
  start and end, drawn for 0.2 s with the segment renderer of `ClientEntities.beams`. The phase decides the shape
  (methods or a namespace like `PostProcess`) and how a beam model stays loaded across maps (the game's `ModForName`
  per map, or a keep flag).
- **id1, server:** its 12 `DispatchTempEntityEvent`/`DispatchBeamEvent` calls become `BroadcastClientEvent` with
  new `clientEvent` codes (one per kind of effect, carrying what the effect needs: origin; for beams the edict,
  start and end), unreliable as the temp entities were. `tentType` in id1's `Defs.ts` goes. Hellwave re-exports
  `tentType` (`hellwave/Defs.ts:24`) and must drop it: a Hellwave change, told to the developer first.
- **id1, client:** handlers in `client/ClientAPI.ts` (or a helper of their own) draw each effect as the parser did:
  the same particles, the explosion light (`AllocDlight`, radius 350, 0.5 s, decay 300), `wizard/hit.wav`,
  `hknight/hit.wav`, `weapons/r_exp3.wav`, the bolt models. The spike impacts play `tink1` on four of five, otherwise
  `ric1`/`ric2`/`ric3` as Quake's `rand() & 3` (Q15). Gunshots silent (Q10).
- **id1's precache**: the "(used in c code)" notes and the FIXME in `Weapons.ts` `Precache` go; whether the server
  still needs `tink1`/`ric1-3` precached is checked (the client loads its own sounds with `LoadSound`; a mod may still
  play them on the server).
- **Events docs:** id1's `docs/events.md` gets the new client events (`event-bus-docs-sync`); `docs/events.md` of the
  engine is not affected.
- **Found on the way:** `BroadcastClientEvent(expedited, ...)` wrote to `server.datagram` when `expedited` was true and
  to `server.expedited_datagram` otherwise (`ServerEngineAPI.ts:674`), the opposite of `DispatchClientEvent`. Fixed
  (Q19); the effects pass `false`.
- **Shapes settled at the start of Phase 4:** the `Effects` namespace and `PlaySoundAt` (Q17), beam models through
  `ModForName` with nothing kept across maps (Q18).

### G. Gameplay sounds of the physics code (decision 6)

The physics code calls optional callbacks on `ServerEntity` where it plays `misc/h2ohit1.wav` and
`demon/dland2.wav` today, and plays nothing itself:

- `enteringWater?(contents: Defs.content): void` and `leavingWater?(contents: Defs.content): void`, from
  `ServerPhysics.checkWaterTransition` (`:569-594`), where the two `startSound` calls are. "Water" stands
  for any liquid, as in `watertype`: `contents` is the liquid entered or left, so a game could sound lava
  differently from water (Quake did not).
- `touchingLand?(fallSpeed: number): void`, from `physicsStep` (`:713-718`), under the same condition as
  today: a `MOVETYPE_STEP` entity that was falling faster than the threshold is on the ground after the
  move. `fallSpeed` is the downward speed before the move (the velocity is cleared by then), so a game
  could scale the sound or deal falling damage without another hook.
- id1 implements them on its `BaseEntity` with today's sound, channel, volume and attenuation. Only toss
  and step entities get the calls, so nothing changes in what id1 sounds like, and Hellwave (which extends
  id1's classes) keeps the sounds too. id1 moves `touchingLand` to `BaseMonster` only if no other
  `MOVETYPE_STEP` entity of id1 lands (`Triggers.ts` uses the move type: the phase checks first).
- The precache stays in id1's `Worldspawn.ts:109-110`. A game without the callbacks hears nothing, and no
  longer gets the "was not precached" print and the late `svc.loadsound`.

Why callbacks: with sound names as members, the engine would still decide that a splash or a landing
makes a sound, one fixed sound per entity at that. The callbacks match `touch` and `blocked`, which the
same physics code already calls, and a transition is rare, so a call costs nothing that matters. Server
bus events were ruled out (a per-entity path, `event-bus.instructions.md`). Not done here: the toss
physics gets no landing call (Quake has no landing sound there); the player (`MOVETYPE_WALK`, whose
water sounds id1 plays itself) gets none either. The `FIXME` on `waterlevel` at the end of
`checkWaterTransition` and the comment "just walked into water" on the branch that leaves the water go
to the TODO sweep (cleanup Phase 5).

### H. Names (no question)

- Navigation computes a center the way id1's `centerPoint` does (`absmin`/`absmax` for a brush
  entity, `origin` otherwise), from members the interface declares.
  Which entities are teleporters, and their rules, come from the game (designed in the phase; the
  simplest form is an optional entity member the navigation build reads, such as
  `navigationTeleport: { destination, monsters }`).
- `give` asks the game whether a classname may be given (or drops its own check and lets
  `prepareEntity` refuse), `viewthing` and `light_lev` become documented conventions or move to
  the game, and the player model check becomes a precache flag (`ModelPrecacheFlags` exists
  already, protocol 43). Each is small; the phase writes down what it chose.

## Phasing

Fixed 2026-12-19, after the decisions. Each phase in a fresh session.

1. **Engine side only:** delete the id1 import (F8), move the interface to
   `source/shared/ServerEntity.ts` as `ServerEntity` with JSDoc (A), fold the local shapes in, type
   `ServerEdict.entity` and `GameTrace.entity` with it, re-export it from `GameInterfaces.ts`. The
   boundary test for engine and shared. No game change needed for the typecheck to pass
   (experiments above), so it ships on its own.
2. **Engine and id1, the contract change:** `prepareEntity` returns the entity (B), `implements`
   on id1's `BaseEntity`, the helper of C, the casts and id1's engine import go (D), the boundary
   test for games. id1 commit on its own `engine-structure` branch plus a pointer bump; Hellwave
   typechecked with it checked out.
3. **Behavior moves to the game:** link padding (E), the physics sounds (G). id1 and Hellwave move with it.
   (F was built here as the table of decision 5 and taken out again, Q12.)
4. **Temp entities as client events (F):** the engine's primitives and the removal (protocol bump), id1's client
   events on the server and their handlers on the client, the nail impact sounds. Hellwave drops its `tentType`
   re-export.
5. **Names (H):** teleporters in navigation, `give`, `viewthing`, `light_lev`, the player model flag.

What else the sweep found went elsewhere (decision 7): the dead id1 leftovers to
[engine-structure-cleanup.md](engine-structure-cleanup.md) Phase 7, the sell screen to its own
commit, editions and `teamplay` to G1 in [plan-file-sync.md](plan-file-sync.md). Temp entities as client events
went there too, then came back as Phase 4 (Q12).

## Documentation

- Phase 1: JSDoc on the shared interface (the "who writes what"), `docs/game-module-contract.md`
  ("What is not part of the contract" loses its "The entity side" item and gains a section on
  entities, with a short who-writes-what table like the one for the game API).
- Phase 2 (done): `docs/game-module-contract.md` (who attaches the entity, how a game narrows), id1's `README.md` and
  `.github/instructions/game-logic-conventions.instructions.md` (`ServerEntity`, `BaseEntity.fromEngine`).
- Phase 3 (done): the new `ServerEntity` members in their JSDoc, the contract doc, id1's `README.md` (the feature flag).
- Phase 4 (done): JSDoc on the new `ClientEngineAPI` primitives and on both client event functions, the contract doc (they
  and the removal), `docs/client-entities.md`, `docs/skeletal-models.md` (the pages that named temp entities; no protocol
  history page exists, the contract doc names the protocol at each change), id1's `docs/events.md` and `README.md`.
- Phase 5 (done): `docs/game-module-contract.md` (`canGive`, `navigationTeleport`, the names the engine knows, the player colors
  flag), `docs/navigation.md` (teleporters), JSDoc on the new members, id1's `README.md` (`canGive`).
- `docs/events.md`: not affected unless a phase turns a call into an event.

## Testing

- An invariant test in `test/common/engine-boundaries.test.ts`: nothing in `source/engine/` or
  `source/shared/` imports from `source/game/`, and no game file outside tests imports from
  `source/engine/` (Phases 1 and 2).
- `npm run typecheck` is the main check: `implements` turns drift into an error.
- Phase 3 (done): the box is as wide as before for an id1 item and an ordinary id1 entity, and not
  padded for an entity that does not ask (`test/physics/`), nor for Hellwave's; the physics code calls the water
  and landing callbacks where it played the sounds (`enteringWater`, `leavingWater`, `touchingLand`), and plays
  nothing itself.
- Phase 4: each engine primitive does what the parser did (particles, positional sound with the audible check, a
  beam replaced by one of the same key); the client no longer accepts `svc.temp_entity`; id1 sends the event where it
  sent the temp entity, and its handler draws the same particles, light and sound; a spike impact plays `tink1` or a
  ricochet in Quake's proportions, a gunshot none.
- Phase 5 (done): navigation links a brush teleporter to a point destination with the centers id1's
  getter gives today, for an entity without `centerPoint`.
- Browser: Phase 3 changes what a player hears and can pick up (splashes, landings, item range), Phase 4 every
  effect (explosions, wizard and knight hits, lightning, nail impacts, teleports): one pass on e1m1 with id1 after
  each (ask before running).

## Open questions

None. Q1 to Q7 were settled on 2026-12-19, Q8 to Q22 at the start of the phases that needed them (see "Decisions" under Context).

## Phase log

### What actually shipped in Phase 1 (2026-12-19)

**Shipped** (engine and docs only, no game file changed; committed on `engine-structure`, see Status):

- `source/shared/ServerEntity.ts`, new: the interface `ServerEntity`, with a JSDoc line per member on who
  writes it and what the engine does with it, grouped (identity, position and movement, what clients see,
  gameplay state, map keys, player, worldspawn, callbacks). Re-exported by `GameInterfaces.ts`.
- `Edict.ts`: the hand-written `BaseEntity` interface, its FIXME, the import of id1's `WorldspawnEntity` and
  the unread alias are gone (F8). `ServerEdict.entity` is `ServerEntity | null`. Its runtime import of
  `GameInterfaces.ts` became a type import (`SerializableEntity` was only used by the interface).
- Folded in and deleted: `ServerMessageEntity`, `WorldspawnMessageEntity`, `DamageInflictorEntityLike`
  (`ServerMessages.ts`), `DynamicSpawnClientEntity`, `PlayerClientdataEntity` (`Server.ts`),
  `ServerClientEntity`, `DynamicSpawnClientEntity` (`Client.ts`). New optional members: `weaponframe`,
  `dmg_take`, `dmg_save`, `dmg_inflictor`, `frags`, `clientdataFields`, `button0`-`button2`, `impulse`,
  `saveSpawnParameters`, `message`, `sounds`, `target`, `targetname`, `spawnflags`. The never-read
  `ammo_*`, `armorvalue`, `currentammo`, `items`, `items2`, `weapon`, `weaponmodel` were left out, so
  that row of engine-structure-cleanup.md Phase 7 is done.
- `GameTrace.entity` (`GameApiSupport.ts`), `Pmove.addEntity`, `ServerMovement`, `ServerArea`,
  `ServerEngineAPI.SpawnEntity`, `Client.entity` use `ServerEntity`.
- Navigation's local shape is `NavigationEntity` (`ServerEntity` plus id1's `centerPoint`), with a TODO for
  Phase 4.
- Reads of members that became optional: `?? 0` for `dmg_take`/`dmg_save`/`frags`/`waterlevel`, and
  `idealpitch` (an entity without it no longer sets `su.idealpitch`, which used to send `undefined`); `!`
  where a bit already says the member is there (`weaponframe`, `idealpitch`).

**Deviations** from the design:

- **Left out of the contract:** `use`, `interact`, `assignInitialData`, `chain`. No engine code calls or
  reads them (checked 2026-12-19), and nothing in id1 or Hellwave needed them on the engine type.
- **`spawn` stays in it**, with a TODO: the engine never calls it, but id1's `spawnPreparedEntity` calls
  `edict.entity.spawn()` through the engine type. Phase 2's helper (decision 3) lets id1 call its own class,
  then `spawn` leaves the contract.
- **`button0`-`button2` are `boolean | number`**, with a TODO: the engine writes booleans only, but id1
  declares `ButtonState = boolean | number` (`Player.ts:17`), and `boolean` alone makes id1's
  `PlayerEntity` not assignable, which turns every `instanceof PlayerEntity` on an engine-typed entity
  into `never`. Phase 2 narrows id1's type to `boolean`, then the contract's.
- **`touch` is `touch?(touchedByEntity: ServerEntity | null, pushVector?: Vector)`**: linking an entity
  into a trigger calls it with one argument, `null` when the entity was freed (`ServerArea.touchLinks`),
  which a cast there hid. id1's handlers stay assignable (method parameters are bivariant).
- **Kept for Phase 4:** `centerPoint` in Navigation (the plan's H).

**Tests:**

- `test/common/engine-boundaries.test.ts`: "neither the engine nor its shared code imports anything of a
  game" (type imports included). Its pattern matches the id1 import `Edict.ts` had at `73e73885`.
- Changed to the new type, no behavior change: `test/support/fixtures.ts`,
  `test/physics/server-movement.test.ts`, `test/physics/server-client-physics.test.ts`,
  `test/physics/server-edict.test.ts` (no `assignInitialData` on its stand-in).
- Last run: `npm run typecheck` 0 errors, Hellwave checked out and included (55 files); ESLint clean on
  every touched file; `npm test` 3879 of 3880 passing. The one failure is
  `test/physics/navigation.test.ts` as a file, a race in an existing test (F13 in plan-file-sync.md),
  seen before this phase too; the file passes alone (40 of 40, three runs).

**Verification:** no browser run. The phase changes server types; the two runtime changes are the
`idealpitch` bit for an entity without the member and the trigger `touch` call (the same call without
`Function.call`). id1 has every member, so nothing changes for it.

**Docs:** `docs/game-module-contract.md` (a section "Entities" with the who-writes-what table; "What is not
part of the contract" lists the game-only members instead of "The entity side"; `BaseEntity` → `ServerEntity`
in the `sequence` note), `docs/traceline.md` (`GameTrace.entity`), `docs/client-entities.md` (the naming
note).

**Left open** (Phase 2 does these first):

- Narrow id1's `ButtonState` to `boolean`, then `button0`-`button2` to `boolean` in the contract.
- Take `spawn` out of the contract once id1 narrows to its own class.
- The Q2 change (`prepareEntity` returns the entity) and `implements ServerEntity` on id1's `BaseEntity`:
  expect drift the interface now shows, such as members id1 declares with a different type.
- The boundary test for games (no game file outside tests imports `source/engine/`).

### What actually shipped in Phase 2 (2026-12-19)

**Shipped** (engine, tests, docs and id1; committed, see Status):

- **The contract (B):** `ServerGameInterface.prepareEntity` returns `ServerEntity | null` (was `boolean`), with JSDoc
  saying that the engine attaches the entity once the call returns, so nothing in it may call the edict's methods that
  work on its entity (`setOrigin`, `setModel`, `setSize`, linking: `ServerEdict` reads `this.entity!` there). Checked
  before the change: no `_initComponents`, `_precache`, `assignInitialData` or constructor in id1 or Hellwave touches
  the edict. `ServerEdict.entity` got a JSDoc line.
- **The engine attaches** at all six call sites: `ED.LoadFromFile` (`Edict.ts`), `ServerEngineAPI.SpawnEntity`,
  `ServerSavegame.#applyEdicts`, `Server.#setupPlayerEntities` and the worldspawn setup (`Server.ts`), the `spawn`
  command (`ServerHost.ts`, where the `typeof ... === 'function'` probing became `?.restoreSpawnParameters ===
  undefined`, same behavior).
- **A bug fixed on the way:** `ServerSavegame` called `prepareEntity` inside `console.assert`, which production builds
  strip with its arguments (`@rollup/plugin-strip` in both Vite configs), so loading a savegame in a production build
  never prepared the entities. The call is outside the assertion now, with a comment.
- **`ServerEntity`:** `spawn` left the contract (Phase 1's TODO), `button0`-`button2` are `boolean` (id1's
  `ButtonState = boolean | number` is gone; id1 writes booleans only).
- **id1 (C, D):** `BaseEntity implements ServerEntity`; the import of `engine/server/Edict.ts` and the five
  `RuntimeServerEdict` casts are gone. The helper is `static BaseEntity.fromEngine(entity: ServerEntity | ClientEdict |
  null): BaseEntity | null`, an `instanceof` with a `console.assert` that anything else is `null`, no cast. It takes
  `ClientEdict` because `GameTrace.entity` does. It replaces the boundary casts in `BaseEntity` (`equals`, the three
  lookups, `getNextBestClient`), `GameAPI` (`prepareEntity` reuse, `spawnPreparedEntity`), `Player.ts` (the trace of
  the debug impulse), `AI.ts`, `BaseMonster.ts` and nine plain `as BaseEntity | null` downcasts in `Weapons.ts` that the
  plan had not listed. `GameAPI.prepareEntity` returns the entity and no longer writes `edict.entity`
  (`MutableServerEdict` is gone); `spawnPreparedEntity`'s error message names itself now (it said `prepareEntity`).

**Deviations** from the design:

- **`Weapons.ts:170` and `:392` keep their `as unknown as`:** the plan listed them as boundary casts, but they cast
  the component's own `_entity` to reach `_runState` (protected) and `DamageReceiverEntity`, nothing the engine hands
  back. Not this plan's.
- **Subclass downcasts stay:** `backpackEdict?.entity as BackpackEntity` (`Player.ts`, followed by an `instanceof`
  assertion) and Hellwave's twelve `clientEdict.entity as HellwavePlayer` and similar (`GameAPI.ts`,
  `GameManager.ts`) compile as plain downcasts now that `BaseEntity` implements the contract. Decision 3 asked for one
  helper narrowing to the game's base class; narrowing to a subclass stays with the caller.
- **id1's docs were updated in this phase** although `## Documentation` listed none for it: they described the old
  boundary (below).

**Tests:**

- `test/common/engine-boundaries.test.ts`: "no game file outside its tests imports anything of the engine". It resolves
  every relative import (type imports and `import()` included) of every checked-out game and fails on one that lands
  under `source/engine/`; checked against id1's committed `BaseEntity.ts`, it reports `../../../engine/server/Edict.ts`.
- `test/common/game-apis.test.ts`: `SpawnEntity` attaches the entity the game returns.
- `test/common/savegame.test.ts`: the mock game returns its entity instead of attaching it, so the restore tests now
  fail if the engine stops attaching; the e1m1 round trip attaches what id1's `prepareEntity` returns, as the engine does.
- `source/game/id1/test/core/game-api.test.ts`: `prepareEntity` returns the prepared entity and leaves `edict.entity`
  alone. `test/physics/server-edict.test.ts`: no `spawn` on its stand-in.
- Last run: `npm run typecheck` 0 errors with Hellwave checked out and included (55 files); ESLint clean on every
  touched file; `npm test` 3880 of 3880 passing (the F13 navigation race did not show this time); Hellwave's own tests
  84 of 84 (`node --import tsx --test` on its `test/`, which `npm test` does not run).

**Verification:** one headless Chromium run (software GL) on a development build of this working tree, id1: `map e1m1`
loads and renders, the player moves, four shots fire, `save p2test` then `load p2test` brings the level back with the
player at the same origin. No "no entity for classname", no "Cannot start server", no TypeError or page exception.
Seen and unrelated to this phase: `BaseEntity.assignInitialData: invalid key ... style` for e1m1's `trigger_once`
entities (a map key id1's class does not declare; `assignInitialData` is unchanged), three 404s, an unknown command
`menu_multiplayer`. Not checked: monsters, doors, item pickups, a production build (where the savegame fix shows).

**Docs:** `docs/game-module-contract.md` (the per-map lifecycle says the engine attaches what `prepareEntity` returns;
"Entities" says id1 implements the contract, how a game narrows, and the boundary test; `spawn` joins `use` and
`interact` under "What is not part of the contract"). id1: `README.md` ("Server Entities", "The contract") and
`.github/instructions/game-logic-conventions.instructions.md` (the `override` pitfall names `ServerEntity`; a new
pitfall: narrow with `BaseEntity.fromEngine`, never cast).

**Left open:**

- Hellwave could narrow with `instanceof` instead of its subclass downcasts; nothing requires it, its own repository.
- Phase 3 as planned.

### What actually shipped in Phase 3 (2026-12-19)

**Shipped** (engine, tests, docs, id1 and Hellwave; committed, see Status). E and G;
F was built and taken out again (see Deviations).

- **E, link padding (Q4, Q8):** `ServerEntity.linkPadding?: Vector | null`, the padding `ServerArea.linkEdict`
  takes off `absmin` and adds to `absmax`; no padding when absent or `null`. The engine's `FL_ITEM` rule and the
  capability check are gone. `CAP_ENTITY_BBOX_ADJUSTMENTS_DURING_LINK` is gone from `Defs.gameCapabilities`, which
  is empty now (the mechanism stays, Q11); `CL.gameCapabilities`, never read, is gone. id1: `BaseEntity.linkPadding`
  is a plain field (not `@serializable`: derived from the class) of (1, 1, 1), `BaseItemEntity` overrides it with
  (15, 15, 0), the boxes of today (every item class calls `super.spawn()`, which sets `FL_ITEM`, so the class
  stands for the flag). Both go through `BaseEntity._linkPadding(padding)`, which gives `null` with the new id1
  feature flag `'unpadded-link-boxes'` (`featureFlags.ts`). It is read when an entity is constructed, so a mod sets
  it at module load, as Hellwave does (`hellwave/GameAPI.ts`, next to its other flags). id1's `main.ts` declares
  `capabilities: []`.
- **G, physics callbacks (Q6):** `ServerEntity.enteringWater?(contents)`, `leavingWater?(contents)` and
  `touchingLand?(fallSpeed)`. `checkWaterTransition` calls the first two where it played `misc/h2ohit1.wav`
  (`contents`: the liquid entered, or the `watertype` left), `physicsStep` calls `touchingLand` where it played
  `demon/dland2.wav`, under the same condition (falling faster than a tenth of `sv_gravity` before the move).
  `fallSpeed` is the downward speed before the move. The engine plays nothing there now. id1: `BaseEntity`
  implements the water pair with `misc/h2ohit1.wav` (`CHAN_AUTO`, volume 1, `ATTN_NORM`: what the engine sent,
  255 and 1.0), `BaseMonster` implements `touchingLand` with `demon/dland2.wav`. Every `MOVETYPE_STEP` entity of id1 is
  a `BaseMonster` (checked: `BaseMonster`, `Tarbaby` after its bounce, `OldOne`, `Boss`), so the plan's condition for
  putting it there holds. A dead player turns `MOVETYPE_TOSS` and still splashes, as before.
- **Cleanup on the way:** `CL.InitGame`, which nothing called, is gone.

**Deviations** from the design:

- **F taken out (Q12):** built as designed (a `TempEntityAssets` table through `ClientEngineAPI.SetTempEntityAssets`,
  loaded after the game's `Init`; id1's table; `BaseSpike` playing `tink1`/`ric1-3` with `startSound` on the server,
  Laser and gunshots silent), with tests, then reverted in the working tree with `git checkout` of the files that
  held only F, at the developer's request: it left the engine knowing Quake's `te.*` types. Nothing of F is left: the
  engine's client files, `Weapons.ts`, id1's client and their tests are as committed. Lessons for Phase 4, from
  building it: `ClientLifecycle.init` loads the temp entity assets *before* `initGame`, so anything the game names in
  `Init` needs loading after it; Hellwave's client tests drive `ClientGameAPI.Init` with id1's mock client engine
  (`id1/test/client/fixtures.ts`), so a new `ClientEngineAPI` member id1 calls in `Init` goes into that mock too;
  `BaseSpike._tentType` is typed `number | null`, which ESLint refuses to compare with the `tentType` enum.
- **Gunshots stay silent** (Q10): the design said "nail and gunshot"; Quake played nothing on `te.gunshot`.

**Tests** (each fails on the code before this phase):

- Engine: `test/physics/server-collision.test.ts` ("linkEdict padding": the bare box without padding, `FL_ITEM` set or
  not; (15, 15, 0) and (1, 1, 1) widen exactly as today's rule; the padding is not changed).
  `test/physics/server-physics.test.ts`: the water tests now assert the callbacks with the liquid (slime in, lava out)
  and no engine sound, plus "same medium calls nothing" and "no callbacks, no sound"; `physicsStep` calls
  `touchingLand 100` and plays nothing, and a fall at exactly a tenth of gravity calls nothing. The pusher test that
  set the capability gives both entities `linkPadding` (1, 1, 1) instead. `test/common/game-module.test.ts`: the old
  capability is rejected when a module still declares it. `test/support/fixtures.ts`: the mock entity may carry the
  four new members.
- id1: `test/entity/items.test.ts` (padding (1, 1, 1) for a player, (15, 15, 0) for items, not serialized, `null`
  with the flag), `test/entity/base-entity.test.ts` (splash on entering and leaving, the Fiend's landing for a dog).
- Hellwave: `test/hellwave-game-api.test.ts` ("Hellwave link boxes": a Hellwave player, an id1 shell box and a
  Hellwave backpack have no padding).
- Last run (after taking F out): `npm run typecheck` 0 errors with Hellwave checked out; ESLint clean on every touched
  file; `npm test` 3892 of 3892 (the F13 navigation race did not show); Hellwave's own tests 177 of 177.

**Verification:** no browser run; parked by the developer, who will do it. What it should check on e1m1 with id1: a monster landing, a splash (a gib or a
dead player into water), picking up items from the same distance as before, being able to walk onto a plat.

**Docs:** `docs/game-module-contract.md` ("Identification and capabilities": the enum is empty; "Entities": rows for
`linkPadding` and the three callbacks). JSDoc on the new `ServerEntity` members and `Defs.gameCapabilities`. id1:
`README.md` (the flag `unpadded-link-boxes` in the feature list and in the type and default listing).

**Left open:**

- The browser run (parked, the developer's), see Status.
- `Server.gameCapabilities` is now written and never read (kept with the mechanism, Q11).
- The "just walked into water" comment on the branch that leaves the water, and the `FIXME` on `waterlevel`, are for
  the TODO sweep (cleanup Phase 5), as planned.
- Done on the way (decision 16): id1's comments, README and `docs/events.md` named Hellwave as the example of a mod in
  nine places; they say "a mod" now (id1 `04bd8d9`).
- Phase 4 (F as client events), then Phase 5 (H).

### What actually shipped in Phase 4 (2026-12-20)

**Shipped** (engine, tests, docs, id1 and Hellwave; committed, see Status):

- **Engine, removed (Q13):** `parseTemporaryEntity`, `parseBeam` and `handleTempEntity` (`ClientServerCommandHandlers.ts`),
  `svc.temp_entity` (23 stays unused, with a comment; the client refuses it as an unknown message), `Protocol.te`,
  `ServerEngineAPI.DispatchTempEntityEvent` and `DispatchBeamEvent`. In `ClientEntities.ts`: `TempEntitySounds`,
  `tempEntitySounds`, `tempEntityModels`, `initTempEntities`. `ModDependencies.keptClientModels` and the keep list in
  `Mod.ClearAll` are gone, and so is its use in `ClientHost` (Q18). Protocol 46.
- **Engine, added (Q14, Q17):** `ClientEngineAPI.Effects` (`particleBurst`, `explosion`, `colorExplosion`, `blobExplosion`,
  `lavaSplash`, `teleportSplash`, `beam`), `ClientEngineAPI.PlaySoundAt(sfx, origin, volume = 1, attenuation = 1)`, with
  the audible check the parser had. `ClientEntities.startBeam(entityNum, model, start, end)` holds `parseBeam`'s slot logic
  (the same entity's beam is replaced, else a free or finished slot, else "beam list overflow!"); it copies the points.
- **Engine, the flag (Q19):** `BroadcastClientEvent(true, ...)` writes to `expedited_datagram` now. JSDoc on it and on
  `DispatchClientEvent` says what each value does, including that `DispatchClientEvent(false)` is reliable.
- **`ClientLifecycle.init` and `CL.Init` are synchronous:** they were async only to await the temp entity preload.
- **id1, server:** nine new opcodes, 14 to 22: `EMIT_EXPLOSION`, `EMIT_TAR_EXPLOSION`, `EMIT_SPIKE_IMPACT`,
  `EMIT_SUPERSPIKE_IMPACT`, `EMIT_GUNSHOT`, `EMIT_WIZARD_SPIKE_IMPACT`, `EMIT_LAVA_SPLASH`, `EMIT_TELEPORT_SPLASH`,
  `EMIT_BEAM` (shooter edict, model name, start, end), declared in `Defs.ts` and `Events.ts`. The 12 calls are
  `BroadcastClientEvent(false, ...)` (`Weapons.ts` explosion, gunshot, beam, spike impact; `Misc.ts`, `Items.ts`,
  `OldOne.ts` teleport; `Boss.ts` lava ×2 and its lightning; `Tarbaby.ts`). `BaseSpike._tentType` is
  `_impactEvent: clientEvent | null`; `DamageInflictor.dispatchBeamEvent` takes the model name (the Shambler
  `progs/bolt.mdl`, the lightning gun `bolt2`, Chthon's lightning `bolt3`). `tentType` is gone.
- **id1, client:** `client/EffectEvents.ts`, constructed by `ClientGameAPI` (`effectEvents`) and `init()`ed from its
  `init()`: loads `tink1`, `ric1-3`, `r_exp3`, `wizard/hit` with `LoadSound` and draws each event as the parser did (the
  same particle colors and counts, the explosion light 350/0.5 s/decay 300 through `AllocDlight(0)`). Spike and superspike
  impacts play `tink1` when `floor(random * 5) !== 0`, else by `floor(random * 4)`: 1 `ric1`, 2 `ric2`, otherwise `ric3`
  (Quake's `rand() % 5`, `rand() & 3`; Q15). Gunshots silent (Q10). The beam's model is `ModForName` per event (Q18).
- **id1, precache:** the FIXME and the "(used in c code)" notes in `Weapons.ts` `Precache` are gone. The server keeps
  precaching `tink1` and `ric1-3`: the precache list makes the client load them with the map, and a mod may still play
  them on the server (Hellwave's ricochets do).
- **Hellwave:** `Defs.ts` no longer re-exports `tentType`; `test/hellwave-entities.test.ts` stubs `BroadcastClientEvent`
  instead of `DispatchTempEntityEvent`; `test/client/client-api.test.ts` compares only its own `phase/` sounds (it compared
  every sound loaded, and id1's `init()` loads six more now).

**Deviations** from the design:

- **No knight spike event:** id1 never sent `te.knightspike` (its knight spike uses the plain spike impact), so there is no
  opcode for it and `hknight/hit.wav` is not loaded on the client. `Knights.ts` still precaches it on the server, as before.
- **The beam event names its model** instead of a beam type, as `EMIT_GIB` does: a mod can send any precached model
  without a new opcode in id1.
- **`particleBurst` has no direction:** the parser always passed none (`Vector.origin`).
- **One more Hellwave change than planned**, the sound list in its client test (above).

**Tests:**

- Engine: `test/common/game-apis.test.ts` ("ServerEngineAPI.BroadcastClientEvent": which buffer each flag value fills;
  "ClientEngineAPI.PlaySoundAt": entity -1 and channel 0 when audible, nothing when not). `test/client/beam-start.test.ts`
  ("ClientEntities.startBeam": a beam sent again keeps one slot with the new points and end time, the points are copied, a
  finished slot is taken again and a full list drops the beam with the warning). `test/client/client-server-command-handlers.test.ts`
  ("svc 23" is refused). `test/common/protocol.test.ts` at 46. The `Effects` pass-throughs to `Particles` have no tests of
  their own (they would copy the source).
- id1: `test/client/effect-events.test.ts` (the impact sounds over every pair of draws: 16 tink, 1 ric1, 1 ric2, 2 ric3
  of 20; superspike particles and sound; gunshot silent; explosion light, particles and sound; tar explosion; beam with
  the named model). `test/client/client.test.ts` (`init()` subscribes the effects). `test/entity/weapons.test.ts` (a
  spike, a superspike and a laser broadcast their impact event, not expedited, where they hit). Boss, items, shambler and
  tarbaby tests assert the client events instead of the temp entities; the other stubs became `BroadcastClientEvent`.
  `test/client/fixtures.ts`: the mock engine records `Effects` calls (`effectCalls`) and `PlaySoundAt` (`soundsAt`).
- Last run: `npm run typecheck` 0 errors with Hellwave checked out; ESLint clean on every touched file; `npm test` 3910 of
  3911, the one failure `test/physics/navigation.test.ts` as a file (F13, the known race; 40 of 40 alone); Hellwave's own
  tests 177 of 177.

**Verification:** one headless Chromium run (SwiftShader), development build of this working tree, id1, 2026-12-20.
Seen on e1m1: grey particle bursts at the wall from nail impacts, a large fire-colored particle explosion from a rocket,
the segmented lightning beam from the weapon. After `map e1m2` the beam slot held a live `progs/bolt2.mdl` beam refreshed
while firing (the model comes from the precache after the client cache was cleared); on screen it showed only as a short
segment, judged a few-FPS artifact, not compared with HEAD. Sounds through a wrapped `S.StartSound` with entity -1: nail
impacts `tink1` many times and `ric1` now and then, explosions `r_exp3`. No page exception, no "not precached", no
"Unknown server message", no "beam list overflow". Unrelated and seen before: two 404s (`conback.png`,
`concharslarge.png`), `assignInitialData: invalid key`, `Unknown command "menu_multiplayer"`. **Not checked:** real
audio; how bright and how long the explosion light is (dim screenshots); that a shotgun impact is silent on its own (the
sound log mixed all weapons); the grenade and super nailgun screenshots were taken but not looked at; the Shambler's
lightning, a scrag's spit, a spawn's explosion, a teleport splash, Chthon's lava and lightning (none on e1m1).

**Docs:** `docs/game-module-contract.md` (effects from client events, the removal, protocol 46; the flag of both client
event functions), `docs/client-entities.md`, `docs/skeletal-models.md`. id1: `docs/events.md` (opcodes 14 to 22), `README.md`.

**Left open:**

- `RocketTrail` and `PlaceDecal` are still flat beside `Effects` (Q17; G1 design item 2).
- Phase 5 (H).

### What actually shipped in Phase 5 (2026-12-20)

**Shipped** (engine, tests, docs and id1; committed, see Status):

- **Teleporters (Q20):** `ServerEntity.navigationTeleport?(): NavigationTeleport | null` with `NavigationTeleport { destination,
  monsters }` (`source/shared/ServerEntity.ts`, re-exported by `GameInterfaces.ts`). `Navigation.#buildTeleporterLinks` walks
  the edicts and asks every entity that has the method; the source node sits at `#centerOf(entity)`, id1's `centerPoint` rule
  (`origin`, or the middle of `absmin`/`absmax` at the world origin). Gone from the engine: the classname, the `target` →
  `targetname` lookup, `TELEPORT_PLAYER_ONLY`, `NavigationEntity` and its TODO (the mover code takes `ServerEntity`). `target`,
  `targetname` and `spawnflags` left the contract: nothing else in the engine reads them. id1: `TeleportTriggerEntity.navigationTeleport()`
  finds its target, returns its origin and `monsters` false for spawnflag 1 or a `targetname` (the engine's comment moved with it),
  `null` without a destination.
- **`give` (Q21):** `ServerGameInterface.canGive?(classname)`; `ServerHost.give` prints `Cannot give <classname>` when the game says
  no or has no hook. The `// CR:` note is gone, a JSDoc took its place. id1: `ServerGameAPI.canGive` keeps `item_*`/`weapon_*`;
  a mod built on it inherits that.
- **`light` (Q22):** `ED.ParseEdict` no longer renames `light` to `light_lev`. id1's `BaseLightEntity.assignInitialData` takes
  `light` into its saved `light_lev` (savegames unchanged). Nothing in id1 reads `light_lev`; without the mapping every map light
  would have warned "invalid key".
- **`viewthing` (Q22):** stays engine-named; documented, and the `classname` JSDoc of `ServerEntity` names it.
- **Player colors (H):** `ModelPrecacheFlags.playerColors` (1 << 1), `PrecacheModelOptions.playerColors`, `ModelLoadOptions.playerColors`
  (required, like the other two). `AliasModel.player` became `playerColors`, set from the load option instead of the name
  `progs/player.mdl` (`AliasMDLLoader`); the renderer reads it. `BaseModel.hasPlayerColors` (true for every other type, which has
  nothing to translate, as `hasCollisionGeometry` does) lets `Mod` reload a model cached without colors and refuse to replace one
  with colors by one without (`LoadModelAsync`, `RegisterModel`, the pending key). The client passes the flag from `serverdata`
  into the load. `ServerMessages.writePlayersToClient` leaves out `PF_MODEL` for a model with the flag instead of comparing the
  name. The flag is part of protocol 46, which only this branch has (main is at 45): no bump. id1's `PlayerEntity._precache`
  passes `{ playerColors: true }` for `_modelPlayer`.
- **Fixed on the way:** `ServerEngineAPI.PrecacheModel` reloaded a model with only the later precache's options, so asking for
  more of one thing dropped what an earlier precache had (the cache then kept the earlier model, without what was asked now).
  The reload now merges: geometry kept, sidecar and colors from every precache; `#precacheFlagsOf` builds the flags.

**Deviations** from the design:

- **The destination is a point, not an entity:** the game resolves its target itself, so a teleport train as the target works
  without the engine knowing it.
- **A teleporter without a target warns now** (`teleporter without a valid target`); it was skipped silently before, but only
  one whose target was missing warned. id1 asserts a target on every `trigger_teleport`.
- **`PF_MODEL` stays a hint nobody reads:** no client code reads `ClientPlayerState.modelindex` (checked 2026-12-20). Hellwave's
  `progs/player.iqm` now carries the flag through id1's precache, so its player updates leave the byte out too; the IQM loader
  ignores the colors, so it looks as before.

**Tests:**

- Engine: `test/physics/navigation.test.ts` (the teleporter fixtures carry `navigationTeleport` on edicts instead of `centerPoint`
  and map keys; new: the node of a brush teleporter is the middle of its box, a teleporter away from the world origin has its node
  at its origin, one without a destination links nothing). `test/common/server-host.test.ts` ("give": allowed, refused, no hook).
  `test/common/alias-collision-geometry.test.ts` ("Mod with player colors": a colors load replaces a plain one and a plain load
  never replaces it back; `PrecacheModel`: colors whatever the name, flag for the clients; asking for colors later keeps the
  geometry, which fails on the code before). Load option literals in four test files got `playerColors: false`.
- id1: `test/entity/triggers.test.ts` (`navigationTeleport`: destination and monsters, player-only, fired-only, no destination),
  `test/entity/misc.test.ts` (`light` lands in `light_lev`), `test/core/game-api.test.ts` (`canGive`),
  `test/entity/player-lifecycle.test.ts` (the player model is precached with colors).
- Last run: `npm run typecheck` 0 errors with Hellwave checked out; ESLint clean on every touched file; `npm test` 3925 of 3926,
  the failure `test/physics/navigation.test.ts` as a file, F13 ("asynchronous activity after the test ended ... reading 'value'"
  of a cvar a later test set to `null`). **It now also fails when the file runs alone**, 2 of 11 runs: the three new box-world
  builds give the race more chances. Every test in the file passes. Hellwave's own tests 177 of 177.

**Verification:** one headless Chromium run (SwiftShader), development build of this working tree, id1, 2026-12-20, in a Sonnet
subagent. e1m1: no "invalid key" warning for `light` (only the known `style` on `trigger_once` and `sounds` on `item_key1`);
`color 4 12` with `chase_active 1` shows a red shirt and yellow pants, `color 0 0` white and grey (Quake's palette rows, so the
translation works); `give item_shells` spawns a box, `give monster_army` prints `Cannot give monster_army`. e1m2 loads its cached
`.nav` and builds nothing; with the mesh served out of date (a Playwright route, `data/` untouched) the rebuild printed four
`found teleporter` lines with their links, one `destination has no nearby navnode` (a destination high up), and saved. No page
exception, TypeError, "not precached" or "Unknown server message". On `dm6rmx` worldspawn warns `invalid key ... light`: it warned
`light_lev` before (id1's worldspawn never had the field), so only the name in the warning changed. **Not checked:** other players'
colors in multiplayer, `PF_MODEL` on the wire, monsters actually taking a teleporter, the ammo count after `give`.

**Docs:** see `## Documentation`, Phase 5.

**Left open:**

- F13 (G1 bug 7, plan-file-sync.md) fires more often now; worth taking next.
- A worldspawn `light` key (a light compiler's minimum light) warns as an unknown key in id1, as it did under its old name.
- `ClientPlayerState.modelindex` is written and never read; `PF_MODEL` could go with it (a protocol change, not this plan's).
- In `PrecacheModel`, a model still loading counts as without geometry when the merge is built, so a precache arriving before
  an earlier geometry load finished reloads without it; the cache keeps the model with geometry, so the entry resolves to the
  model without what the later precache asked for. Needs both precaches of one model in one frame, one with mesh collision;
  id1 has none (its player model is never precached with mesh collision). Not changed.

# Engine API names: one naming rule for what a game calls, Quake's client namespaces gone

## Status

Planned 2026-12-20. G1 design item 2 ("Client API names") in [plan-file-sync.md](plan-file-sync.md), picked by the
developer as the next design item after cvar-system.md (2026-12-20).

- **Branch:** `engine-structure` (all of G1 is on one branch, plan-file-sync.md decision 3), and the same branch in
  both games: `source/game/id1` and Hellwave (each on its own `engine-structure` since cvar-system Phase 4).
- **Decided 2026-12-20:** Q1 to Q4, each as recommended (see "Decisions"): PascalCase methods and camelCase
  properties on both APIs, the topic namespaces `View`, `Screen`, `Time`, `Session`, an `Iterate` prefix for
  generators, and the full reach (both APIs, `ServerEngineAPI extends CommonEngineAPI`, the engine's and games' own
  generators).
- **Done:** Phase 1 (the client API), 2026-12-20, see "What actually shipped in Phase 1". Committed on
  `engine-structure`: id1 `c09a488`, Hellwave `846fce6`, the engine with the id1 pointer.
- **Done:** Phase 2 (the server API), 2026-12-20, see "What actually shipped in Phase 2". Committed on
  `engine-structure`: id1 `e866864`, Hellwave `e2d2807`, the engine with the id1 pointer.
- **Done:** Phase 3 (the engine's and games' own generators), 2026-12-20, see "What actually shipped in Phase 3".
  Committed on `engine-structure`: id1 `9eabf21`, Hellwave `f795497`, the engine with the id1 pointer.
- **The plan is done**, and with it G1 design item 2. No PR of its own: the branch carries all of G1
  (plan-file-sync.md decision 3). Next is the developer's pick of the next G1 design item.
- Line references in Context and Design are as of `99b0131a`.

## Context

Researched 2026-12-20 from the code at `99b0131a` (engine, id1 and Hellwave read by hand). Nothing was run.

### What G1 item 2 asks

From the retired `.plan` ("Code smell"): "go over the client API again, too much confusing lingo here and there after
me hacking in lots of features", and "make clear that a function is a generator: `getFaces()` --> `facesIter()`".
The audit named the `CL`, `SV`, `VID`, `SCR` namespaces in `ClientEngineAPI`, `ModForName`, `ModById`, `AllocDlight`,
`CL.time` to `localtime` (a FIXME at [ClientEngineAPI.ts:685](../source/engine/client/ClientEngineAPI.ts#L685),
handed to this item by engine-structure-cleanup.md Phase 5), `CL.intermission` next to `CL.intermissionState`, and a
naming rule for generators. It changes the game contract, so both games move with it in the same step (the
TypeScript rules: "Change both sides of a shared contract in one step").

### Two naming styles side by side

[ClientEngineAPI.ts](../source/engine/client/ClientEngineAPI.ts) (1323 lines, extends
[CommonEngineAPI.ts](../source/engine/common/CommonEngineAPI.ts)) has grown in two layers:

- **Quake's layer**: flat PascalCase methods (`DrawPic`, `LoadSound`, `ModForName`, `AllocDlight`, `Traceline`, 38 in
  all, :230-642) and four namespaces named after Quake's C modules, holding properties in Quake's lowercase-joined
  spelling: `CL` (:648, 16 members: `viewangles`, `vieworigin`, `maxclients`, `paused`, `viewContents`, `levelname`,
  `entityNum`, `time`, `gametime`, `frametime`, `intermission` get and set, `intermissionState`, `score()`,
  `serverInfo`, `connected`, `gravity`), `SV` (:739, `active`), `VID` (:748, `width`, `height`, `pixelRatio`), `SCR`
  (:770, `viewsize`, `viewRect`).
- **The newer layer**: namespaces named for a topic: `Key` (:760), `View` (:793), `Effects` (:810), `PostProcess`
  (:878), `Menu` (:920), `Multiplayer` (:1261), `SaveSlots` (:1293). Their method casing is mixed: `Menu`,
  `Multiplayer` and `SaveSlots` use PascalCase (`Menu.RegisterPage`, `SaveSlots.List`), `Key`, `View`, `Effects` and
  `PostProcess` use camelCase (`Key.getKeyForBinding`, `View.calculateDefault`, `Effects.particleBurst`,
  `PostProcess.setStack`).

[ServerEngineAPI.ts](../source/engine/server/ServerEngineAPI.ts) is PascalCase throughout (51 members) and does not
extend `CommonEngineAPI`: it repeats `registered`, `gameFlavors`, `AppendConsoleText`, `GetCvar`, `SetCvar`,
`RegisterCvar`, the four console prints and `ParseQC` (:77-164) with the same bodies. Nothing in the games names the
`CommonEngineAPI` type (`GameInterfaces.ts:33` exports it, nobody imports it).

### What the games use

Non-test call sites at `99b0131a`, id1 / Hellwave:

| Member | id1 | Hellwave | Notes |
|---|---|---|---|
| `CL.time` | 41 together | | local time: client entity lifetimes, light `die`, animations |
| `CL.gametime` | 14 together | | the server's time of the last message |
| `CL.connected`, `paused`, `maxclients`, `intermission`, `intermissionState`, `viewContents`, `frametime`, `entityNum`, `vieworigin`, `score()`, `viewangles`, `levelname` | 2 to 7 each | | `CL.` in 14 files of the two games |
| `CL.intermission = true/false` | 2 | 0 | id1's HUD switches the engine's intermission view itself ([HUD.ts:627](../source/game/id1/client/HUD.ts#L627), [:698](../source/game/id1/client/HUD.ts#L698)), because id1 starts its intermission with its own client event, not `svc.intermission` |
| `SV.active` | 6 together | | |
| `VID.width`/`height`, `SCR.viewsize`/`viewRect` | 1 to 2 each | | |
| `ModForName` | 5 | 1 | |
| `AllocDlight` | 6 | 0 | |
| `Effects.*`, `PostProcess.*`, `View.*` | 9, 10, 1 together | | |
| `Menu.*` | 133 together | | PascalCase already |
| `GetEntities`, `GetVisibleEntities` | 0 / 1 | 2 / 0 | generators |
| `FindAllByFieldAndValue`, `FindAllByFilter`, `GetClients` (server) | 3 / 5 / 8 together | | generators |
| `FindByFieldAndValue` (server, `@deprecated`) | 2 | 0 | id1's `BaseEntity.findFirstEntityByFieldAndValue` and the QuakeC-style `find` chain ([BaseEntity.ts:833](../source/game/id1/entity/BaseEntity.ts#L833), [:847](../source/game/id1/entity/BaseEntity.ts#L847)) |
| `ModById`, `AllocEntity` (client), `TracelineLegacy` (server) | 0 | 0 | no caller in the engine either |
| `SetPmoveConfiguration` (both) | 0 | 0 | kept: the documented switch for a Quake 2 style game ([game-module-contract.md:164](../docs/game-module-contract.md#L164)) |

Test doubles of the client API in id1's and Hellwave's tests (`source/game/id1/test/client/fixtures.ts` and about ten
more) build `CL: { time, ... }` objects; the compiler lists them when the shape changes
(game-module-contract.md, "Changing the contract", step 4).

### Generators

The engine API has five: `ClientEngineAPI.GetEntities`, `GetVisibleEntities`, `ServerEngineAPI.FindAllByFieldAndValue`,
`FindAllByFilter`, `GetClients`. Nothing in their names says they are lazy, and laziness is what bites:
`FindInRadius` returns an array because, as its comment says, "used to be a generator, but we need to return an array
due to changing linked lists in between" ([ServerEngineAPI.ts:388](../source/engine/server/ServerEngineAPI.ts#L388)).
TypeScript now rejects `.length` or an index on a generator, which was the original JavaScript worry; what it does not
catch is a loop that changes what it walks, or a generator iterated twice.

Elsewhere in engine and `source/shared/` there are about 15 more, named every way: `facesIter`, `sidesIter`
(`BSP.ts`, the `.plan`'s own suggestion), `leafFaces`, `queryAABB`, `querySphere`, `queryAll` (`Octree.ts`,
`CollisionStates.ts`), `traversePVS`, `spawnedClients`, `getEntities`, `getVisibleEntities` (`ClientEntities.ts`),
`ParseEntityLump`, `Cvar.Filter`, `values` (`EnvProbeVariantCache.ts`, the iterator protocol's own name). In the games:
id1's `BaseEntity.findAllEntitiesByFieldAndValue` and four private ones in Hellwave's `Zones.ts`.

### The intermission pair

`CL.intermission` reads `clientRuntimeState.intermission > 0` and writes `value ? 1 : 0`; `CL.intermissionState`
reads the number itself (0 none, 1 map exit, 2 finale, 3 cutscene, set by `svc.intermission`, `svc.finale`,
`svc.cutscene` in [ClientServerCommandHandlers.ts:845-862](../source/engine/client/ClientServerCommandHandlers.ts#L845-L862)).
A getter and a setter of one name that read and write different things, next to a second getter for the real value.

## Decisions

Asked and answered by the developer, 2026-12-20 (the options are kept under "Open questions" for the record):

- **Q1 (a):** on both engine APIs methods are PascalCase, properties camelCase (Design A).
- **Q2 (a):** `CL`, `SV`, `VID`, `SCR` become the topic namespaces `View`, `Screen`, `Time`, `Session` (Design B).
- **Q3 (a):** a generator's name starts with `Iterate` (`iterate` inside the engine); `Find*` returns one or `null`,
  a plural noun or `Get*` an array (Design D).
- **Q4 (a):** both engine APIs, `ServerEngineAPI extends CommonEngineAPI` (Design E), and the engine's and the games'
  own generators in Phase 3.

Settled without asking (implementation detail or a project rule already covers it):

1. **No aliases.** The old names go in the same step as the new ones come, in engine and both games, as the protocol
   44 sequence renames did (game-module-contract.md). `npm run typecheck` with both games checked out finds every
   caller.
2. **Unused members go:** `ClientEngineAPI.ModById`, `AllocEntity`, `ServerEngineAPI.TracelineLegacy` (no caller
   anywhere). `SetPmoveConfiguration` stays (documented extension point).
3. **`FindByFieldAndValue` loses its `@deprecated`**: a single first match is a legitimate question, and the naming rule
   (D below) tells it apart from the generator. Its `startEdictId` FIXMEs (`:421`, `:443`) are answered in Phase 2.
4. **Intermission:** one read-only `intermission` of a shared enum (none, map exit, finale, cutscene) and a method to
   set it, which id1's HUD calls with "map exit" and "none". id1's behavior does not change.
5. **Property spelling:** camelCase words (`maxClients`, `levelName`), no Quake run-togethers.
6. **`Menu.toScreenPosition` is a method too** (found in Phase 1, missing from A's list): `ToScreenPosition`.
7. **`Session.SetIntermission` invalidates the viewport** as the `svc.intermission` handlers do (Phase 1): the
   intermission view fills the screen for a game that starts its own, the one visible change of this plan.
8. **The `startEdictId` FIXMEs** (Phase 2): `FindByFieldAndValue` takes the edict to search after (`after:
   ServerEdict | null = null`), QuakeC's `find(start, ...)`, instead of an index the caller computes; the generators
   lose the parameter (no caller passed it).
9. **The realm's parts of `CommonEngineAPI`** (Phase 2): it is abstract, each realm gives its cvar flag
   (`protected readonly _cvarRealmFlag`) and may give its console (`protected get _console()`, the server's own
   `sv.con`, read when printing because a test server's console is installed after the API is built).

Asked during Phase 2, 2026-12-20:

- **The contents aliases:** the server API had `DetermineStaticWorldContents` and two aliases calling it,
  `DetermineWorldContents` (no caller) and `DeterminePointContents` (id1, six calls). The developer chose one name:
  both aliases go, id1 calls `DetermineStaticWorldContents`, the name the client API has.

## Goals

- One rule for names on both engine APIs, written where the next member's author finds it.
- `CL`, `SV`, `VID` and `SCR` replaced by namespaces named for what they hold.
- Abbreviations gone from the API (`Mod`, `Dlight`, `Alloc`), and the time triple named for what each time is.
- A generator says it is one by its name.
- `ServerEngineAPI` extends `CommonEngineAPI` instead of repeating it.

## Non-goals (this pass)

- Regrouping the flat top level of `ClientEngineAPI` (`Draw*`, `Load*`, sounds, models) into namespaces: a much larger
  move of every game file for little gain; the rule (A) applies to the members as they are.
- The data editions (`registered`, `gameFlavors`, `ShowSellScreen`: G1 item 10) and `teamplay` (G1 item 11): their
  own plans, which will name new members by this plan's rule.
- `ClientEngineAPI.Menu`'s widget class getters (`Menu.Slider`, ...): already PascalCase class names.
- Behavior: nothing a player sees changes.

## Design

Written for the answers to Q1 to Q4 (all as recommended).

### A. The rule (Q1)

Into `.github/instructions/code-style-guide.instructions.md` (a cross-cutting rule, one or two lines) and, with the
reasoning, a "Naming" section of [game-module-contract.md](../docs/game-module-contract.md):

- On `ClientEngineAPI`, `ServerEngineAPI` and `CommonEngineAPI` every **method** is PascalCase, every **property**
  (getter) camelCase, every **namespace** PascalCase and named for a topic. A static facade's convention (`Con.Print`),
  and the one the server side and most of the client side already follow.
- No abbreviations except acronyms (`PVS`, `RGB`). Quake's terms that are words in their own right stay (`Pic`,
  `Traceline`, `Lightstyle`).
- Generators: rule D.

What renames under it, besides B to E: `Key.getKeyForBinding` → `Key.GetKeyForBinding`, `View.calculateDefault` →
`View.CalculateDefault`, the seven `Effects.*` (`Effects.ParticleBurst`, ...), the four `PostProcess.*`
(`PostProcess.SetStack`, ...), `ServerEngineAPI.maxplayers` → `maxPlayers`.

### B. The Quake namespaces (Q2)

| Today | New |
|---|---|
| `CL.viewangles`, `CL.vieworigin`, `CL.viewContents` | `View.angles`, `View.origin`, `View.contents` |
| `CL.entityNum` | `View.entityNum` (the entity the view is from) |
| `SCR.viewsize`, `SCR.viewRect` | `View.size`, `View.rect` |
| `VID.width`, `VID.height`, `VID.pixelRatio` | `Screen.width`, `Screen.height`, `Screen.pixelRatio` |
| `CL.time`, `CL.gametime`, `CL.frametime` | `Time.local`, `Time.game`, `Time.frame` (resolves the FIXME at :685) |
| `CL.connected`, `CL.paused`, `CL.maxclients`, `CL.levelname`, `CL.serverInfo`, `CL.gravity` | `Session.connected`, `.paused`, `.maxClients`, `.levelName`, `.serverInfo`, `.gravity` |
| `SV.active` | `Session.hosting` (this client runs the server it plays on) |
| `CL.score(num)` | `Session.GetScore(num)` |
| `CL.intermission`, `CL.intermissionState` | `Session.intermission` (read-only, the enum of decision 4), `Session.SetIntermission(mode)` |

`View` exists already (`calculateDefault`); the view's state joins it. The JSDoc of each member says what it is read
from and when it changes, and gets a return type where it has none (`score`, `serverInfo` at :711-716).

### C. Renamed top-level members

`ModForName` → `GetModel` (the model must be precached, as today), `AllocDlight` → `AllocateDynamicLight`, and the
removals of decision 2. The rest of the flat top level keeps its names.

### D. Generators (Q3)

A generator's name starts with `Iterate`: `IterateEntities`, `IterateVisibleEntities` (client), `IterateClients`,
`IterateByFieldAndValue`, `IterateByFilter` (server), with a JSDoc line that the walk is lazy and sees changes made
during it. `Find*` returns one or `null`, a plural noun or `Get*` an array. Under Q4 (a) the same goes for the engine's
own generators (camelCase there: `iterateFaces`, `iterateLeafFaces`, ...) and the games' (`iterateAllEntitiesByFieldAndValue`
in id1's `BaseEntity`, Hellwave's private ones); `values()` keeps its name (iterator protocol).

### E. `ServerEngineAPI extends CommonEngineAPI`

The server API drops its copies of the common members (:77-164) and calls `super(edition)`. `GameInterfaces.ts`
needs nothing: its types are derived from the classes.

## Phasing

Each phase moves the engine and both games together and ends with `npm run typecheck` at zero with both games checked
out, `npm test` and ESLint green.

1. **The client API**: rule A written down, B, C, D on the client API, the client side of A (`Key`, `View`,
   `Effects`, `PostProcess`), decision 4. id1 and Hellwave and their test doubles. Browser pass with both games (HUD,
   intermission at the end of a map, effects, menus). Commits: id1, Hellwave, outer with the pointer.
2. **The server API**: E, D on the server API, `maxPlayers`, decision 3 and the `startEdictId` FIXMEs,
   `TracelineLegacy`. Both games. A short browser pass (a map with triggers, a level change).
3. **The engine's own generators** (Q4 (a)): the ~15 internal ones and the games' own, rule D, and the
   `ClientDlight` type (left by Phase 1). No contract change; no browser pass needed beyond the tests.

## Documentation

- `.github/instructions/code-style-guide.instructions.md`: the rule (Phase 1), the generator line (Phase 1; it
  holds for the whole code base, which Phase 3 makes true).
- `docs/game-module-contract.md`: a "Naming" section (Phase 1); its mentions of `ModForName`, `AllocDlight` and
  `Effects.*` (Phase 1), of server members (Phase 2).
- `docs/client-entities.md` (8 mentions), `docs/color-shifts.md`, `docs/sprites.md`, `docs/skeletal-models.md`,
  `docs/browser-verification.md`, `docs/post-process-effects.md`: the renamed members (Phase 1).
- id1 and Hellwave: no `docs/` page mentions these members (checked); their `CLAUDE.md` neither.
- JSDoc of every renamed member, and of `GameInterfaces.ts` where it names one.
- `README.md`: no change (nothing a player or modder sees as a feature).

## Testing

Renames are checked by the compiler; the tests below cover what it cannot.

- `test/common/client-engine-api-*.test.ts`: `Time.local`, `Time.game` and `Time.frame` read the three different
  clocks (a swap would compile and break every client entity lifetime); `Session.intermission` reports each mode
  `svc.intermission`/`finale`/`cutscene` set, and `SetIntermission` writes it.
- id1 `test/client/`: the intermission event sets the engine's mode to map exit and clearing it to none (the HUD
  path at `HUD.ts:627`/`:698` has no test today).
- Phase 2: `ServerEngineAPI` still answers `registered`, `gameFlavors` and the cvar methods through
  `CommonEngineAPI` (an existing server API test extended, not a copy of the source).
- Browser: Phase 1 with id1 (HUD, `timedemo`-free normal play, the end-of-map intermission, an explosion, the options
  menu) and Hellwave (HUD, buy menu); Phase 2 a level change with id1.

## What actually shipped in Phase 1 (2026-12-20)

- **Shipped** (committed on `engine-structure`: id1 `c09a488`, Hellwave `846fce6`, the engine's commit
  "Engine: the client API's new names" with the id1 pointer):
  - `ClientEngineAPI` ([ClientEngineAPI.ts](../source/engine/client/ClientEngineAPI.ts)): `CL`, `SV`, `VID`, `SCR`
    gone; `View` (`angles`, `origin`, `contents`, `entityNum`, `size`, `rect`, `CalculateDefault`), `Screen`
    (`width`, `height`, `pixelRatio`), `Time` (`local`, `game`, `frame`: the FIXME is resolved), `Session`
    (`connected`, `paused`, `hosting`, `maxClients`, `levelName`, `serverInfo`, `gravity`, `intermission`,
    `SetIntermission`, `GetScore`), each member with a JSDoc that says where it is read from. `GetModel`,
    `AllocateDynamicLight`, `IterateEntities`, `IterateVisibleEntities` (JSDoc: lazy). `Key.GetKeyForBinding`, the
    seven `Effects.*` and four `PostProcess.*` in PascalCase, `Menu.ToScreenPosition`. `ModById` and `AllocEntity`
    removed. `GetViewmodelEntity`'s JSDoc points at `SpawnClientEntity` instead of `AllocEntity`.
  - `intermissionMode` (`NONE`, `MAP_EXIT`, `FINALE`, `CUTSCENE`) in [Defs.ts](../source/shared/Defs.ts), re-exported
    by id1's `Defs.ts`. `ClientRuntimeState.intermission` is typed with it, and the `svc.intermission`/`finale`/
    `cutscene` handlers write it by name.
  - id1: every client call site (HUD, menu, color shifts, effect events, gibs, bubbles, player, misc), the HUD's
    intermission goes through `Session.SetIntermission(intermissionMode.MAP_EXIT / NONE)` and compares the modes by
    name; the client test double (`test/client/fixtures.ts`) has the new shape. Hellwave: its call sites and test
    doubles.
- **Deviations:**
  - `Menu.toScreenPosition` was not in the plan's list but is a camelCase method: renamed to `ToScreenPosition` (and
    the engine's own `M.toScreenPosition` it calls, to match `M`'s other PascalCase methods). Hellwave's own helper
    `MenuCommon.toScreenPosition` is the game's and kept its name.
  - `Session.SetIntermission` also calls `Viewport.Invalidate()`, as the `svc.intermission` handlers do. The old
    setter (`CL.intermission = true`) did not, so id1's intermission, which the HUD starts, left the 3D view at its
    size above the status bar until something else invalidated it. Now it fills the screen, as Quake's does. The plan
    said id1's behavior would not change; this is the one visible change, and a fix.
  - `Session.serverInfo` and `GetScore` got return types (`Record<string, string>`, `ScoreSlot`); `GetScore` asserts
    the slot is in range.
  - The `ClientDlight` type keeps its name (a type, not a member; no game names it). Left for Phase 3 with the
    internal names.
- **Tests:** `test/common/client-engine-api-connection-state.test.ts` renamed to `client-engine-api-session.test.ts`
  and extended: `Time.local`/`game`/`frame` read three different clocks, `SetIntermission` reports the mode it set
  and invalidates the viewport. `test/client/client-server-command-handlers.test.ts`: `svc.intermission`, `finale`,
  `cutscene` are each reported as their mode through `Session.intermission`. id1 `test/client/client.test.ts`: the
  intermission event sets map exit and `server.spawning` sets none (the HUD path had no test). The rest are renames
  in test doubles. Last runs: `npm test` 3976 pass, 0 fail; `npm run typecheck` 0 errors (engine, both games);
  ESLint clean on every changed file.
- **Verification:** browser pass on software GL (SwiftShader, no real GPU), 2026-12-20. id1 (`lq_e1m1`): HUD,
  nailgun muzzle flash light, rocket explosion (particles and light), options menu and back, the end-of-map
  intermission (reached through `trigger_changelevel`) with the 3D view filling the whole canvas behind it. Hellwave
  (`hw_doom`): main menu, HUD (money, timer), buy menu with its blur and cleared on close. No "is not a function" or
  undefined-property errors in either. Not checked: pointer lock and mouse look (headless), a purchase in the buy
  menu, the New Game form's later pages, a before/after comparison of the intermission (judged against the canvas).
  Seen and not caused by this phase as far as can be told: Hellwave's profile page clips its CONTINUE button at the
  bottom right of a 960x600 canvas (the layout code only had a method renamed); not compared with `HEAD`.
- **Docs:** `code-style-guide.instructions.md` (the generator rule and the engine API rule), a "Naming" section in
  `docs/game-module-contract.md` (with the list of renames) and its `Effects` paragraph; `client-entities.md`,
  `color-shifts.md`, `sprites.md`, `skeletal-models.md`, `post-process-effects.md`, `menu-system.md` (also the
  renamed test file); JSDoc in `ClientEdict.ts`, `GameInterfaces.ts`, `ClientEntities.ts`, `Menu.ts`.
  `docs/browser-verification.md` names the engine's own `VID`, not the API, and is unchanged.
- **Left open:** the Hellwave CONTINUE clipping above (check against `HEAD` before treating it as a bug); id1's
  `HUD.ts` imports `cvarFlags` from `@/shared/Defs.ts` instead of id1's `Defs.ts` (older, untouched).

## What actually shipped in Phase 2 (2026-12-20)

- **Shipped** (committed on `engine-structure`: id1 `e866864`, Hellwave `e2d2807`, the engine's commit
  "Engine: the server API's new names" with the id1 pointer):
  - [CommonEngineAPI.ts](../source/engine/common/CommonEngineAPI.ts): abstract; `_cvarRealmFlag` (abstract) and
    `_console` (the engine's `Con` by default) are the realm's parts. `RegisterCvar` adds the realm's flag, the four
    console prints go to `_console`.
  - [ServerEngineAPI.ts](../source/engine/server/ServerEngineAPI.ts) `extends CommonEngineAPI` (`super(edition)`,
    `_cvarRealmFlag = Cvar.FLAG.SERVER`, `_console` is `sv.con`); its copies of `registered`, `gameFlavors`,
    `AppendConsoleText`, the cvar methods, the prints and `ParseQC` are gone. `IterateByFieldAndValue`,
    `IterateByFilter`, `IterateClients` (JSDoc: lazy, sees changes; collect with `Array.from` for a fixed list),
    `FindByFieldAndValue(field, value, after)` without `@deprecated`, `maxPlayers` (with JSDoc). `TracelineLegacy`,
    `DetermineWorldContents`, `DeterminePointContents` removed.
  - [ClientEngineAPI.ts](../source/engine/client/ClientEngineAPI.ts): its `RegisterCvar` override replaced by
    `_cvarRealmFlag = Cvar.FLAG.CLIENT`.
  - Engine call site: `Navigation.ts` (`IterateByFieldAndValue`).
  - id1: `BaseEntity` (`findNextEntityByFieldAndValue` passes the last entity's edict, `findAllEntitiesByFieldAndValue`
    walks `IterateByFieldAndValue`), `GameAPI.ts`, `Subs.ts`, `Weapons.ts` and `monster/Zombie.ts`
    (`DetermineStaticWorldContents`), and the test doubles. Hellwave: `GameManager.ts`, `entity/Zones.ts`
    (`maxPlayers`) and its test doubles.
- **Deviations:** the contents aliases were not in the plan; asked and removed (see "Decisions"). `CommonEngineAPI`
  became abstract with two protected realm members (decision 9) rather than the server overriding `RegisterCvar` and
  the prints, so the common members have one body.
- **Tests:** `test/common/server-engine-api.test.ts`: `FindByFieldAndValue` walks a QuakeC find chain (each match after
  the one before, a free edict left out, then `null`) and finds the world from the start; `IterateByFieldAndValue` sees
  a match spawned during the walk (the laziness its JSDoc promises). Its existing `RegisterCvar` (server flag) and
  console tests now run through `CommonEngineAPI` and pass. `test/common/game-apis.test.ts`: the client's
  `RegisterCvar` flags the variable `CLIENT`, not `SERVER` (its override is gone). Renames in the engine's and games'
  test doubles. Last runs: `npm test` 3980 pass, 0 fail; `npm run typecheck` 0 errors (engine, both games); ESLint
  clean on every changed file.
- **Verification:** browser pass on software GL (SwiftShader), 2026-12-20. id1 `lq_e1m1`: map loads, the player spawns
  (spawn spot through `FindByFieldAndValue`), weapons fire (impulse 5 and 7), a `trigger_once` opens its target door
  (edict 175 moving; `Subs.ts` through `IterateByFieldAndValue`), `changelevel lq_e1m2` loads the next map. Hellwave
  `hw_doom`: the game runs 30 s, the HUD's timer and counters tick (`GameManager` walks `IterateClients` and
  `IterateByFilter` every frame). No "is not a function", undefined-property or old-name errors in either console. Not
  checked: a `trigger_changelevel` touched (the console command was used) and the intermission screen after it,
  `killtarget` and a weapon fired in water (the contents checks ran only on dry land), multiplayer and the dedicated
  server. Linked doors are paired at map load through the find chain, which loaded without error, but no linked pair
  was opened.
- **Docs:** `docs/game-module-contract.md` (the server renames in "Naming", both APIs built on `CommonEngineAPI`),
  `docs/traceline.md` (one contents name on both APIs, the alias list gone). JSDoc of every changed member. id1's
  `game-logic-conventions.instructions.md` names `FindByFieldAndValue`, which keeps its name.
- **Left open:** nothing of Phase 2. `ServerEngineAPI.Navigate` stays `@deprecated` for `NavigateAsync` (not this
  plan's). The Phase 1 items (Hellwave's CONTINUE clipping, id1 `HUD.ts`'s `cvarFlags` import) are unchanged.

## What actually shipped in Phase 3 (2026-12-20)

- **Shipped** (committed on `engine-structure`: id1 `9eabf21`, Hellwave `f795497`, the engine's commit "Engine: its
  own generators say they are ones" with the id1 pointer):
  - Engine generators, rule D: `ClientEntities.iterateEntities`, `iterateVisibleEntities` (were `getEntities`,
    `getVisibleEntities`); `BrushModel.iterateFaces`, `Brush.iterateSides` (`facesIter`, `sidesIter`, `BSP.ts`);
    `EnvProbeWorld.iterateLeafFaces` and `BrushEnvProbeWorld`'s (`leafFaces`); `Octree.iterateInAABB`,
    `OctreeNode.iterateInAABB`, `iterateInSphere` (`queryAABB`, `querySphere`, `source/shared/Octree.ts`);
    `TriangleSpatialIndex.iterateInAABB`, `iterateAll` and the adapters' `#iterateAllTriangles` (`CollisionStates.ts`);
    `ServerMessages.iterateEdictsInPVS` (`traversePVS`); `svs.iterateSpawnedClients` (`Server.ts`);
    `Navigation.#iterateNodesInRadius` (`#findNearestNodes`: it yields every node in the radius, not the nearest);
    `COM.IterateEntityLump` (`ParseEntityLump`) and `Cvar.IterateMatching` (`Cvar.Filter`), PascalCase as their
    facades' other methods. `EnvProbeVariantCache.values()` keeps its name (iterator protocol).
  - `ClientDlight` is `ClientDynamicLight` (left by Phase 1).
  - id1: `BaseEntity.iterateAllEntitiesByFieldAndValue` and its callers (`Player`, `Boss`, `scripting/Tools`, Hellwave's
    `BossMonsters` and `Zones`); `Registry.iterateAll()`, `ClientEdictHandlerRegistry.iterateAll()` (were `getAll()`,
    and Hellwave's `GameAPI` calls the former). Hellwave: `Zones.ts`'s four private ones
    (`#iterateConnectedLights`, `#iterateConnectedShutters`, `#iteratePlayerSpawnzones`, `#iteratePlayers`).
  - Every renamed generator has a JSDoc that says it is lazy; the ones without a JSDoc (`iterateSides`, `iterateFaces`,
    `iterateLeafFaces`, `iterateEdictsInPVS`, `Cvar.IterateMatching`, the registries) got one, Octree's untyped
    `@param`/`@returns` lines were rewritten.
- **Deviations:**
  - Methods that return an iterator without being generators fall under the rule too (`get*` returns an array):
    `TriangleCollisionAdapter.getCandidateTriangleIndices` and the trace's are `iterateCandidateTriangleIndices`, the
    two id1 registries' `getAll()` is `iterateAll()`. Not in the plan's list.
  - id1's `EntityIndex.findAllEntitiesByFieldAndValue` (an unused work-in-progress index) returns an array, so it is
    `getEntitiesByFieldAndValue` under the rule, which also keeps it apart from `BaseEntity`'s generator.
  - `Cvar.Filter` and `COM.ParseEntityLump` were in Context's list without names; they took `IterateMatching` and
    `IterateEntityLump`. The style guide's generator line now says `Iterate` holds wherever methods are PascalCase
    (static facades as well as the engine APIs) and for a method that returns an iterator.
  - Older plans that name the old identifiers (`plan-file-sync.md`, `teleport-destination-selection.md`,
    `footstep-sounds.md`, ...) are records of their time and were left as written.
  - **The rule is linted** (asked by the developer after the phase): `quakeshack/iterate-prefix` in
    [eslint.rules.mjs](../eslint.rules.mjs), on as an error for all JavaScript and TypeScript in `eslint.config.mjs`.
    It reports a generator (declaration, method, object member, named expression, or a variable holding an anonymous
    one) and a function, method, abstract method or interface method signature whose return type names an iterator
    type (`Generator`, `IterableIterator`, `MapIterator`, ...; not `Iterable`, which an array satisfies), unless the
    name starts with `iterate`/`Iterate` (after an optional `_`, at a camelCase word boundary). Computed keys
    (`[Symbol.iterator]`), getters, setters and the protocol's `values`, `keys`, `entries` are exempt; not fixable.
    Run over engine, both games, tests and scripts, it found one more: `replay` in
    `scripts/renderer-capture/motion.mjs`, now `iterateReplayedFrames`. The plugin's import in `eslint.config.mjs` is
    `quakeshackRules` (was `controlStatementBlocks`), the Dockerfile's comment on copying `eslint.rules.mjs` names
    both rules.
- **Tests:** `test/eslint/iterate-prefix.test.ts` (RuleTester with the TypeScript parser): the old names this phase
  renamed are reported (generator, static, private, async, anonymous in a variable, `getAll(): IterableIterator`, an
  interface signature, an abstract method, `iterated`), and what the rule must leave alone is not (the protocol names,
  `[Symbol.iterator]`, an array or `Iterable` return, a getter). Otherwise a pure rename, which the compiler checks.
  The test doubles and calls in the engine's tests (`queryAABB` mocks in `collision-regressions` and
  `server-collision`, `Cvar.Filter` in `savegame`, `facesIter` in `brush-model-renderer`, ...) and in both games'
  tests follow the new names. Last runs: `npm test` 4009 pass, 0 fail; `npm run typecheck` 0 errors (engine, both games);
  ESLint clean on every changed file.
- **Verification:** no browser pass (none planned: no contract change, no behavior change).
- **Docs:** `code-style-guide.instructions.md` (the generator line, above, naming the lint rule);
  `docs/game-module-contract.md`'s generator line names the rule too. No `docs/` page named an internal
  generator by its old name (checked: only `scripts/measure-probe-influence.mts` and `scripts/simulate-monster-chase.mts`
  did, both updated). JSDoc as above.
- **Left open:** nothing of this plan. The Phase 1 items (Hellwave's CONTINUE clipping, id1 `HUD.ts`'s `cvarFlags`
  import) are unchanged.

## Open questions

None open. Q1 to Q4 were answered 2026-12-20, each with its option (a) (see "Decisions"); the options as they were
put:

1. **Method casing on the engine APIs.** (a) PascalCase methods, camelCase properties, everywhere on both APIs
   (*recommended*: what the server API and most of the client API do; renames 13 methods in `Key`, `View`, `Effects`,
   `PostProcess`). (b) camelCase methods everywhere (the convention of the engine's newer classes; renames about 100
   members and touches nearly every game file).
2. **What replaces `CL`, `SV`, `VID`, `SCR`.** (a) Topic namespaces `View`, `Screen`, `Time`, `Session` as in B
   (*recommended*: matches the newer layer, `View` exists). (b) Flat properties on the API (`engine.localTime`,
   `engine.viewAngles`). (c) The same four groups spelled out (`Client`, `Server`, `Video`, `Screen`): least churn, but
   `Client` on the client API says nothing.
3. **How a generator says it is one.** (a) An `Iterate` prefix (*recommended*). (b) An `Iter` suffix, as `BSP.ts` and
   the `.plan` have it (an abbreviation, against the style guide). (c) No naming rule: the return type says it.
4. **How far the rule reaches.** (a) Both engine APIs, `ServerEngineAPI extends CommonEngineAPI`, and the engine's and
   games' own generators in a third phase (*recommended*: about 15 internal names, mechanical, and the rule is then
   true everywhere). (b) Both engine APIs and E, internal generators when touched. (c) The client API only, as the item
   is titled, plus the rule for the server's five generators.

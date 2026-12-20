# Engine structure cleanup: the mechanical items of G1

## Status

Planned 2026-12-19. All seven phases done 2026-12-20. Part of G1 in [plan-file-sync.md](plan-file-sync.md), the
"Mechanical cleanup" group: one phase per item, in the order of G1.

- **Branch:** `engine-structure`, shared by all of G1 (decided 2026-12-12: one branch for G1, not
  one per plan). No game repo is touched by any phase here.
- **Phase 7 added 2026-12-19** (decided with the developer, game-entity-contract.md decision 7): the
  dead id1 leftovers that plan's search found in the engine.
- **Done:** Phase 1 (console warnings and errors), Phase 2 (errors with a class), Phase 3 (magic numbers),
  Phase 4 (`writeEntitiesToClient`), Phase 5 (TODO/FIXME sweep), Phase 6 (`// CR:` comments) and Phase 7 (dead id1
  leftovers), 2026-12-20; see their logs below. Phases 1 to 6 are committed on `engine-structure` (Phase 5: `c3c410dd`,
  Phase 6: `3d44eab9`); Phase 7 is uncommitted in the working tree until the developer confirms.
- **Next:** nothing left in this plan. The PR from `engine-structure` to `main`, or the next G1 plan first, as the
  developer decides (the branch holds all of G1, decided 2026-12-12).
- Every place listed below was counted from the source at `39dcb34c` (2026-12-19). A phase checks
  its list against the tree before starting (`grep` lines are given) and notes what moved.

## Context

The old `.plan` and `deprecated-todo-triage.md` were audited against the code
([plan-file-sync.md](plan-file-sync.md), sections C, D and G1). Six of the open items are
mechanical: no design forks beyond small ones listed per phase, no change to the game contract.
A seventh, the dead id1 leftovers, came from the search of game-entity-contract.md.
They were broken out into this plan; the items with real design decisions each get a plan of
their own ([game-entity-contract.md](game-entity-contract.md) first).

Fixed on the branch before this plan (not part of it): the dedicated server's `COM.WriteFile` and
`len` (`d236b66c`), the cheat gate on `eb_topics`/`eb_publish` (`7553df78`), and the end of a demo
(`39dcb34c`). Those removed three of the TODO/FIXME comments the audit counted (53 → 50).

## Goals

1. Warnings and errors printed to the engine console also reach the platform's own channel for
   them (`console.warn`/`console.error`, stderr on a dedicated server).
2. No bare `throw new Error` in engine and shared code without a reason; every thrown error says
   through its class whether the engine recovers from it.
3. No character or key codes compared as bare numbers.
4. `writeEntitiesToClient` has a linear free pass and a warning that names the method it is in.
5. Every TODO/FIXME left in engine and shared code is true, and every one that names a feature
   is tracked in a plan.
6. The `// CR:` port comments that remain explain a deviation from Quake.
7. No id1 data in the engine that nothing reads.

## Non-goals (this pass)

- The 182 `Con.Print*` call sites stay as they are; only where warnings and errors go changes.
- Choosing what `writeEntitiesToClient` writes first when the packet is full (G1 design item 8),
  and its per-entity allocations (`new ServerEntityState` per entity per client per frame): a
  performance change needs a measurement first (CLAUDE.md).
- Any TODO whose subject is a G1 design item: those stay until their plan resolves them.
- The static client classes and `null` vs `undefined` (excluded from G1).

## Design

### A. Console warnings and errors (Phase 1)

Where it is today:

- `Console.PrintWarning` and `Console.PrintError` ([Console.ts:161-179](../source/engine/common/Console.ts#L161-L179))
  only color the line; the TODOs at lines 167 and 177 ask for `console.warn` and `console.error`.
- Every finished line goes out as `console.print-line` with the line alone
  ([Console.ts:135](../source/engine/common/Console.ts#L135), typed in `EngineEvents.ts:92`,
  documented in `docs/events.md:57`). The browser prints it with `console.info`
  ([client/Sys.ts:333-337](../source/engine/client/Sys.ts#L333-L337)), the dedicated server with
  `stdout.write` ([server/Sys.ts:111](../source/engine/server/Sys.ts#L111)). Workers print through
  a delegate with one method per severity (`Console.useDelegate`: the server worker's
  `ServerWorkerConsole`, [createServerWorker.ts:63](../source/engine/bootstrap/createServerWorker.ts#L63);
  the other workers' `WorkerConsole`, [WorkerFramework.ts:88](../source/engine/common/WorkerFramework.ts#L88)),
  so a warning from a worker should arrive on the page as a warning; check that it does.

What to do: the severity has to reach the place that writes to the platform. Two ways; the phase
asks the developer (it changes an event):

1. **Recommended:** `console.print-line` gets a second argument, the severity (`'info' | 'warning' |
   'error'`, or the existing color as a fallback). The browser picks `console.info`/`warn`/`error`,
   the dedicated server stdout or stderr. One event, every realm. Follow `event-bus-docs-sync`.
2. `PrintWarning`/`PrintError` call `console.warn`/`console.error` themselves. Simpler, but the
   browser then prints each warning twice (once more through `console.print-line` as info), and
   the dedicated server never reaches stderr.

A line can be split over several `Print` calls; the severity is that of the call that ends the
line.

### B. Errors with a class (Phase 2)

What decides behavior: `Host.HandleCrash` ([Host.ts:271](../source/engine/common/Host.ts#L271)) and
`ServerWorkerRuntime` (lines 184 and 259) recover from a `HostError` and crash on anything else.
Nothing else in engine or shared code dispatches on an error class. So a plain `Error` that
becomes a `SysError` (or `ResourceError`, `NotImplementedError`, both subclasses) behaves the same;
one that becomes a `HostError` now recovers instead of crashing, which is a behavior change the
phase log must name. A new class is added to `Errors.ts` only where it says something a caller or
a reader needs (for example a shader compile error).

The 38 `throw new Error(` in engine and shared, grouped (`grep -rn "throw new Error(" source/engine source/shared`):

| Group | Places | Suggested |
| :-- | :-- | :-- |
| Deliberate, keep | [Host.ts:327](../source/engine/common/Host.ts#L327) (`fatalerror` must crash, not recover), [DummyWorker.ts:28](../source/engine/server/DummyWorker.ts#L28) (test error) | keep, with a comment saying why |
| Recursion guard | [Host.ts:131](../source/engine/common/Host.ts#L131) (`Host.Error` entered again) | `SysError` |
| Missing platform pieces at startup | [Sys.ts:296](../source/engine/client/Sys.ts#L296), [VID.ts:56](../source/engine/client/VID.ts#L56), [VID.ts:64](../source/engine/client/VID.ts#L64), [Draw.ts:91](../source/engine/client/Draw.ts#L91), [GL.ts:510](../source/engine/client/GL.ts#L510), [GL.ts:512](../source/engine/client/GL.ts#L512), [W.ts:41](../source/engine/common/W.ts#L41), [BrowserImagePixels.ts:51](../source/engine/client/renderer/sprite/BrowserImagePixels.ts#L51), [WebCodecsSpriteDecoder.ts:23](../source/engine/client/renderer/sprite/WebCodecsSpriteDecoder.ts#L23) | `SysError` |
| Shaders | [GL.ts:72](../source/engine/client/GL.ts#L72) (`requireValue`), [GL.ts:152](../source/engine/client/GL.ts#L152), [:161](../source/engine/client/GL.ts#L161), [:168](../source/engine/client/GL.ts#L168), [:183](../source/engine/client/GL.ts#L183), [:210](../source/engine/client/GL.ts#L210), [ShaderLibrary.ts:50](../source/engine/client/renderer/programs/ShaderLibrary.ts#L50), [ShaderPreprocessor.ts:113](../source/engine/client/renderer/programs/ShaderPreprocessor.ts#L113), [:124](../source/engine/client/renderer/programs/ShaderPreprocessor.ts#L124), [:128](../source/engine/client/renderer/programs/ShaderPreprocessor.ts#L128), [:134](../source/engine/client/renderer/programs/ShaderPreprocessor.ts#L134) | a new `ShaderError extends SysError`, or `SysError`; GL.ts:183 also concatenates strings |
| Game module loading | [GameModule.ts:46](../source/engine/common/GameModule.ts#L46), [:95](../source/engine/common/GameModule.ts#L95), [:122](../source/engine/common/GameModule.ts#L122), [ClientLifecycle.ts:56](../source/engine/client/ClientLifecycle.ts#L56) | `SysError`; GameModule.ts:56-83 already throw `TypeError` for a malformed module, leave those |
| Content | [Tools.ts:26](../source/engine/client/Tools.ts#L26) (wad entry), [SpriteAssets.ts:88](../source/engine/client/renderer/sprite/SpriteAssets.ts#L88) (not a sprite) | `CorruptedResourceError` |
| Writing a file | [Navigation.ts:895](../source/engine/server/Navigation.ts#L895) | `SysError`, or a `ResourceError`; check what its caller expects |
| Developer tools | [Tools.ts:67](../source/engine/client/Tools.ts#L67), [:81](../source/engine/client/Tools.ts#L81) (popup blocked) | `SysError` or keep; they only run from a console command |
| Network and protocol | [ClientServerCommandHandlers.ts:492](../source/engine/client/ClientServerCommandHandlers.ts#L492) (bad temp entity type), [MSG.ts:31](../source/engine/network/MSG.ts#L31) (no deserializer), [SessionDiscovery.ts:120](../source/engine/client/menu/SessionDiscovery.ts#L120) (no signaling URL) | `ClientServerCommandHandlers.ts` raises its 17 other parse errors as `HostError`: making line 492 one too means a bad temp entity drops the connection instead of crashing the page (a behavior change, ask). `MSG.ts:31` is a programming error: `SysError`. `SessionDiscovery.ts:120`: check its caller |
| Abstract method | [PostProcessEffect.ts:89](../source/engine/client/renderer/postprocess/PostProcessEffect.ts#L89) | `NotImplementedError` (code style rule) |
| Internal state | [Lightmaps.ts:343](../source/engine/client/renderer/lighting/Lightmaps.ts#L343) (lightmap atlas full), [Sound.ts:852](../source/engine/client/Sound.ts#L852) (sound graph not initialized) | `SysError` |

The two legacy `Host.Error` calls G1 names:

- [Host.ts:273](../source/engine/common/Host.ts#L273): `HandleCrash` turns a thrown `HostError` into
  `Host.Error(message)`. This is the recovery path itself, so "the call goes" means folding
  `Host.Error` into `HandleCrash` (or renaming it to what it does: report and recover), not
  removing the behavior.
- [createBrowserClient.ts:147](../source/engine/bootstrap/createBrowserClient.ts#L147): the
  server worker's `onError` calls `Host.Error(message)` directly. It could become
  `Host.HandleCrash(new HostError(message))`, the same path as everything else.

Decide both with the developer in the phase; `Host.Error` is also named in JSDoc
(`GameInterfaces.ts:143`, `HostAlertEvent`) and in `docs/events.md` (the `host.alert` row).

### C. Magic numbers (Phase 3)

Bare character codes (`grep -rnE "charCodeAt\(.*\) *(===|!==|<=|>=) *[0-9]" source/engine source/shared`
and the byte comparisons next to them). Of the 37 `charCodeAt` in engine and shared, these compare
to a bare number:

| Place | Code | Means |
| :-- | :-- | :-- |
| [Cmd.ts:284](../source/engine/common/Cmd.ts#L284), [:289](../source/engine/common/Cmd.ts#L289) | `character > 32 \|\| character === 10`, `=== 10` | space, line feed |
| [Edict.ts:406](../source/engine/server/Edict.ts#L406), [:436](../source/engine/server/Edict.ts#L436) | `=== 125` | `}` |
| [Console.ts:130](../source/engine/common/Console.ts#L130) | `=== 10` | line feed |
| [Console.ts:112-120](../source/engine/common/Console.ts#L112-L120) | `<= 3`, `case 1`, `case 2`, `case 3` | legacy color codes at the start of a message (Quake's 1 and 2, QuakeShack's 3): name them |
| [ServerHost.ts:916](../source/engine/server/ServerHost.ts#L916), [:925](../source/engine/server/ServerHost.ts#L925) | `!== 32` | space |
| [ClientDemos.ts:163](../source/engine/client/ClientDemos.ts#L163), [:167](../source/engine/client/ClientDemos.ts#L167), [:170](../source/engine/client/ClientDemos.ts#L170) | `=== 10`, `=== 45`, `- 48` | line feed, `-`, `0` (bytes of the demo header, not `charCodeAt`) |
| [LightStyles.ts:80](../source/engine/client/renderer/lighting/LightStyles.ts#L80), [:81](../source/engine/client/renderer/lighting/LightStyles.ts#L81), [:105](../source/engine/client/renderer/lighting/LightStyles.ts#L105) | `- 97` | `a` |
| [MSG.ts:199](../source/engine/network/MSG.ts#L199) | `byte >= 32 && byte <= 126` | printable ASCII (a hex dump); fine to name or leave |

[Com.ts:148-151](../source/engine/common/Com.ts#L148-L151) already names four codes as locals
(`CHAR_SPACE`, `CHAR_QUOTE`, `CHAR_LINE_FEED`, `CHAR_SLASH`). One shared set of names (a
`const enum` in `source/shared/`, its consumers are all TypeScript) replaces those locals and the
numbers above. The rest of the 37 are byte encoding (`MSG.ts:180`, `Q.ts:36`, `ApngSpriteDecoder.ts:188`,
`ClientDemos.ts:225`), key and character tables written with literals (`Key.ts`,
`MenuItem.ts:734-735`, `'a'.charCodeAt(0)` style) or drawing (`Draw.ts`): leave them.

Keys:

- [MenuItem.ts:889](../source/engine/client/menu/MenuItem.ts#L889): `key !== 96 as K` with
  `// FIXME: what’s 96?`. 96 is the backquote, the console key: binding capture must not take it.
  Add `K.BACKQUOTE = 96` and use it.
- [Keys.ts:8-10](../source/shared/Keys.ts#L8-L10): `// TODO: 96`, `// TODO: 110`, `// TODO: 121`.
  110 and 121 are `n` and `y`; no engine or game code compares a key to them (checked in both
  games), so only 96 gets a name, and the three TODOs go. Check that `K` stays a plain `enum`
  (games read it at runtime).

### D. `writeEntitiesToClient` (Phase 4)

[ServerMessages.ts:715-798](../source/engine/server/ServerMessages.ts#L715-L798):

- `const visedicts = [];` (line 726) collects the numbers written in the PVS pass, and the free
  pass over every edict (lines 780-793) asks `visedicts.includes(ent.num)` for each: quadratic in
  the number of edicts. A `Set<number>` makes it linear. Keep it per call (or a reused instance
  cleared with `.clear()`; the method runs per client per frame).
- The overflow warning (line 730) still says `SV.WriteEntitiesToClient`; name the method it is in
  (`ServerMessages.writeEntitiesToClient`).
- While there: `ent`/`cl` abbreviations in this method (code style), and the implicit `any[]` of
  `visedicts` goes away with the `Set`.
- Behavior to keep: after an overflow `break`, the entities the PVS pass did not reach get a free
  delta in the second pass, so they vanish on the client for that frame. That is G1 design item 8,
  not this phase; do not change it here, but write down in the phase log that it was seen.

### E. TODO/FIXME sweep (Phase 5)

50 TODO/FIXME in engine and shared (`grep -rnE "\b(TODO|FIXME)\b" source/engine source/shared --include='*.ts'`;
none in shaders). For each: delete it when it is stale (the code already does it, or it no
longer applies), keep it when it says something true about the code next to it, move it into a
plan when it names a feature (and leave a short pointer to the plan in the code only if the
place matters). Phases 1 to 4 resolve the ones marked so; the ones marked with a design item stay
until that plan resolves them.

| Place | Says | Note |
| :-- | :-- | :-- |
| [ClientMessages.ts:81](../source/engine/client/ClientMessages.ts#L81) | stateTime, parsecounttime | check |
| [ClientEngineAPI.ts:679](../source/engine/client/ClientEngineAPI.ts#L679) | rename `time` to `localtime` | G1 design 2 (client API names), stays |
| [MenuItem.ts:889](../source/engine/client/menu/MenuItem.ts#L889) | what's 96? | Phase 3 |
| [ClientServerCommandHandlers.ts:625](../source/engine/client/ClientServerCommandHandlers.ts#L625) | optimize this | vague: delete or say what |
| [ClientServerCommandHandlers.ts:736](../source/engine/client/ClientServerCommandHandlers.ts#L736) | better system for `\x03` prints | ties to Phase 3's color code names |
| [ClientState.ts:206](../source/engine/client/ClientState.ts#L206) | rename `viewent` to `viewmodel` | rename or delete |
| [MeshModelRenderer.ts:320](../source/engine/client/renderer/models/MeshModelRenderer.ts#L320) | texture loading for PNG, JPG | check whether mesh models load them by now |
| [CL.ts:286](../source/engine/client/CL.ts#L286) | `CL.Draw` into `M`? | check |
| [CL.ts:296](../source/engine/client/CL.ts#L296) | use the loading graphic | keep or plan |
| [CL.ts:393](../source/engine/client/CL.ts#L393) | `AppendChatMessage`: "Client" | vague |
| [ClientEntities.ts:214](../source/engine/client/ClientEntities.ts#L214) | `ClientEdict` extends `Protocol.EntityState` | check against client-entity-architecture.md |
| [ClientEntities.ts:1247](../source/engine/client/ClientEntities.ts#L1247) | rework | vague |
| [ClientEntities.ts:1283](../source/engine/client/ClientEntities.ts#L1283) | beam colors behind a feature flag | keep or plan |
| [ClientEntities.ts:1612](../source/engine/client/ClientEntities.ts#L1612) | `#emitProjectiles`: implement | G1 design 9 (dead ends), stays |
| [ClientHost.ts:892](../source/engine/client/ClientHost.ts#L892) | reimplement `reconnect` | plan or keep |
| [Particles.ts:347](../source/engine/client/renderer/effects/Particles.ts#L347) | Particle class | plan-file-sync G2 (particles on the sprite path) |
| [AliasModelRenderer.ts:355](../source/engine/client/renderer/models/AliasModelRenderer.ts#L355) | `prepareModel` not implemented | a `DPrint`, not a comment; check whether it still prints |
| [Host.ts:270](../source/engine/common/Host.ts#L270) | `Sys.Init` can handle a crash now | check, probably stale |
| [RendererCvars.ts:181](../source/engine/client/renderer/resources/RendererCvars.ts#L181) | fog cvars as cheats | keep (says why) or fog plan (G2) |
| [FirstPersonView.ts:122](../source/engine/client/view/FirstPersonView.ts#L122) | `CalcRefdef`: "Client" | vague |
| [W.ts:172](../source/engine/common/W.ts#L172), [:256](../source/engine/common/W.ts#L256) | lump types | keep or plan |
| [Com.ts:282](../source/engine/common/Com.ts#L282) | `CheckRegistered`: patch out or flag | ask |
| [Com.ts:324](../source/engine/common/Com.ts#L324) | `cmdline` string, then a Cvar | check |
| [ServerArea.ts:234](../source/engine/server/physics/ServerArea.ts#L234) | `FL_ITEM` as a game feature flag | game entity contract, stays |
| [Mod.ts:36](../source/engine/common/Mod.ts#L36) | remove the model class re-exports | count the importers, then do it or keep |
| [Edict.ts:22](../source/engine/server/Edict.ts#L22) | the `BaseEntity` interface | game entity contract, stays |
| [Console.ts:167](../source/engine/common/Console.ts#L167), [:177](../source/engine/common/Console.ts#L177) | `console.warn`/`console.error` | Phase 1 |
| [Pmove.ts:861](../source/engine/common/Pmove.ts#L861), [:863](../source/engine/common/Pmove.ts#L863), [:1728](../source/engine/common/Pmove.ts#L1728) | view height "config" | `PmoveConfiguration` exists now: check |
| [Pmove.ts:991](../source/engine/common/Pmove.ts#L991) | enable via entities | check |
| [Cvar.ts:32](../source/engine/common/Cvar.ts#L32), [:121](../source/engine/common/Cvar.ts#L121), [:220](../source/engine/common/Cvar.ts#L220) | change hooks, `DEFERRED`, clamping | G1 design 4 (cvar system), stays |
| [Navigation.ts:400](../source/engine/server/Navigation.ts#L400) | graphs per entity type | check against monster-chase-navigation.md (links per size shipped) |
| [Keys.ts:8](../source/shared/Keys.ts#L8), [:9](../source/shared/Keys.ts#L9), [:10](../source/shared/Keys.ts#L10) | 96, 110, 121 | Phase 3 |
| [ServerHost.ts:356](../source/engine/server/ServerHost.ts#L356) | `status`: add loss | keep or plan |
| [ServerEngineAPI.ts:400](../source/engine/server/ServerEngineAPI.ts#L400) | turn it into yield | stale: `*FindAllByFieldAndValue` is the generator; delete |
| [ServerEngineAPI.ts:407](../source/engine/server/ServerEngineAPI.ts#L407) | maps for classname, target, targetname | G1 design 7 (entity index), stays |
| [ServerEngineAPI.ts:413](../source/engine/server/ServerEngineAPI.ts#L413), [:435](../source/engine/server/ServerEngineAPI.ts#L435) | `startEdictId` as an edict? | G1 design 2 (API names) |
| [ServerEngineAPI.ts:625](../source/engine/server/ServerEngineAPI.ts#L625) | "unhappy about this" (beam event, `@deprecated`) | G1 design 9, or delete with the method if nothing calls it |
| [ServerPhysics.ts:595](../source/engine/server/physics/ServerPhysics.ts#L595) | double check `waterlevel` | check against `Pmove`/`checkWater`, then delete or fix |
| [Server.ts:394](../source/engine/server/Server.ts#L394) | `dropClient` into `ServerClient` | keep or do |
| [Server.ts:429](../source/engine/server/Server.ts#L429) | consolidate into one message | check |
| [Defs.ts:95](../source/shared/Defs.ts#L95) | `moveTypes` name | G1 design 2, or rename (game-facing: both games) |

### F. `// CR:` port comments (Phase 6)

29 in engine and shared (`grep -rn "// CR:" source/engine source/shared`). Keep the ones that
explain a deviation from Quake or a non-obvious choice, rewrite the ones that do in a tone a
reader can use, drop the rest. Notes are first impressions for the phase to confirm.

| Place | Says | Note |
| :-- | :-- | :-- |
| [ClientServerCommandHandlers.ts:423](../source/engine/client/ClientServerCommandHandlers.ts#L423) | this model does not exist | check against ClientEntities.ts:914 |
| [ConsoleOverlay.ts:44](../source/engine/client/ConsoleOverlay.ts#L44) | `// Key.edit_line = '';` | commented-out code: delete |
| [EntityLighting.ts:29](../source/engine/client/renderer/lighting/EntityLighting.ts#L29) | boss in E1M7 pitch black | explains a deviation: keep, reword |
| [ShadowMap.ts:709](../source/engine/client/renderer/lighting/ShadowMap.ts#L709) | submodel skip commented out | check for commented-out code |
| [ClientEntities.ts:576](../source/engine/client/ClientEntities.ts#L576) | playing with fire | say what the risk is, or drop |
| [ClientEntities.ts:914](../source/engine/client/ClientEntities.ts#L914) | `progs/beam.mdl` does not exist in Quake | keep (game content the engine names: see game-entity-contract.md) |
| [GL.ts:1325](../source/engine/client/GL.ts#L1325), [:1327](../source/engine/client/GL.ts#L1327) | clear colors | plain comments, drop the prefix |
| [RendererCvars.ts:170](../source/engine/client/renderer/resources/RendererCvars.ts#L170) | gamma 1 is too dark | deviation: keep |
| [Host.ts:160](../source/engine/common/Host.ts#L160) | leftover from QuakeC VM times | check whether the cvar has readers; drop with it |
| [Fog.ts:35](../source/engine/client/renderer/scene/Fog.ts#L35) | from Ironwail's `Fog_SetupFrame` | attribution: keep |
| [Com.ts:292](../source/engine/common/Com.ts#L292) | fake `pop.lmp` | ties to the `CheckRegistered` TODO (Phase 5) |
| [Com.ts:337](../source/engine/common/Com.ts#L337) | palette loaded early | says why: keep without prefix |
| [BSP29Loader.ts:86](../source/engine/common/model/loaders/BSP29Loader.ts#L86) | submodels must be last | says why: keep without prefix |
| [BSP29Loader.ts:139](../source/engine/common/model/loaders/BSP29Loader.ts#L139), [:252](../source/engine/common/model/loaders/BSP29Loader.ts#L252) | sky texture hack | keep, or a TODO if it should go |
| [BSP29Loader.ts:282](../source/engine/common/model/loaders/BSP29Loader.ts#L282) | unique texture id | says why: keep without prefix |
| [BSP29Loader.ts:892](../source/engine/common/model/loaders/BSP29Loader.ts#L892) | temporarily disabled | say what and why, or delete the dead code |
| [Pmove.ts:544](../source/engine/common/Pmove.ts#L544) | crouch hull for BSP30 later | a TODO or drop |
| [EntityHulls.ts:38](../source/engine/common/collision/EntityHulls.ts#L38) | "don't ask" | say why, or drop |
| [ServerHost.ts:262](../source/engine/server/ServerHost.ts#L262), [:720](../source/engine/server/ServerHost.ts#L720), [:937](../source/engine/server/ServerHost.ts#L937) | changelevel, signon buffer, `give` | check each |
| [GameModule.ts:23](../source/engine/common/GameModule.ts#L23) | do not optimize this `import.meta.glob` | warns a reader: keep, reword |
| [Console.ts:111](../source/engine/common/Console.ts#L111) | legacy color codes | *Done in Phase 3: the comment went with the block* |

*Phase 6 found 24 of these 29: the two beam rows and `ServerHost.ts:937` (`give`) went with game-entity-contract.md Phases 4 and 5, `Console.ts:111` with Phase 3. Results in the Phase 6 log.*
| [ServerPhysics.ts:320](../source/engine/server/physics/ServerPhysics.ts#L320), [:677](../source/engine/server/physics/ServerPhysics.ts#L677) | why a move is skipped | deviations: keep without prefix |
| [ServerMessages.ts:637](../source/engine/server/ServerMessages.ts#L637) | QuakeC may not have alpha | stale (no QuakeC VM since 2026-04): reword |
| [server/Com.ts:97](../source/engine/server/Com.ts#L97) | sync `existsSync` | keep or drop |

### G. Dead id1 leftovers (Phase 7)

Found by the search of [game-entity-contract.md](game-entity-contract.md) ("Dead id1 leftovers"),
at `39dcb34c`, from reading. Deletions only. The phase first greps `source/engine`, `source/shared`,
`source/game/id1` and `source/game/hellwave` (checked out) for every name below, tests included, and
keeps anything that turns out to have a reader.

| Place | What | Note |
| :-- | :-- | :-- |
| [Def.ts:36-52](../source/engine/common/Def.ts#L36-L52) | `Def.stat` | only sizes `ClientState.stats`, which nothing fills |
| [Def.ts:57-120](../source/engine/common/Def.ts#L57-L120) | `Def.it`, `Def.rit`, `Def.hit` | no readers |
| [Defs.ts:228](../source/shared/Defs.ts#L228) | `clientStat` | no readers; game-facing file, so the games are grepped too |
| [ClientState.ts:189-213](../source/engine/client/ClientState.ts#L189-L213) | `stats`, `items`, `item_gettime`, `faceanimtime`, `completed_time`, `gametype` | written (`FirstPersonView.ts:93`; `ClientServerCommandHandlers.ts:974`, `:983`, `:993`), never read; the writes go too |
| [ServerMessages.ts:32-71](../source/engine/server/ServerMessages.ts#L32-L71) | `ServerMessageEntity`'s `ammo_*`, `armorvalue`, `currentammo`, `items`, `items2`, `weapon`, `weaponmodel` | declared, never read. *Done 2026-12-19 by game-entity-contract.md Phase 1: the shape is gone, `ServerEntity` does not have these members* |
| [Protocol.ts:51-56](../source/engine/network/Protocol.ts#L51-L56), [:68](../source/engine/network/Protocol.ts#L68), [:92-93](../source/engine/network/Protocol.ts#L92-L93) | `su.items`, `su.armor`, `su.weapon`, `svc.updatestat`, `svc.killedmonster`, `svc.foundsecret` | nothing outside `Protocol.ts` uses them. Deleting a protocol constant leaves its number unused: keep the numbering (no renumbering, no protocol version change) |

*Phase 7 deleted every row but the one game-entity-contract.md had already done, plus `su.weaponframe`; results in the Phase 7 log.*

## Phasing

Each phase is one session and one commit on `engine-structure`, with `npx eslint --fix` on what
it touched, `npm run typecheck` at zero and `npm test` passing.

1. **Console warnings and errors** (A). Ask the event question first.
2. **Errors with a class** (B). Ask about the `HostError` behavior changes and the two
   `Host.Error` calls first.
3. **Magic numbers** (C).
4. **`writeEntitiesToClient`** (D).
5. **TODO/FIXME sweep** (E), after 1 to 4 so their TODOs are already gone.
6. **`// CR:` comments** (F).
7. **Dead id1 leftovers** (G).

Phases 3, 4, 6 and 7 do not depend on each other; 5 comes after 1 to 4.

## Documentation

- Phase 1: `docs/events.md` (`console.print-line` row) and `EngineEvents.ts` if the event gets a
  severity (`event-bus-docs-sync`); `docs/console.md` if it describes where output goes.
- Phase 2: a short rule for which error class to throw, in
  `.github/instructions/code-style-guide.instructions.md` (it loads every session, so two lines at
  most) or in `docs/`; the `HostAlertEvent` JSDoc and `docs/events.md` if `Host.Error` is renamed.
- Phases 3 to 7: no docs affected. Phase 3 adds `K.BACKQUOTE`, a key games can read: JSDoc on it.

## Testing

- Phase 1: a test that a warning and an error reach the platform channel for them (a stubbed
  `console.warn`/`console.error` or the `console.print-line` arguments), and that an ordinary line
  does not. Browser: one look at the dev tools console during boot (ask before a run).
- Phase 2: a test for each site that moves to `HostError` (the error is recovered from, not a
  crash); existing tests that match on `Error` messages must still pass. No tests for pure class
  changes between `Error` and `SysError`.
- Phase 3: existing tests cover the parsers (`cmd.test.ts`, edict parsing, `Com.Parse`); add one
  that binding capture skips the console key if none exists.
- Phase 4: a test that an entity outside the PVS gets a free delta and one inside does not
  (check `test/server/server-attachments.test.ts`, the only test calling the method today).
- Phases 5 and 6: none (comments only, unless a TODO turns into a change).
- Phase 7: none (deletions of things nothing reads; `npm run typecheck` with Hellwave checked out
  is the check).

## Decisions

1. **Phase 1, 2026-12-20:** `console.print-line` carries a severity as its second argument
   (`ConsoleSeverity = 'info' | 'warning' | 'error'`, in `source/shared/EngineEvents.ts`), not direct
   `console.warn`/`error` calls. A line written by several calls takes the most serious of them, not the severity of
   the call that ends it (decided with the developer in the same question; this replaces the rule in Design A).
2. **Phase 2, 2026-12-20:** `Host.Error` is folded into `Host.HandleCrash`: it becomes the private `Host.#recoverFrom`,
   and the server worker's `onError` calls `Host.HandleCrash(new HostError(message))`. One public entry decides by class
   whether the engine recovers or crashes. The temp entity half of the question had gone: game-entity-contract.md Phase 4
   removed that throw.
3. **Phase 3, 2026-12-20:** the shared character codes are `export const enum CharacterCode` in
   `source/shared/CharacterCodes.ts`, only the codes a parser uses. The console's legacy color codes are a separate,
   file-local `const enum LegacyColorCode` in `Console.ts` (a console feature, not ASCII).
4. **Phase 5, 2026-12-20:** `ServerPhysics.checkWaterTransition` sets `WATERLEVEL_FEET` in a liquid, as Quake does
   (checked against FTEQW's `WPhys_CheckWaterTransition`), not `WATERLEVEL_WAIST`; the 2025-11-29 "server code
   cleanup" had turned Quake's `1.0` into WAIST by mistake. Out of a liquid it stays `WATERLEVEL_NONE` (Quake's
   `cont`, -1, compares the same everywhere).
5. **Phase 5, 2026-12-20:** the eye heights Pmove uses for the "head under water" check are `PmoveConfiguration`
   fields (`viewHeight = 22`, `duckedViewHeight = -2`, inherited unchanged by the Quake 2 subclass), not constants.
6. **Phase 5, 2026-12-20:** TODOs that name a feature and had no plan are listed in
   [plan-file-sync.md](plan-file-sync.md) G2, "Features named by TODOs in the code"; the comment stays in the code
   where its place matters.
7. **Phase 6, 2026-12-20:** the BSP29 loader's automatic door portals, disabled since they were written and left as
   pseudo-code by game-entity-contract.md, are deleted, not documented; only a `portal` key makes a portal in a BSP29
   or BSP2 map. Tracked in plan-file-sync.md G2.
8. **Phase 6, 2026-12-20:** the read-only `dedicated` cvar goes (no reader in the engine, either game, the tests or the
   master server), with `Host.dedicated` and `Host.InitLocal`'s `dedicated` parameter.

## Open questions

1. *(Phase 1: decided, see Decisions 1.)*
2. *(Phase 2: decided, see Decisions 2.)*
3. *(Phase 3: decided, see Decisions 3.)*

## Phase log

### What actually shipped in Phase 1 (2026-12-20)

- **Shipped** (committed on `engine-structure`):
  - `source/shared/EngineEvents.ts`: `ConsoleSeverity` type; `console.print-line` is `[line, severity]`.
  - `source/engine/common/Console.ts`: `Print` and the new private `#print(msg, color, severity)`; `PrintWarning` and
    `PrintError` go through `#print` with `'warning'`/`'error'`. `ConsoleLine` has a `severity`, raised to the most
    serious call that writes to the line (`SEVERITY_RANK`), published with the line. The two TODOs (old lines 167 and
    177) are gone. `Print`'s signature is unchanged.
  - `source/engine/client/Sys.ts`: the subscriber prints through `Sys.#printToDevTools` (`console.info`/`warn`/`error`);
    `Sys.Print` publishes `'info'`.
  - `source/engine/server/Sys.ts`: `info` to stdout, `warning` and `error` to stderr.
  - Workers: nothing to change. Worker output arrives on the page through `con.PrintWarning`/`PrintError` already
    (`WorkerManager.ts:105-110`, `WorkerServerController.ts:418-421`), checked by reading.
- **Deviations:** the line takes the most serious severity of its calls (Decisions 1), not that of the call ending it.
- **Tests:** `test/common/console.test.ts`, `describe('console.print-line')`: each `Print*` method's severity, a line
  built from several calls (error in the middle, warning at the start), and that a severity does not carry over to the
  next line. ESLint clean on every touched file, `npm run typecheck` zero, `npm test` 3936/3936 passing.
- **Verification:**
  - Browser (one headless Chromium run, development build): boot lines arrive as `info`, `reset nosuchcvar_xyz` and
    `exec doesnotexist.cfg` print their `Con.PrintWarning` line as `warning`, each line once. **Not seen:** a
    `Con.PrintError` line as `console.error`; nothing printed one in that run (same `switch`, untested in a browser).
  - **Production browser builds strip every `console.*` call** (`vite.config.mjs:56`, `:93`), so the dev tools channel
    only exists in development builds. Written into `docs/console.md` and the `docs/events.md` row.
  - Dedicated server (the dev build, started with `+exec doesnotexist.cfg +reset nosuchcvar_xyz`): stderr got exactly
    the two warnings, stdout everything else.
- **Docs:** `docs/events.md` (`console.print-line` row: arguments and where it goes), `docs/console.md` (one
  paragraph under "Text buffer and overlay").
- **Left open:**
  - The legacy color code block in `Console.#print` (Phase 3 names its codes) also reassigns its `msg` parameter, has
    no `default: break;`, and `lineColor.set(...)` changes the caller's `Vector` when a color and a code `1`/`2` come
    together. Phase 3 tidies that block while it is there.
  - The HTML `#console` list in `client/Sys.ts` shows every line the same; giving warning lines a class was not asked.

### What actually shipped in Phase 2 (2026-12-20)

- **Shipped** (committed on `engine-structure`, `27e64ff3`):
  - `source/engine/common/Errors.ts`: new `ShaderError extends SysError` (a shader that does not preprocess, compile or
    link).
  - `source/engine/common/Host.ts`: `Host.Error` is gone, `HandleCrash` has JSDoc and hands a `HostError` to the private
    `#recoverFrom`, anything else to the private `#crash` (the old crash body). `Host.inerror` became the private
    `#recovering`. Two fixes on the way: a recovery that throws (`recoverFromError`) now crashes through `#crash`
    instead of throwing out of `HandleCrash`, and the flag is reset in a `finally`, so the next `HostError` is
    recovered from again (before, it stayed set and every later `HostError` threw "recursively entered"). A `HostError`
    reported while one is being recovered from crashes with a `SysError`.
  - `source/engine/bootstrap/createBrowserClient.ts`: the server worker's `onError` calls
    `Host.HandleCrash(new HostError(message))`.
  - The 37 bare throws (one fewer than counted: game-entity-contract.md Phase 4 removed the temp entity one), each with
    its message unchanged unless noted:
    - `SysError`: `VID.ts` (2), `Sys.ts`, `Draw.ts`, `GL.ts` (`requireValue`, sources unavailable, unknown attribute
      type, WebGL2 init twice), `W.ts`, `BrowserImagePixels.ts`, `WebCodecsSpriteDecoder.ts` (its caller tries the next
      decoder), `ShaderLibrary.ts`, `GameModule.ts` (3), `ClientLifecycle.ts`, `MSG.ts`, `SessionDiscovery.ts`,
      `Tools.ts` (both popups; an async console command, so `Cmd` prints the error), `Lightmaps.ts`, `Sound.ts`,
      `Navigation.ts` (writing the `.nav`; its one caller catches and prints).
    - `ShaderError`: `GL.ts` (compile twice, link; the link message is a template literal now),
      `ShaderPreprocessor.ts` (4).
    - `CorruptedResourceError`: `SpriteAssets.ts` (a file that is no sprite: message now "`<file>` is corrupted: not a
      sprite (...)", `@throws` updated), `Tools.ts` (a wad entry that does not decode: "`<entry>` is corrupted: the wad
      entry cannot be decoded as a picture").
    - `NotImplementedError`: `PostProcessEffect.apply`.
    - Kept on purpose, with a comment saying why: `Host.ts` `fatalerror` and `DummyWorker.ts` (a plain error stands for
      an unexpected fault).
  - `.github/instructions/code-style-guide.instructions.md`: one rule, which class to throw.
- **Deviations:** the failed-recovery fix above was not in the design; it is the recursion guard the design names, made
  to work. Nothing became a `HostError`, so no site changed from crash to recover.
- **Tests:** `test/common/host-alert.test.ts` calls `Host.HandleCrash(new HostError(...))` instead of `Host.Error`, plus
  "recovers without crashing" (no `host.crash`, no quit). New `test/common/host-handle-crash.test.ts` (a file of its own,
  because a crash leaves `Host.crashing` set for the process): a recovery that throws crashes instead of throwing, and
  the next `HostError` is recovered from; it fails on the code before this phase (checked in a separate worktree).
  ESLint clean on every touched file, `npm run typecheck` zero, `npm test` 3938/3938, both production builds succeed.
- **Verification:** one headless Chromium run 2026-12-20 (development build, id1, worker server, software GL): boot to
  the main menu with no `ShaderError`/`SysError`/crash; after `map start`, `error test` prints `Host Error: test` (as a
  console error), leaves the game and opens id1's alert page "Host Error"/"test", no `host.crash`; `map nosuchmap` prints
  `SV.SpawnServer: Cannot start server, unable to load map nosuchmap` and then, through the worker's `onError`,
  `Host Error: Could not spawn server with map nosuchmap` and the alert page; `map start` afterwards loads the map. Not
  checked: `?serverthread`, the production build, the dedicated server's crash path.
- **Docs:** `docs/events.md` and `docs/menu-system.md` (`host.alert` rows, the test list), `HostAlertEvent` JSDoc in
  `GameInterfaces.ts`, the comment in `ServerWorkerRuntime.#failFrame`.
- **Left open:**
  - id1's `client/Menu.ts:170` comment still says `Host.EndGame/Host.Error`: a comment in the game repo, left for the
    next id1 commit.
  - `Cmd` catches every error of an async console command and prints it, a `HostError` included, so an async command
    cannot drop the game by throwing one. Not changed here; seen while checking the `Tools.ts` popups.
  - The TODO above `HandleCrash` ("Sys.Init can handle a crash now") is Phase 5's.
  - Seen in the browser run, not caused by this phase (not investigated): an alert opened while another alert is still
    showing does not draw (black screen, `isShowing('alert')` true, key destination `game`); once the first is
    dismissed with Enter, the next one shows. id1's alert page closes with Enter only, not Escape. Boot also printed
    `Unknown command "menu_multiplayer"`.

### What actually shipped in Phase 3 (2026-12-20)

- **Shipped** (committed on `engine-structure`):
  - New `source/shared/CharacterCodes.ts`: `export const enum CharacterCode` (`NUL`, `LINE_FEED`, `SPACE`, `QUOTE`,
    `MINUS`, `SLASH`, `DIGIT_ZERO`, `LOWERCASE_A`, `CLOSING_BRACE`), with JSDoc on how to compare (below).
  - Using it: `Com.ts` (`COM.Parse`, the four `CHAR_*` locals are gone), `Cmd.ts` (`TokenizeString`, now line 294 and
    301), `Edict.ts` (closing brace, now 331 and 357), `ServerHost.ts` (`kick` reason, 918 and 927), `ClientDemos.ts`
    (demo header: line feed, minus, digit zero), `LightStyles.ts` (`- CharacterCode.LOWERCASE_A`, 3 places),
    `Console.ts` (line feed).
  - `Console.ts`: file-local `const enum LegacyColorCode { CHAT = 1, HIGHLIGHT = 2, NO_NOTIFY = 3 }`. The block in
    `#print` is a `switch` with `default: break;`, no longer reassigns `msg` (a local `text`), and no longer writes the
    palette color into the caller's `Vector` (Phase 1's left-open item): it makes a new one. The `// CR:` comment of
    that block is gone (Phase 6's `Console.ts:111` row is done). `String.fromCharCode(msg.charCodeAt(i))` became
    `text[i]`.
  - `source/shared/Keys.ts`: `K.BACKQUOTE = 96` with JSDoc; the three `// TODO: 96/110/121` are gone (110 and 121
    still have no reader, rechecked). `MenuItem.ts` `KeyBindItem.handleInput` compares with `K.BACKQUOTE`; the FIXME is
    gone. `Key.ts` names keys from its own map, so key names do not change.
  - Left as the design said: `MSG.ts` hex dump (printable range), the byte encoders, `Key.ts`, `MenuItem.ts:734-735`
    and `Draw.ts` tables.
- **Deviations:**
  - ESLint's `@typescript-eslint/no-unsafe-enum-comparison` rejects comparing `charCodeAt`'s `number` with an enum
    member. Every read is cast, in parentheses: `(data.charCodeAt(index) as CharacterCode) <= CharacterCode.SPACE`.
    Without the parentheses `tsc` passes but esbuild (tsx, Vite) fails to parse `as CharacterCode <`, as type
    arguments; that broke every test file once. Written into the enum's JSDoc.
  - The dedicated build keeps `CharacterCode` as an object (Vite transforms file by file), so `COM.Parse` reads enum
    members instead of the old locals there. Not measured; `COM.Parse` runs at map load and per console line, not per
    frame.
  - A message starting with the character 0 kept its first character stripped before (`<= 3`); now only codes 1 to 3
    are taken off. Nothing prints such a message.
- **Tests:** `test/common/console.test.ts`: color code 2 colors the line from the palette and leaves the caller's
  color alone (fails on the old code, which wrote into it), and a message starting with another control character keeps
  it. `test/client/menu-item.test.ts`: the console key while capturing cancels without binding. The parsers are covered
  by the existing tests. ESLint clean on every touched file, `npm run typecheck` zero, `npm test` 3941/3941, both
  production builds succeed.
- **Verification:** one headless Chromium run 2026-12-20 (development build, id1, software GL): boot to the main menu
  with no `HostError`/`SysError`; after `map start` the console shows the level name "Introduction" in the highlight
  color with no control character; `start` lights normally, three screenshots a second apart differ (consistent with
  flicker, not proof of it); on the keys page, capture ended by `handleInput(96)` and by Escape binds nothing, a
  following `x` binds `+attack`. `playdemo demo1` reads the header and then stops with "Protocol 15 / WinQuake
  serverdata is no longer supported" (the engine's rejection of old demos, after the header parse); id1 runs no boot
  demo. Not checked: a center print's `NO_NOTIFY` line on screen (unit-tested), a demo in the current protocol, the
  dedicated server's `kick` with a reason.
- **Docs:** JSDoc on `K.BACKQUOTE`, `CharacterCode` and `LegacyColorCode`; nothing else, as planned.
- **Left open:**
  - In the browser, a real Backquote press while the keys page waits for a key opens the console first, so
    `KeyBindItem` never sees it from the keyboard; the check only guards other callers. Not changed (behavior before
    this phase too).
  - The browser run saw 404s for `gfx/conback.png` and `gfx/concharslarge.png` (probably optional assets, not compared
    with `HEAD`) and `Unknown command "menu_multiplayer"` again (Phase 2 saw it too).
  - The `\x03` TODO in `ClientServerCommandHandlers.ts` (`handleCenterPrint`) and id1's `HUD.ts` write the code as a
    string literal; Phase 5 decides that TODO.

### What actually shipped in Phase 4 (2026-12-20)

- **Shipped** (committed on `engine-structure`):
  - `source/engine/server/ServerMessages.ts`, `writeEntitiesToClient` (now line 676): the PVS pass records the edict
    numbers it wrote in `#sentEdictNumbers`, a private `Set<number>` reused for every client and frame and cleared at
    the start of each call; the free pass loops over edict numbers and asks `has`, so it is linear, not quadratic. The
    overflow warning names `ServerMessages.writeEntitiesToClient`. `ent` became `edict`, `cl` became `client`, and the
    free pass no longer reads the edict at all (an edict's `num` is its index, `Server.ts:816`, `Edict.ts:156`). The
    method has JSDoc now, and a comment above the free pass says that it also frees what an overflow left out.
- **Deviations:** none. The design's "per call or reused": reused, since the method runs per client per frame.
- **Seen, not changed** (G1 design item 8, as the design says):
  - After an overflow `break`, the edicts the PVS pass did not reach get a free delta, so they vanish on the client
    for that frame.
  - The free pass writes without `msg.hasRoom`, so after an overflow it keeps writing into a buffer the PVS pass
    found full (`SzBuffer.allocate` throws unless `allowoverflow`).
  - A new `ServerEntityState` starts with `free = false` (`ServerEntityState.ts:53`), so the first frame after a
    client connects sends a free delta for every edict out of its view, though it never had them. That costs bytes
    exactly in the frame most likely to overflow.
  - Per-entity allocations (`new ServerEntityState` per entity per client per frame) as the non-goals say: not
    measured, not touched.
- **Tests:** `test/physics/server-messages.test.ts`, `describe('ServerMessages.writeEntitiesToClient')`: an entity in
  the PVS is sent and one outside it is free; across two frames, an entity that left the PVS is freed while the one
  still in it is not. Checked in a scratch worktree that they fail on three broken versions: no `clear()` (the second
  test fails), `has` always false and `has` always true (both fail). ESLint clean on both files, `npm run typecheck`
  zero, `npm test` 3943/3943.
- **Verification:** server-side message assembly only; no browser or dedicated server run (none was planned). The
  unit tests and the existing attachment tests (`server-attachments.test.ts`) go through the method.
- **Docs:** JSDoc on `writeEntitiesToClient`; nothing else, as planned.
- **Left open:** the three "seen" items above for G1 design item 8; nothing for Phase 5.

### What actually shipped in Phase 5 (2026-12-20)

- **Shipped** (committed on `engine-structure`, `c3c410dd`). 41 TODO/FIXME at the start, not 50: Phases 1
  and 3 took six, game-entity-contract.md took the `FL_ITEM`, `BaseEntity` and beam event ones. 19 are left, every one
  true and tracked.
  - **Deleted as stale:** `ClientMessages.ts` "stateTime, parsecounttime" (no prediction reads either); `CL.Draw` "put
    that into M?"; the two "TODO: Client" on `CL.AppendChatMessage` and `FirstPersonView.CalcRefdef` (from 2025: "move
    it into the client game"; both are, through `client.chat.message` and the game's `calcView`);
    `ClientEdict` "extends Protocol.EntityState" (the shapes diverged: `attachmentParent` is an edict there, a number in
    `EntityState`); `#emitBeams` "rework"; `Particles.ts` "Particle Class" (G2's particles on the sprite path);
    `ServerEngineAPI.FindByFieldAndValue` "turn it into yield"; `Server.dropClient` "refactor into ServerClient"
    (dropping a client is the server's work: the game API, the other clients, the connection count); `Server.ts`
    "consolidate into a single message" (four messages, about a dozen bytes once per disconnect, against a new protocol
    message; a comment now says what they do); `Navigation.ts` "graphs per entity type" (links per hull size shipped,
    flying and swimming are a non-goal of monster-chase-navigation.md).
  - **Resolved by a change:**
    - `MeshModelRenderer`: the empty `_loadTexture` and its call are gone; `WavefrontOBJLoader` loads the PNG into a
      `PBRMaterial` already.
    - `AliasModelRenderer.prepareModel`: printed "TODO - implement" as a debug line; now an empty override with JSDoc
      (the MDL loader uploads the buffer, `R` prepares only brush and mesh models).
    - `ClientState.viewent` is `viewmodelEntity` (the TODO said `viewmodel`, but `gameAPI.viewmodel` is the game's
      description read next to it in `R.ts`; the new name matches `ClientEngineAPI.GetViewmodelEntity`). Engine and
      tests only; no game reads the field.
    - `Mod.ts`: the four model class re-exports are gone; the 19 files that imported `BrushModel` (one also
      `AliasModel` and `MeshModel`) through them import the model files.
    - `COM.cmdline` is a `Cvar | null`; the command line string lives in the private `#commandLine` until `Init`.
    - `ServerPhysics.checkWaterTransition`: `WATERLEVEL_FEET` in a liquid (Decisions 4). **Behavior change:** monsters
      and tossed entities in a liquid report level 1, not 2; with id1's `monsters-dangerous-liquids` flag a monster's
      lava and slime damage halves to 10 and 4 a second. The FIXME on the other branch is gone with a comment on
      Quake's value; the wrong "just walked into water" comment on leaving says "left" now.
    - `PmoveConfiguration.viewHeight` and `duckedViewHeight` (Decisions 5); Pmove's three `// TODO: config` and the
      constructor read them.
    - `W.LoadLump`: the "type parameter" TODO is gone; every caller loads a picture lump, the JSDoc says so.
  - **Reworded to say what is true** (and listed in plan-file-sync.md G2): `Host.ts` above `HandleCrash` (boot errors
    skip it), `W.ts` Wad2 lump types, the center print's `\x03`, `ClientServerCommandHandlers.ts` "optimize this" (two
    arrays per entity update, measure first). `ClientEntities.ts` beam: the "feature flag" TODO and `// <<< this too`
    became a comment on what is not Quake.
  - **Kept, tracked by a G1 design item:** `ClientEngineAPI.ts` `time` (2), `#emitProjectiles` (9), `Com.CheckRegistered`
    (10), `Cvar.ts` x3 (4), `ServerEngineAPI.ts` maps (7) and `startEdictId` x2 (2), `Defs.ts` `moveTypes` (2).
  - **Kept, tracked in plan-file-sync.md G2:** `reconnect`, the loading graphic, fog cvars as cheats, ladders in Pmove,
    loss in `status`.
  - `plans/plan-file-sync.md` G2: new list "Features named by TODOs in the code".
- **Deviations:** the design table expected comments only; two TODOs became changes after asking (Decisions 4 and 5),
  and the rename took `viewmodelEntity`, not `viewmodel` (above).
- **Tests:** `test/physics/server-physics.test.ts`: the entering-a-liquid test pinned WAIST, now expects FEET.
  `test/physics/pmove.test.ts`, `_checkDuck`: the configured eye height decides between level 3 and 2 (fails with the
  old hard-coded 22). The renamed field in five client and renderer tests. ESLint clean on every touched file,
  `npm run typecheck` zero, `npm test` 3944/3944, both production builds succeed.
- **Verification:** no browser run. The visible changes are a rename and import paths (typecheck, tests, both builds)
  and the alias model debug line no longer printed. The waterlevel change shows only with id1's
  `monsters-dangerous-liquids` flag; not checked in a game.
- **Docs:** none, as planned; JSDoc on `PmoveConfiguration`'s two fields, `ClientState.viewmodelEntity`, `COM.cmdline`,
  `W.LoadLump`, `AliasModelRenderer.prepareModel`, `checkWaterTransition`.
- **Left open:**
  - `ClientMessages.ts`: `stateTime` is computed per player update and read by nothing (the msec byte must still be
    read). Not removed here.
  - id1's `client/HUD.ts:428` carries the same `\x03` TODO; a comment in the game repo, left for the next id1 commit
    (with Phase 2's `Menu.ts:170`).

### What actually shipped in Phase 6 (2026-12-20)

- **Shipped** (committed on `engine-structure`): no `// CR:` comment is left in engine and
  shared code (24 at the start, not 29: see the note under Design F).
  - **Reworded, prefix gone** (each checked against the code it sits on): `GL.ts` magenta clear color (the black one
    lost its comment, it said what the line says), `RendererCvars.ts` gamma ("not Quake's 1"), `Fog.ts` (Ironwail
    attribution), `Com.ts` palette and `pop.lmp` checksum ("protects nothing"), `BSP29Loader.ts` submodels last, the
    texture CRC, both sky factories ("unholy hack" now says what the factory is for), `ServerPhysics.ts` both
    `allsolid` comments (the first said "if the trace made progress", which is not what it checks), `ServerHost.ts`
    signon buffer (holds the static sounds, the only thing written to it) and `StartMap` (`changelevel` remark moved
    into the JSDoc: `map` drops every client), `server/Com.ts` `existsSync`, `ServerMessages.ts` alpha (0 means unset,
    as in FTEQW's `sv_ents.c`).
  - **Deviations named against FTEQW** (no vanilla Quake source on this machine, so the comments name FTEQW's
    function): `ConsoleOverlay.ts` (closing the console keeps the line being typed; FTEQW's `Key_ClearTyping` clears
    it), `EntityHulls.ts` ("don't ask": a `SOLID_BSP` entity without a brush model clips as its box, as in
    `World_ClipMoveToEntity`), `ServerPhysics.pushEntity` (FTEQW's `WPhys_PushEntity` moves to the trace end even
    when `allsolid`).
  - **`GameModule.ts`**: "do not optimize this `import.meta.glob`" and "NEVER EVER TOUCH" kept as a warning, with what
    is known: the pattern must stay a literal for Vite and the glob lazy (one chunk per game). The commit that added
    it (`150d3471`) gives no other reason. The `@ts-ignore` reads as in `ShaderLibrary.ts`.
  - **Commented-out code deleted:** `ConsoleOverlay.ts` (`Key.edit_line`), `ShadowMap.renderEntitiesShadow` (the
    submodel skip; a comment now says brush submodels cast top-down shadows too), `EntityLighting.GetEntityLightSamplePoint`
    (the +24 sample point, an empty `if`, a `console.log`; the JSDoc said alias models sample higher, which the code
    did not do: it now says why it does not, with id1's E1M7 boss as the labeled example).
  - **`ClientEntities.equals`** ("playing with fire"): JSDoc on what the risk is (equal by edict number, so a reference
    kept across a free and reuse equals the new occupant; client-owned entities only equal themselves).
  - **`Pmove.ts`** "getClippingHullCrouch() for BSP30 later": the engine loads no BSP30 maps, so the remark went; the
    `getClippingHull` JSDoc says what is true now (a ducked player clips with the standing hull 1 on a hull map).
  - **Dead door portals deleted** (Decisions 7): `BSP29Loader.#parsePortalEntities` reads `portal` keys only; the
    commented-out door collection, the union-find grouping on bounding boxes and its log line are gone (about 90
    lines). JSDoc and comments of `#computeAreas`, `BrushModel.modelPortalMap` and `ServerEngineAPI.GetModelPortal` no
    longer say "auto-assigned" for BSP29 (BSP38 still derives it from the map).
  - **`dedicated` cvar removed** (Decisions 8): `Host.dedicated`, the cvar, and the parameter of `Host.InitLocal`
    (`ClientHost.ts`, `DedicatedHost.ts`). `docs/console.md` used it as the example of a cvar with a description; it
    uses `host_refreshrate` now.
  - `plans/plan-file-sync.md` G2: "Doors as automatic area portals".
- **Deviations:** the design expected comments; two became deletions of code after asking (Decisions 7 and 8).
- **Tests:** `test/common/bsp29-loader.test.ts`, `describe('portal entities')`: on `test_rotate.bsp` with its brush
  entity's classname swapped for a `portal` key in the loaded buffer, the key gives that portal, no key gives none, a
  negative number is ignored. Checked in a scratch worktree that each fails on its own broken parser (negative
  allowed, key not recorded, every brush entity a portal). An empty JSDoc block in the same file is gone. ESLint clean
  on every touched file, `npm run typecheck` zero (Hellwave checked out), `npm test` 3947/3947, both production
  builds succeed.
- **Verification:** no browser run: no visible change but the console line kept on closing, which was already the
  behavior (the deleted line was commented out). The `dedicated` cvar is gone from `cvarlist`; not looked at in a game.
- **Docs:** `docs/console.md` (the cvar example); JSDoc as above.
- **Left open:** nothing for Phase 7.

### What actually shipped in Phase 7 (2026-12-20)

- **Shipped** (uncommitted in the working tree on `engine-structure`, waiting for the developer's yes). Each name was
  grepped in `source/engine`, `source/shared`, `source/game/id1`, `source/game/hellwave` (checked out), `test/`,
  `scripts/` and the docs first; none had a reader beyond the ones listed here, which went with it.
  - `source/engine/common/Def.ts`: `stat`, `it`, `rit`, `hit` gone (89 lines).
  - `source/shared/Defs.ts`: `clientStat` gone (no game reads it; id1 and Hellwave have their own `clientStatSlots`).
  - `source/engine/client/ClientState.ts`: `stats` (and `createLegacyStatsArray`, `Def.stat`'s only reader), `items`,
    `item_gettime`, `faceanimtime`, `completed_time`, `gametype`, with their resets in `clear()`. No game can read
    them: `ClientEngineAPI` exposes none of them.
  - Their writes: `FirstPersonView.ApplyDamage` (`faceanimtime`), `handleIntermission`, `handleFinale`,
    `handleCutscene` in `ClientServerCommandHandlers.ts` (`completed_time`).
  - `source/engine/network/Protocol.ts`: `su.items`, `su.weaponframe`, `su.armor`, `su.weapon`, `svc.updatestat`,
    `svc.killedmonster`, `svc.foundsecret`. Numbers kept free with a comment each, as `svc` 23 already was; protocol
    version unchanged (46). `CL.svc_strings` is built with `Object.entries(Protocol.svc)`, so a received 3, 27 or 28
    now shows as an unknown command in the parser's error, which is what it is.
  - `CL.PredictUsercmd`'s comment no longer names `Def.stat.health`.
- **Deviations:** `su.weaponframe` (`1 << 12`) was not in the table; it is the same id1 status bar data with no
  reader and no writer, so it went with `items`, `armor` and `weapon`. **Seen, not changed:** `su.velocity1` to
  `su.velocity3` have no reader or writer either, but they are generic movement, not id1 data; left for whoever next
  touches clientdata (not tracked elsewhere).
- **Tests:** none added (deletions of things nothing reads, as planned). `test/client/cl.test.ts`: the `PredictUsercmd`
  regression asserted that `CL.state.stats` stayed zero; that assertion went, the test still fails if `pmove.dead` comes
  back (its `pmove.dead === false` check). `test/client/first-person-view-damage.test.ts`: the damage event test no
  longer checks `faceanimtime` (renamed to what it checks). `test/client/client-messages.test.ts`: the removed fields
  left its state fixtures. ESLint clean on every touched file, `npm run typecheck` zero (Hellwave checked out),
  `npm test` 3947/3947, both production builds succeed.
- **Verification:** no browser or dedicated server run (none planned; nothing that was read changed). Not checked in a
  game: an intermission, which no longer records `completed_time` (no reader).
- **Docs:** none, as planned; no doc named any of the deleted members.
- **Left open:** nothing for this plan. From earlier phases and still open: id1's `client/Menu.ts:170` and
  `client/HUD.ts:428` comments (Phases 2 and 5), the `stateTime` in `ClientMessages.ts` (Phase 5), the
  `writeEntitiesToClient` items for G1 design item 8 (Phase 4).

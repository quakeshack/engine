# Console variables: declared ranges, a latch for the next map, change callbacks for the owner

## Status

Planned 2026-12-20. G1 design item 4 in [plan-file-sync.md](plan-file-sync.md) (picked by the developer as the next
design item after collision-to-common.md and engine-structure-cleanup.md, 2026-12-20).

- **Branch:** `engine-structure` (all of G1 is on one branch, plan-file-sync.md decision 3), and the same branch in
  both games: `source/game/id1` (since id1 `d583f12`, G1 bug 5) and Hellwave (its own repo, created from its `main` at
  `977c18b` when Phase 4 started).
- **Decided 2026-12-20:** Q1 to Q4, D1 and D2 (confirmed by the developer), and Q5 (Hellwave's `hw_rounds` minimum is
  2). See "Decisions".
- **Done:** Phase 1 (2026-12-20, run in the plan's session at the developer's request), see "What actually shipped
  in Phase 1". Plan committed as `0745e054`, Phase 1 as `bc7f1f33`, both on `engine-structure`. Phase 2 (2026-12-20,
  its own session), see "What actually shipped in Phase 2", committed as `48baba01` on `engine-structure`. Phase 3
  (2026-12-20, its own session), see "What actually shipped in Phase 3", committed as `56e5dc9f` on `engine-structure`.
  Phase 4 (2026-12-20, its own session), see "What actually shipped in Phase 4", committed as id1 `cfcd494`, Hellwave
  `2d14848` and, in the outer repo, the commit that carries its log (with the id1 pointer), all on `engine-structure`.
- **The plan is done**: all four phases shipped, G1 item 4 in plan-file-sync.md is marked done. No PR of its own:
  `engine-structure` carries all of G1. Nothing left open in this plan.
- Line references in Context and Design are as of `2c59217b`; `Cvar.ts:121` and `CvarServerState` are gone since
  Phase 2.

## Context

Researched 2026-12-20 from the code at `2c59217b` (a read-only sweep of engine, id1 and Hellwave, a sample re-checked
by hand). Nothing was run.

### What `Cvar` is today

[Cvar.ts](../source/engine/common/Cvar.ts) is a realm singleton table of `Cvar` objects: name, string and numeric
value, the registration value (`defaultString`, what `reset` restores), `flags` and a description. `set()` turns
booleans and numbers into strings, stores the value and, if it changed, publishes `cvar.changed` (name) and
`cvar.changed.<name>` (the variable) on the realm's event bus. The cheat and read-only rules sit in
`Cvar.GetChangeBlock()`, which `Command_f`, `Toggle_f`, `Reset_f` and the worker's `ServerCvarSync.apply` ask; code
that calls `set()` directly is never checked.

Three TODOs mark what is missing, carried by engine-structure-cleanup.md Phase 5 to this item:

| Where | TODO |
| :-- | :-- |
| [Cvar.ts:32](../source/engine/common/Cvar.ts#L32) | `onChange`, `onPreChange` hooks |
| [Cvar.ts:121](../source/engine/common/Cvar.ts#L121) | implement `Cvar.FLAG.DEFERRED` |
| [Cvar.ts:220](../source/engine/common/Cvar.ts#L220) | min/max clamping in `Command_f` |

The flags are `cvarFlags` in [shared/Defs.ts:235](../source/shared/Defs.ts#L235) (games pass them to
`RegisterCvar`). Games register through `CommonEngineAPI.RegisterCvar` ([:84](../source/engine/common/CommonEngineAPI.ts#L84)),
`ServerEngineAPI.RegisterCvar` ([:136](../source/engine/server/ServerEngineAPI.ts#L136), adds `GAME | SERVER`) and
`ClientEngineAPI.RegisterCvar` ([:224](../source/engine/client/ClientEngineAPI.ts#L224), adds `GAME | CLIENT`); the
game sees a variable as `Readonly<Cvar>` ([GameInterfaces.ts:44](../source/shared/GameInterfaces.ts#L44)). The engine
has 172 `new Cvar(` in 24 files, the two games 25 `RegisterCvar` calls.

**Across the worker boundary** ([docs/server-worker.md](../docs/server-worker.md)): a variable crosses as a
`CvarDescription` (name, value, flags, description, [ServerWorkerProtocol.ts:34](../source/engine/common/ServerWorkerProtocol.ts#L34)).
The page keeps an ordinary `Cvar` for every variable only the worker has (`ServerCvarMirror`); the worker applies the
page's changes under its own rules and answers with the value the variable has afterwards (`ServerCvarSync`). Whoever
registers a variable owns it.

### `DEFERRED` is a promise nothing keeps

The flag (`32`, "variable will be changed upon next map") is set on no variable anywhere. It is read in one place: the
printout of `Command_f` says "New value will be applied on the next map." ([Cvar.ts:192](../source/engine/common/Cvar.ts#L192)),
while `set()` applies every value at once. Five variables say the same in their description instead, and mean it,
because their readers only look at them when a map starts:

| Variable | Realm | Read at |
| :-- | :-- | :-- |
| `r_envprobe_max`, `r_envprobe_spacing`, `r_envprobe_blend_distance` | client | `EnvProbes.NewMap` ([EnvProbes.ts:136-144](../source/engine/client/renderer/lighting/EnvProbes.ts#L136)) |
| `r_envprobe` (turning it on; off applies at once) | client | same; cannot be latched as a whole |
| `hw_rounds` (Hellwave, "Must be set before the map starts") | server | `GameManager.configure()` (Hellwave `GameManager.ts:295-296`) |

`hw_maxplayers` is applied through the `maxplayers` command, which already refuses while a server runs
([ServerHost.ts:1133-1149](../source/engine/server/ServerHost.ts#L1133)); it is not a latch case.

Quake 2 (`CVAR_LATCH`, `latched_string`, applied by `Cvar_GetLatchedVars` in `SV_InitGame`) and FTE (`CVAR_MAPLATCH`
and the other `CVAR_LATCHMASK` flags, applied by `Cvar_ApplyLatches`, the pending value shown as "latched as" and
written to the configuration) do exactly what the flag promises.

### Ranges are written by hand, more than once

No variable has a range. About 30 are limited by the code that reads them, in three forms:

**Read, corrected and written back** (the correction itself fires `cvar.changed` and, for archived ones, rewrites
`config.cfg`):

| Variable | Range | Where |
| :-- | :-- | :-- |
| `volume` | 0..1 | [Sound.ts:735](../source/engine/client/Sound.ts#L735), every sound frame |
| `bgmvolume` | 0..1 | [CDAudio.ts:134](../source/engine/client/CDAudio.ts#L134) |
| `gamma` | 0.5..1 | [FrameUniforms.ts:73](../source/engine/client/renderer/scene/FrameUniforms.ts#L73), every frame |
| `viewsize` | 30..120 | [Viewport.ts:72](../source/engine/client/view/Viewport.ts#L72) |
| `fov` | 10..170 | [Viewport.ts:114](../source/engine/client/view/Viewport.ts#L114) |
| `skill` (id1) | 0..3, integer | id1 `GameAPI.ts:667`, at map init |
| `hostname` | not empty | [Server.ts:542](../source/engine/server/Server.ts#L542), at `SpawnServer` |
| `_cl_name` | 15 characters | [ClientHost.ts:934](../source/engine/client/ClientHost.ts#L934), [ServerHost.ts:532](../source/engine/server/ServerHost.ts#L532) |
| `_cl_color` | each half 0..13 | [PlayerColors.ts:12-15](../source/engine/common/PlayerColors.ts#L12) |
| `scr_ofsx/y/z` | 0 in multiplayer | [ScreenFrame.ts:107](../source/engine/client/screen/ScreenFrame.ts#L107), every frame |
| `host_refreshrate` | 0 means "detect" (client) or 60 (dedicated) | [FramePacing.ts:65](../source/engine/client/screen/FramePacing.ts#L65), [server/Sys.ts:151](../source/engine/server/Sys.ts#L151) |
| coop beats deathmatch (id1) | cross-variable | id1 `GameAPI.ts:662-664` |

**Limited inline where read, the variable left as it is:**

| Variable | Range | Where |
| :-- | :-- | :-- |
| `host_refreshrate` | 60..300 in the sleep | [client/Sys.ts:377](../source/engine/client/Sys.ts#L377), [server/Sys.ts:167](../source/engine/server/Sys.ts#L167) |
| `r_envprobe_occlusion`, `r_envprobe_ambient` | 0..1 | [EnvProbes.ts:271](../source/engine/client/renderer/lighting/EnvProbes.ts#L271), [:321](../source/engine/client/renderer/lighting/EnvProbes.ts#L321) |
| `r_envprobe_blend_distance` | ≥ 0 | [EnvProbes.ts:144](../source/engine/client/renderer/lighting/EnvProbes.ts#L144) |
| `r_envprobe_probelight` | 0..1 | [MaterialBinder.ts:195](../source/engine/client/renderer/models/MaterialBinder.ts#L195) (`#cvarInRange`, [:210](../source/engine/client/renderer/models/MaterialBinder.ts#L210)) |
| `r_envprobe_faces` | 1..6, integer | [EnvProbeBaker.ts:233](../source/engine/client/renderer/lighting/EnvProbeBaker.ts#L233) |
| `r_envprobe_variants` | 1..8, integer | [EnvProbeBaker.ts:641](../source/engine/client/renderer/lighting/EnvProbeBaker.ts#L641) |
| `r_envprobe_size` | 32..256, power of two, NaN → 64 | [EnvProbeBaker.ts:318](../source/engine/client/renderer/lighting/EnvProbeBaker.ts#L318) |
| `r_refraction` | ≥ 0 | [BrushModelRenderer.ts:748](../source/engine/client/renderer/models/BrushModelRenderer.ts#L748) |
| `r_bloom_dlight_strength`, `r_bloom_specular_strength` | finite, ≥ 0 | [BrushModelRenderer.ts:74](../source/engine/client/renderer/models/BrushModelRenderer.ts#L74) |
| `r_bloom_sky_strength` | finite, ≥ 0 | [Sky.ts:23](../source/engine/client/renderer/scene/Sky.ts#L23) |
| `r_bloom_downsample` | 1..8 | [BloomEffect.ts:85](../source/engine/client/renderer/postprocess/BloomEffect.ts#L85) (the description says "clamped to 1-8") |
| `r_bloom_debug` | 0..4 | [BloomEffect.ts:99](../source/engine/client/renderer/postprocess/BloomEffect.ts#L99) |
| `r_refractreflect_scale` | 0.125..1, NaN → 0.125 | [PlanarReflections.ts:226](../source/engine/client/renderer/scene/PlanarReflections.ts#L226) |
| `r_planar_reflections` | 0..4, integer | [PlanarSelection.ts:134](../source/engine/client/renderer/scene/PlanarSelection.ts#L134) |
| `r_ssr_debug` | integer | [ScreenSpaceReflections.ts:537](../source/engine/client/renderer/postprocess/ScreenSpaceReflections.ts#L537) |
| `hw_rounds` (Hellwave) | 1..12 (its description says 2..12) | Hellwave `GameManager.ts:296` |
| `hw_quiet_time` (Hellwave) | 30..120 in the description, not enforced | Hellwave `GameAPI.ts:200`, `GameManager.ts:817` |

Not ranges, and staying where they are: `gl_msaa` (capped by the hardware, [PostProcess.ts:370](../source/engine/client/renderer/postprocess/PostProcess.ts#L370)),
`r_envprobe_max` (capped by texture layers, [EnvProbePlacement.ts:241](../source/engine/client/renderer/lighting/EnvProbePlacement.ts#L241)),
`hw_maxplayers` (capped by the map), `r_refraction_distance`, `r_planar_reflections_distance` and the `cl_bob*`
guards ([ViewmodelMotion.ts:30](../source/engine/client/view/ViewmodelMotion.ts#L30)), where 0 or an odd value has a
meaning of its own, and the `host_framerate` frame-time limits, which limit a computed value.

**Menus repeat the limits:** id1's options page passes `min`/`max` to every `Slider` (id1 `client/Menu.ts:551-555`:
`viewsize` 30..120, `gamma` 0.5..1, `sensitivity` 1..11, `bgmvolume` and `volume` 0..1); `Slider` and `NumberInput`
([MenuItem.ts:224](../source/engine/client/menu/MenuItem.ts#L224), [:727](../source/engine/client/menu/MenuItem.ts#L727))
default to 0..1 and 0..99. Hellwave's new-game menu copies `hw_rounds` and `hw_quiet_time` as constants "kept in
sync manually" (Hellwave `client/menu/NewGameSettingsMenu.ts:10-21`).

`Q.atof` is `parseFloat`, so a typed `r_bloom_downsample foo` is `NaN`; several readers above guard against that.

### Who reacts to a change

`cvar.changed` and `cvar.changed.<name>` already deliver every change; the server game bus gets both, the client game
bus `cvar.changed` only ([docs/events.md](../docs/events.md)). Listeners:

| Listener | Variable | Owns it | Notes |
| :-- | :-- | :-- | :-- |
| [GL.ts:536](../source/engine/client/GL.ts#L536) | `gl_clear` | yes, registered at [:531](../source/engine/client/GL.ts#L531) | never unsubscribed |
| [Server.ts:335](../source/engine/server/Server.ts#L335) | `sv_maplist` | yes, registered at [:332](../source/engine/server/Server.ts#L332) | never unsubscribed |
| [Navigation.ts:584](../source/engine/server/Navigation.ts#L584), [:590](../source/engine/server/Navigation.ts#L590) | `nav_debug_*` | the class registers them statically, each map's instance listens and unsubscribes | per instance |
| [Visibility.ts:288](../source/engine/client/renderer/scene/Visibility.ts#L288) | `r_novis`, `cl_areaportals` | no (`RendererCvars`, `ClientCvars`) | |
| [Host.ts:167](../source/engine/common/Host.ts#L167) | any archived | no | writes `config.cfg` |
| [Server.ts:312](../source/engine/server/Server.ts#L312) | any | no | movement variables, broadcast of `SERVER` ones |
| `NetworkDrivers.ts:1511`, `ServerCvarSync`, `ServerCvarMirror` | any | no | server info, worker sync |
| id1 `GameAPI.ts:496` (server bus), id1 `client/HUD.ts:549` (client bus) | `sv_nextmap`, `viewsize` | no | |

[Viewport.ts:50-57](../source/engine/client/view/Viewport.ts#L50) polls `fov` and `viewsize` every frame instead; it
reads variables of `ViewCvars` and is not their owner.

The event bus rule says the bus is for modules that must not import each other, not for direct calls: the two owner
listeners (`gl_clear`, `sv_maplist`) are an owner talking to itself through the realm's bus.

## Decisions

Asked 2026-12-20, each answered with the recommended option:

- **Q1, ranges:** declared on the variable (`min`, `max`, `integer`), and **every `set()` clamps**: console,
  configuration, code, the worker mirror, savegames. Typed input out of range is clamped with a console warning. The
  range crosses the worker boundary in `CvarDescription`; `Slider` and `NumberInput` default to it. (Rejected: refuse
  out-of-range input instead; clamp only what `Command_f` gets.) The same as Source's `ConVar` min/max and Quake 3's
  `Cvar_CheckRange`.
- **Q2, `DEFERRED`:** implemented as a **latch**, Quake 2's `CVAR_LATCH` and FTE's `CVAR_MAPLATCH`: while a map runs in
  the realm, `set()` keeps a pending value; the printout and `cvarlist` show it, `config.cfg` saves it, and each realm
  applies its pending values when its next map starts. The five variables above get the flag. (Rejected: delete the
  flag.)
- **Q3, change hooks:** an **`onChange` callback for the code that owns the variable**; owner listeners move to it. The
  bus events stay for everyone else (games, worker sync, mirror, config). **No pre-change hook**: declared ranges are
  the validation. (Rejected: bus only; a validator hook as well.)
- **Q4, scope:** **engine and both games.** Every engine hand clamp that is a range becomes a declaration; id1's
  `skill` and options sliders, Hellwave's `hw_rounds`, `hw_quiet_time` and its hand-synced menu limits move too.

Proposed while writing the plan and confirmed by the developer the same day:

- **D1, the flag is renamed `LATCH`** (`cvarFlags.LATCH = 32`, `Cvar.FLAG.LATCH`): Quake 2's name for exactly this, and
  no code uses `DEFERRED`. The `cvarlist` letter is `L`, as in Quake 2.
- **D2, a latched change is announced by a new event `cvar.latched`** (name), not by `cvar.changed`: the value in effect
  did not change, so listeners that read `value` have nothing to do, but the configuration and the worker mirror must
  hear of the pending value (Design C).
- **Q5, `hw_rounds` minimum:** 2, as its description says. Hellwave's `GameManager` accepts 1 today; Phase 4 fixes it
  with the declared range.

## Goals

- A variable says its own range once; nothing else clamps it, and no reader needs a `NaN` guard for it.
- `DEFERRED`'s promise is kept, under its Quake 2 name.
- The owner of a variable reacts to its changes without going through the event bus.
- Both games declare their ranges and drop their copies.

## Non-goals (this pass)

- A general validator (`onPreChange`) or enumerated allowed values. Enum-like variables (`r_fog_mode`, `r_speeds`,
  the debug modes) get an integer range, which covers them.
- `hostname` not empty, `_cl_name` length, `_cl_color` halves, `scr_ofs*` in multiplayer, coop beats deathmatch: rules a
  range cannot say; they stay where they are.
- Limits that depend on the hardware, the map or another variable (`gl_msaa`, `r_envprobe_max` by layers,
  `hw_maxplayers` by map).
- Per-realm `Cvar` tables or making `Cvar` injectable (engine-architecture-modernization.md keeps them realm
  singletons).
- The other flag problems FTE solves (`RENDERERLATCH` for a `vid_restart`): no variable here needs it.
- Moving Visibility's and Viewport's reactions: they read variables they do not own and stay on the bus or polling.

## Design

### A. Declared ranges

`Cvar`'s constructor gets a fifth, optional parameter, an options object, so the 172 existing calls stay as they are:

```ts
export interface CvarOptions {
  /** Smallest value `set()` keeps; a smaller one is raised to it. */
  readonly min?: number;
  /** Largest value `set()` keeps; a larger one is lowered to it. */
  readonly max?: number;
  /** Whether `set()` drops the fraction (toward zero, as Quake 3's `Cvar_CheckRange`). */
  readonly integer?: boolean;
  /** Called by `set()` after the value in effect changed, before the bus events (Design B). */
  readonly onChange?: (cvar: Cvar) => void;
}

new Cvar('fov', '90', Cvar.FLAG.CHEAT, null, { min: 10, max: 170 });
```

- `Cvar` exposes `min`, `max` (`number | null`) and `integer` as read-only getters, so a game (through `Readonly<Cvar>`)
  and the menu can read them. `CvarOptions` is re-exported from `source/shared/GameInterfaces.ts` for games.
- **A variable with any of the three is numeric.** `set()` parses the value; `NaN` is refused (the value stays, and
  `set()` reports it, see below), otherwise it is truncated if `integer`, clamped to `[min, max]`, and stored as the
  string of the resulting number (`set('200')` on `fov` stores `'170'`). A variable without them behaves as today.
- The registration value must lie in its own range (`console.assert` in the constructor).
- **`set()` stays quiet**: it keeps returning `this`, and `Command_f` compares the result with what was typed and warns
  (`"fov" set to "170", it takes 10 to 170`, `"fov" takes a number, stays "90"`). `toggle` already prints the value it
  ends at and `reset` restores a value in range, so neither warns. Code, the configuration and the worker sync stay
  quiet.
- The `Command_f` printout lists the range (`- Takes 10 to 170, whole numbers.`), from `Cvar.describeRange()`.
  `cvarlist` keeps its columns.
- **Games:** `RegisterCvar(name, value, flags, description, options)` on `CommonEngineAPI`, `ServerEngineAPI` and
  `ClientEngineAPI`, passed through. Both games compile against it unchanged until Phase 4 uses it.
- **Worker boundary:** `CvarDescription` gets `min`, `max`, `integer`; `ServerCvarSync.#describe` fills them,
  `ServerCvarMirror.register` creates the page's copy with them. The worker clamps as well and answers with the value
  afterwards, so the page always ends on the worker's value (rule 5 of the sync covers it). A shared variable (both
  realms register it) carries each side's own declaration; Phase 3 makes them agree where one exists.
- **Menus:** `Slider` reads `min`/`max` from its variable when the config gives none (at use, not at construction,
  because a server-owned variable may be mirrored only after the menu is built), and falls back to 0..1. A config value
  still wins: a slider may cover less than the variable allows (`sensitivity` 1..11). `NumberInput` has no variable
  (it works through `getValue`/`setValue` closures) and is unchanged: a menu that binds one to a variable copies the
  range when the page opens, as Hellwave already does for the map's player limit (Phase 4).

### B. The owner's `onChange`

`CvarOptions.onChange` is called by `set()` once the value in effect changed, before `cvar.changed` and
`cvar.changed.<name>` are published, and also when a latched value is applied (Design C). It lives as long as the
variable, so it needs no unsubscribe, and a game variable's callback is not wiped with the per-map game buses (a game
frees its variables in `shutdown()`).

Moved to it in Phase 1: `gl_clear` ([GL.ts:536](../source/engine/client/GL.ts#L536)) and `sv_maplist`
([Server.ts:335](../source/engine/server/Server.ts#L335)). `nav_debug_*` stay on the bus: the variables belong to
the class, the listener to each map's `Navigation` instance, which subscribes and unsubscribes (G1 bug 7 made that
work). Everything in the "not the owner" rows above stays as it is. The TODO at [Cvar.ts:32](../source/engine/common/Cvar.ts#L32)
goes.

### C. The latch (`LATCH`, was `DEFERRED`)

- **When a variable latches:** it has `LATCH` and the realm runs a map. `CvarServerState` (installed by each realm's
  composition root: [ClientHost.ts:89](../source/engine/client/ClientHost.ts#L89),
  [createServerWorker.ts:128](../source/engine/bootstrap/createServerWorker.ts#L128),
  [DedicatedHost.ts:91](../source/engine/bootstrap/DedicatedHost.ts#L91)) gets `isMapRunning(): boolean`: the server
  answers `sv.server.active`, the client `clientRuntimeState.worldmodel !== null` (a demo counts: its map was set up
  with the old value too). Without a state installed nothing latches. The interface is renamed `CvarRealmState`
  (`Cvar.serverState` → `Cvar.realmState`), since it now says more than the cheat rule needs.
- **`set()` on a latching variable** clamps as in Design A, then stores the result as `pending` (or clears `pending`
  when it equals the value in effect), publishes `cvar.latched` (D2) if `pending` changed, and leaves `string`/`value`
  alone. `Cvar` exposes `pending: string | null`.
- **Applying:** `Cvar.ApplyLatched()` sets every pending value as an ordinary change (callbacks and `cvar.changed` fire).
  The server calls it first thing in `SpawnServer` ([Server.ts:541](../source/engine/server/Server.ts#L541)), before
  `server.spawning` and before the game is loaded, so the game's `init()` and spawn see the new values; the client calls
  it in `parseServerData` ([ClientServerCommandHandlers.ts:81](../source/engine/client/ClientServerCommandHandlers.ts#L81))
  before `R.NewMap()`. When the server runs in the page's own thread both calls hit the same table; the first applies
  everything, which is the same map start either way.
- **Savegames:** `ServerSavegame.restore` sets the saved values before `SpawnServer` ([ServerSavegame.ts:93-104](../source/engine/server/ServerSavegame.ts#L93));
  while a map runs they latch, and `SpawnServer` applies them at once. `capture` saves the value in effect.
- **Configuration:** `WriteVariables` writes the pending value if there is one (FTE does the same), so a restart before
  the next map keeps the choice; `Host.ts:167` also writes on `cvar.latched` for archived variables.
- **Console:** `Command_f` prints `"r_envprobe_max" is "128", "64" on the next map` and the flag line
  `- New values wait for the next map.`; `reset` latches the registration value like any other `set()`; `cvarlist`
  shows `L` in a sixth flag column and the pending value after the current one.
- **Worker boundary:** the page's copy of a server-owned latching variable latches by the page's own state (it is
  connected, so it runs a map), and the mirror forwards the pending value on `cvar.latched` as an ordinary change
  request. The worker applies it under its own rules (it latches too) and answers. `cvar-changed` and
  `CvarDescription` get `pending: string | null`, and `ServerCvarMirror.remoteChanged` puts both the value and the
  pending value on the page's copy directly, through a method of `Cvar` meant for a mirror (no latching, no clamping:
  the owner decided). This is the part most likely to need care; `test/server/server-cvar-realms.test.ts` runs it
  against a real worker.
- **Flagged in Phase 2:** `r_envprobe_max`, `r_envprobe_spacing`, `r_envprobe_blend_distance` (their descriptions drop
  "Takes effect on the next map", the printout says it now). `r_envprobe` is not: turning it off works at once.
  `hw_rounds` in Phase 4.
- The TODO at [Cvar.ts:121](../source/engine/common/Cvar.ts#L121) goes.

### D. The engine's variables declare their ranges

Phase 3, one declaration per row of the two Context tables that is a range, and the hand clamp next to it goes:

- Written back today: `volume` and `bgmvolume` 0..1, `gamma` 0.5..1 (`ARCHIVE | CHEAT`, so the clamp runs before the
  cheat rule matters), `viewsize` 30..120, `fov` 10..170. The every-frame checks in `Sound`, `CDAudio`,
  `FrameUniforms` and `Viewport` go.
- Inline today: `r_envprobe_occlusion`, `_ambient`, `_probelight` 0..1; `r_envprobe_blend_distance` ≥ 0;
  `r_envprobe_faces` 1..6 and `_variants` 1..8 integer; `r_envprobe_size` 32..256 integer (the power-of-two rounding
  stays in `EnvProbeBaker.SizeOf`, only its `NaN` and range handling go); `r_refraction` ≥ 0; the three
  `r_bloom_*_strength` ≥ 0; `r_bloom_downsample` 1..8 integer; `r_bloom_debug` 0..4 integer;
  `r_refractreflect_scale` 0.125..1; `r_planar_reflections` 0..4 integer; `r_ssr_debug` integer;
  `host_refreshrate` stays (0 has a meaning; its 60..300 sleep limit is a computed value).
- Constants that only existed for a clamp (`MAX_SCALE`/`MIN_SCALE` in `PlanarReflections`, `MAX_PLANAR_REFLECTIONS`
  where nothing else reads it, `#cvarInRange`) go with it; helpers that also do something else
  (`resolveBloomDownsample`, `SizeOf`) shrink to that.
- Descriptions drop the numbers the printout now shows (`'0 to 1'`, `'clamped to 1-8'`).
- Every remaining `r_*` debug or mode variable with a fixed set of integers (`r_fog_mode`, `r_speeds`,
  `r_envprobe_debug`, `r_planar_reflections_debug`) gets an integer range in the same
  pass; the phase lists which, from `RendererCvars.ts`.

### E. The games

Phase 4, on each game's `engine-structure` branch:

- **id1:** `skill` registers with `{ min: 0, max: 3, integer: true }` and the clamp in `init()` goes (the coop rule
  next to it stays). The options page drops the slider limits that equal the variable's range (`viewsize`, `gamma`,
  `volume`, `bgmvolume`) and keeps `sensitivity`'s, which is the menu's own choice.
- **Hellwave:** `hw_rounds` registers with `LATCH` and `{ min: 2, max: 12, integer: true }`, `hw_quiet_time` with
  `{ min: 30, max: 120 }`; the clamp in `GameManager.configure()` and the constants in `NewGameSettingsMenu` go (the
  menu reads the range from the variable, mirrored from the worker), and the descriptions drop the numbers. The
  `hw_maxplayers` cap by map stays.
- Both games' `docs/` say how to declare a range if they document `RegisterCvar` (Phase 4 checks).

## Phasing

Each phase leaves `npm test`, `npm run typecheck` and ESLint green and is committed on its own after the developer
says yes.

1. **Declared ranges and the owner's callback** (Design A and B, engine only). `CvarOptions`, clamping in `set()`, the
   warning and printout in `Command_f`, `RegisterCvar`'s fifth parameter on the three engine
   APIs and the `GameInterfaces.ts` re-export, `CvarDescription` and the mirror carrying the range, `Slider`
   defaulting to it, `gl_clear` and `sv_maplist` on `onChange`. No variable declares a range yet except
   in tests. The TODOs at `Cvar.ts:32` and `:220` go.
2. **The latch** (Design C, engine only). `LATCH` replaces `DEFERRED` in `shared/Defs.ts`, `CvarRealmState` with
   `isMapRunning()`, `pending`, `cvar.latched` (`event-bus-docs-sync`: `EngineEvents.ts`, `engineEventTable`,
   `docs/events.md`), `ApplyLatched()` at both map starts, configuration, console, the worker boundary, the three
   `r_envprobe_*` variables flagged. The TODO at `Cvar.ts:121` goes.
3. **The engine's variables** (Design D, engine only). Every range of the Context tables declared, the hand clamps and
   their helpers gone, descriptions trimmed. Browser pass.
4. **The games** (Design E). id1 and Hellwave on their `engine-structure` branches, each committed inside its repo
   first (`submodule-aware-commit`), then the id1 pointer bump. Browser pass with each game.

After Phase 4 G1 item 4 in plan-file-sync.md is marked done. No PR of its own: `engine-structure` carries all of G1.

## Documentation

- `docs/console.md`, "Console Variables": the options object (range, `integer`, `onChange`), what `set()` does with an
  out-of-range or non-numeric value, when to use `onChange` and when the bus. Phase 1. The latch, the `L` column and
  the pending value in `cvarlist`. Phase 2. The old `Cvar.RegisterVariable` paragraph and "The old `string` and
  `value` properties remain for now" are stale: tidied in Phase 1.
- `docs/server-worker.md`: `CvarDescription` carries the range (Phase 1) and the pending value (Phase 2); a sixth sync
  rule for latched variables (Phase 2).
- `docs/events.md` and `source/shared/EngineEvents.ts`: `cvar.latched` (Phase 2, `event-bus-docs-sync`); the
  `cvar.changed` description says it fires for an applied latched value too.
- JSDoc: `Cvar` (constructor, `set`, `min`/`max`/`integer`, `pending`, `ApplyLatched`), `CvarOptions`, `CvarRealmState`,
  the three `RegisterCvar`, `Slider`/`NumberInput` config (`min`/`max` default to the variable's range), `cvarFlags.LATCH`.
  Phases 1 and 2.
- `docs/menu-system.md`: sliders and number fields take their range from the variable. Phase 1, if it documents the
  slider config (check).
- `README.md` feature list: no entry today for console variables; none added (nothing a player sees beyond warnings).
- Games: id1's and Hellwave's `docs/` only if they document `RegisterCvar` or the menu limits (Phase 4 checks).

## Testing

- **Phase 1:** `test/common/cvar.test.ts`: `set()` clamps from every path (console, `Cvar.Set`, `toggle`, `reset`),
  integer truncation, `NaN` refused with the old value kept, a warning only for typed input, the printout lists the
  range, `onChange` fires once per change after the value is stored and before the bus events, and not when the value
  stays. `test/server/server-cvar-sync` and `server-cvar-mirror` tests: the range crosses and the page's copy clamps.
  A menu test: a `Slider` without `min`/`max` on a ranged variable takes the variable's range; one with them keeps its
  own. The existing `gl_clear` and `sv_maplist` behavior stays covered (find or add a test that toggles each).
- **Phase 2:** `cvar.test.ts`: a latched `set()` leaves `value`, sets `pending`, publishes `cvar.latched` and not
  `cvar.changed`; setting the value in effect clears `pending`; `ApplyLatched()` applies, fires `onChange` and
  `cvar.changed`; no latching without a realm state or while no map runs; `WriteVariables` writes the pending value.
  A server test: a latched game variable set while a map runs is seen by the next map's `init()`. A savegame test:
  a saved value of a latching variable is in effect after `restore`. `test/server/server-cvar-realms.test.ts`: a
  latched change on the page reaches the worker, latches there, and the page shows both values.
- **Phase 3:** a test per removed hand clamp only where the behavior is not already covered by Phase 1's (one test that
  `fov`, `gamma` and `volume` keep their limits through `set()` is enough); existing renderer tests stay green with
  the inline guards gone. Browser pass (one run, `browser-ui-verification`): `fov 200`, `gamma 2`, `volume 5`,
  `viewsize 10` in the console end clamped with a warning; the options page sliders still move over their whole
  range; `r_envprobe_max 64` during a map shows the pending value and takes effect after `map e1m2`.
- **Phase 4:** id1: `skill 7` ends `3` without the init clamp (a game test). Hellwave: its menu test reads the limits
  from the variables, `hw_rounds` set during a map applies on the next. Browser pass with each game's new-game menu.

## What actually shipped in Phase 1 (2026-12-20)

Run in the same session that wrote the plan, at the developer's request ("commit and start working on"), as
collision-to-common.md did with its Phase 2.

**Shipped** (committed as `bc7f1f33` on `engine-structure`):

- [Cvar.ts](../source/engine/common/Cvar.ts): `CvarOptions` (`min`, `max`, `integer`, `onChange`), the constructor's
  fifth parameter, getters `min`, `max`, `integer`, `numeric`, `describeRange()`. `set()` runs the value through
  `#constrain` (parse, `NaN` refused, `Math.trunc` for `integer`, clamp, stored as `String(number)`), then calls
  `onChange` and publishes the two bus events; the string conversion moved to `#stringOf`. `Command_f` prints
  `- Takes <range>.` and warns through `#warnIfConstrained`. The constructor asserts a non-empty range and a
  registration value inside it. The TODOs at `:32` (hooks) and `:220` (clamping) are gone; the `DEFERRED` TODO stays
  for Phase 2.
- `RegisterCvar(name, value, flags, description, options)` on `CommonEngineAPI`, `ServerEngineAPI`, `ClientEngineAPI`
  (JSDoc says what the options are for); `CvarOptions` re-exported from `source/shared/GameInterfaces.ts`. No game code
  changed.
- `CvarDescription` ([ServerWorkerProtocol.ts](../source/engine/common/ServerWorkerProtocol.ts)) carries `min`, `max`,
  `integer`; `ServerCvarSync.#describe` fills them, `ServerCvarMirror.register` builds the page's copy with them.
- `Slider` ([MenuItem.ts](../source/engine/client/menu/MenuItem.ts)): `min`/`max` are getters now, the config's value,
  else the variable's, else 0/1, looked up at use.
- `gl_clear` ([GL.ts](../source/engine/client/GL.ts)) and `sv_maplist` ([Server.ts](../source/engine/server/Server.ts))
  use `onChange`; their bus subscriptions are gone. `sv_maplist`'s callback lost its special case for an empty string
  (splitting `''` and dropping empty entries gives the same empty list).

**Deviations:** `NumberInput` is unchanged (it has no variable, see Design A); `Toggle_f` and `Reset_f` do not warn
(Design A says why). Both are written into Design A and the Phasing.

**Tests:** `test/common/cvar.test.ts`, "declared range" (every path clamps, `integer` truncates toward zero, `NaN`
refused with no event and one warning, warning only for typed input that was changed, the printout, a variable without
a range stays free-form) and "onChange" (once per change, after the value is stored, before the bus; not for a refused
value or one clamped to the value in effect). `test/client/menu-item.test.ts`: a `Slider` without a range spans its
variable's, one with a range keeps it. `test/client/server-cvar-mirror.test.ts`: the page's copy keeps the server's
range and forwards the clamped value. `test/server/server-cvar-sync.test.ts`: `describe` carries the range, `apply`
clamps and answers with the kept value. `test/server/server.test.ts`: `sv_maplist` cycles `sv_nextmap` (it had no test;
by reading, it fails if the callback does not run: the list stays empty and `sv_nextmap` is never set; not run
against the old code). `test/server/server-worker-runtime.test.ts` updated for the new fields. No test for
`gl_clear`'s callback (it needs a GL context; one line). Last run: `npm run typecheck` 0 errors, `npm test` 3960 of
3960, ESLint clean on every changed file.

**Verification:** no browser run. Nothing a player sees changed: every slider in both games passes its own range, and
no variable declares one yet. `gl_clear 1` turning the background magenta is worth a look in Phase 3's browser pass.

**Docs:** `docs/console.md` (sections "Ranges", "Reacting to a change", "Variable commands"; the stale
`Cvar.RegisterVariable` and "old properties" remarks gone), `docs/server-worker.md` (the mirror keeps the range, rule 5
covers ranges), `docs/menu-system.md` (`Slider` row), JSDoc as listed.

**Left open:** nothing for Phase 2 to do first. Phase 2 changes `Command_f`'s warning when a latched value is pending
(the warning compares with `value`, which a latch leaves alone).

## What actually shipped in Phase 2 (2026-12-20)

Run in a fresh session; the tree matched the plan at `ae55a751` (Phase 1 in `bc7f1f33`, nothing uncommitted but
Hellwave, which the outer repo does not track).

**Shipped** (committed as `48baba01` on `engine-structure`):

- `cvarFlags.DEFERRED` is `cvarFlags.LATCH` (`32`, [shared/Defs.ts](../source/shared/Defs.ts)); no game used the old name.
- [Cvar.ts](../source/engine/common/Cvar.ts): `CvarServerState` is `CvarRealmState` with `isMapRunning()`, installed as
  `Cvar.realmState` (was `serverState`) by [ClientHost.ts](../source/engine/client/ClientHost.ts)
  (`clientRuntimeState.worldmodel !== null`), [createServerWorker.ts](../source/engine/bootstrap/createServerWorker.ts)
  and [DedicatedHost.ts](../source/engine/bootstrap/DedicatedHost.ts) (`sv.server.active`). `pending` getter. `set()`
  constrains, then latches (`#latch`: pending, or none when it equals the value in effect; `cvar.latched` when that
  changed) or applies (`#apply`: drops the pending value, stores through `#store`, which calls `onChange` and publishes
  `cvar.changed`; a dropped pending value with no change of the value is published as `cvar.latched`, so the
  configuration hears of it). `Cvar.ApplyLatched()`. `mirror(value, pending)` for the worker mirror (no range, no
  latch). `Command_f` prints `"x" is "128", "64" on the next map` and `- New values wait for the next map.`;
  `#warnIfConstrained` compares with the pending value; `Toggle_f` toggles and `Reset_f` compares and reports the
  pending value (`... on the next map`); `cvarlist` has a sixth flag column `L` and shows `128 -> 64`; `WriteVariables`
  writes the pending value. The `DEFERRED` TODO is gone.
- `cvar.latched` (name): `EngineEventMap` and `engineEventTable` (`PAGE_ONLY`: no game bus, not forwarded by the worker's
  event forwarding, which the cvar sync does itself) in [EngineEvents.ts](../source/shared/EngineEvents.ts), a row in
  [docs/events.md](../docs/events.md); the `cvar.changed` rows say an applied latched value counts.
- `Cvar.ApplyLatched()` first thing in `Server.SpawnServer` and in `parseServerData` right before `R.NewMap()`.
  [Host.ts](../source/engine/common/Host.ts) writes the configuration on `cvar.changed` and `cvar.latched` for an
  archived variable (`Host.#writeConfigurationFor`).
- Worker boundary: `CvarDescription` and `cvar-changed` carry `pending`
  ([ServerWorkerProtocol.ts](../source/engine/common/ServerWorkerProtocol.ts)). `ServerCvarSync` reports on both events
  and answers `apply` with both values. `ServerCvarMirror` forwards on both events (`pending ?? string`), registers a
  copy with the pending value, and `remoteChanged(name, value, pending)` uses `Cvar.mirror`.
  `WorkerServerController` passes `pending` through, also into the descriptions it keeps before the console is
  attached.
- `r_envprobe_max`, `r_envprobe_spacing`, `r_envprobe_blend_distance` have `LATCH`; their descriptions lost "Takes effect
  on the next map". `r_envprobe` is unchanged.
- `.github/instructions/code-style-guide.instructions.md` names `Cvar.realmState` as a hook example.

**Deviations:**

- `ServerCvarMirror.remoteChanged` puts the worker's value on a **shared** variable (both realms register it) through
  `mirror()` too, so the page's own range no longer clamps a value the worker reports (Phase 1 went through `set()`). The
  worker's value is the one that counts once the two have met, and Phase 3 makes the declarations of shared variables
  agree where there is one; nothing shared declares a range today.
- The page's `ApplyLatched()` at its map start also applies the pending value of a page copy of a server-owned
  variable, which the mirror then sends to the worker. The worker applied it already in `SpawnServer` and answers with
  the same value, so this is a harmless extra message; whichever report arrives first, both sides end on the worker's
  value. Not worth a special case in `Cvar`, which does not know about the mirror.
- Design C says `reset` latches like any `set()`; `Reset_f` also skips a variable whose pending value (not only its
  value) is the registration value, and prints the pending value it set.

**Tests:** `test/common/cvar.test.ts`, "latch" (12 tests: latched `set()` publishes `cvar.latched`, not `cvar.changed`,
and calls no `onChange`; the value in effect drops the pending value, quietly when nothing waited; the range applies to a
latched value; `ApplyLatched()` once, `onChange` and `cvar.changed`; no latch without a map or without a realm state; a
value set after the map is gone replaces the pending one, and dropping it is announced; `WriteVariables`; the printout;
the warning by the pending value; `toggle` and `reset`; `cvarlist`). `test/server/server.test.ts`, "SV.SpawnServer": a
latched game variable is in effect at `server.spawning`, which is before the game is loaded (the game's `init()` itself
needs a whole map; `createServerStoppingAtMapLoad` in `test/support/fixtures.ts` stops `SpawnServer` where it clears
the model cache). `test/server/server-savegame.test.ts`: a saved value of a latched variable is in effect after
`restore` while a map runs. `test/server/server-cvar-realms.test.ts`, "a latched variable (LATCH)" (6 tests against a
real worker: a change on a page that runs a map waits on both sides and is in `config.cfg`; the server's next map puts
it in effect on the page; a change on a page without a map applies there, is latched by the worker and put right;
dropping the pending value on the page drops it on the worker; the game's latched change reaches the page with both
values; a pending value from before `attachConsole` is there when it is). New fixtures: `useRealmStateOf`,
`createServerStoppingAtMapLoad`, `SpawnStopped`; `test/support/serverCvarRealm.ts` registers a latched `hw_rounds` and
has `pending` and `start-map` probes. Existing tests updated for `realmState` and the new `pending` fields. Last run:
`npm run typecheck` 0 errors, `npm test` 3980 of 3980, ESLint clean on every changed file.

**Verification:** no browser run. Not covered by a unit test: the client's `ApplyLatched()` before `R.NewMap()` (driving
`parseServerData` that far needs a whole precache); Phase 3's browser pass already has `r_envprobe_max 64` during a map,
which must show the pending value and take effect after `map e1m2`. `cvarlist r_envprobe` there should show `L`.

**Docs:** `docs/console.md` ("The latch", the `L` column and the pending value in "Variable commands"),
`docs/server-worker.md` (the mirror keeps the pending value, sync rule 6), `docs/events.md` (`cvar.latched`, the
`cvar.changed` rows), JSDoc on `Cvar` (class, `realmState`, `pending`, `set`, `mirror`, `ApplyLatched`,
`WriteVariables`, `Cvarlist_f`), `CvarRealmState`, `CvarDescription.pending`, `ServerCvarSync`, `ServerCvarMirror`,
`cvarFlags.LATCH`.

**Left open:** nothing for Phase 3 to do first. Phase 4 flags `hw_rounds` with `LATCH` (Design E).

## What actually shipped in Phase 3 (2026-12-20)

Run in a fresh session; the tree matched the plan at `0dc45442` (Phase 2 in `48baba01`, nothing uncommitted but
Hellwave, which the outer repo does not track).

**Shipped** (committed as `56e5dc9f` on `engine-structure`):

- Declarations ([RendererCvars.ts](../source/engine/client/renderer/resources/RendererCvars.ts),
  [ViewCvars.ts](../source/engine/client/view/ViewCvars.ts), [Sound.ts](../source/engine/client/Sound.ts)):
  `volume`, `bgmvolume` 0..1; `gamma` 0.5..1; `viewsize` 30..120; `fov` 10..170; `r_envprobe_occlusion`, `_ambient`,
  `_probelight` 0..1; `r_envprobe_blend_distance` ≥ 0; `r_envprobe_faces` 1..6, `_variants` 1..8, `_size` 32..256, all
  integer; `r_refraction` ≥ 0; `r_bloom_sky_strength`, `_dlight_strength`, `_specular_strength` ≥ 0;
  `r_bloom_downsample` 1..8 integer; `r_refractreflect_scale` 0.125..1; `r_planar_reflections` 0..4 integer.
- **The `r_*` debug and mode variables with an integer range**, each from its description or enum: `r_fog_mode` -1..2,
  `r_speeds` 0..3 (`SpeedsMode`), `r_bloom_debug` 0..4, `r_ssr_debug` 0..3, `r_envprobe_debug` 0..5,
  `r_planar_reflections_debug` 0..1. On/off switches (`r_bloom`, `r_ssr`, `r_envprobe_parallax`, `r_interpolation`, ...)
  stay free-form.
- Hand clamps gone: the every-frame write-backs in `Sound.Update`, `CDAudio.Update`, `FrameUniforms.Upload` and
  `Viewport.Recalculate`; the inline guards in `EnvProbes` (blend distance, occlusion, ambient), `MaterialBinder`
  (`#cvarInRange`), `EnvProbeBaker` (faces, variants), `BrushModelRenderer` (refraction), `ScreenSpaceReflections`
  (`>> 0`). Removed with them: `MIN_SIZE`/`MAX_SIZE` and `MAX_VARIANTS` (`EnvProbeBaker`), `MIN_SCALE`/`MAX_SCALE` and
  `#scaleOf` (`PlanarReflections`), `MAX_PLANAR_REFLECTIONS` and `PlanarSelection.Budget`, `resolveBloomDownsample`
  and `resolveBloomDebugMode` (`BloomEffect`; `getBloomBufferSize` and `getBloomDebugPreviewItems` take the value as
  it is), `resolveBrushBloomContributionStrength` (`BrushModelRenderer`), `resolveSkyBloomEmissiveScale` (`Sky`).
  `EnvProbeBaker.SizeOf` keeps only the power-of-two rounding.
- Descriptions dropped the numbers the printout shows (`r_bloom_downsample`, `r_planar_reflections`,
  `r_refractreflect_scale`, `r_envprobe_size`, `_variants`, `_occlusion`, `_ambient`, `_probelight`).
- `host_refreshrate` unchanged, as Design D says. No ranged variable is registered by both realms (checked), so no
  shared declarations had to be made to agree.

**Deviations:**

- `Cvar.set()` on a numeric variable now refuses any value that is not finite, not only `NaN` (`1e999` and `Infinity`
  parse to `Infinity`, which a variable with only a lower limit kept). The `r_bloom_*_strength` readers guarded
  against it; without this their guards could not go. `Command_f` warns `takes a number` for it as for `NaN`.
  `docs/console.md` says so.
- `resolveBloomDownsample` was meant to shrink (Design D), but it did nothing besides the clamp, so it went entirely.

**Tests:** removed the tests of the removed helpers and hand clamps (`bloom-effect`, `brush-model-renderer`, `sky`,
`planar-selection`, `env-probes`, `frame-uniforms`, `viewport`); `env-probe-baker`'s `SizeOf` test checks the
rounding only, `material-binder`'s probe-light test no longer feeds an out-of-range value. Added three tests that drive
the real registration and set out-of-range values: `test/client/viewport.test.ts` "the view variables" (`fov`,
`viewsize` through `viewCvars.register()`), `test/renderer/renderer-init.test.ts` (`gamma` after `R.Init()`),
`test/client/sound.test.ts` "Sound.Init" (`volume`, `bgmvolume`; Node has no `AudioContext`, so `Init` registers and
returns). Each fails if its declaration is lost, now that no reader clamps (by reading; not run against a tree without
the declarations). Last run: `npm run typecheck` 0 errors, `npm test` 3967 of 3967, ESLint clean on every changed file.

**Verification:** one browser run (`browser-ui-verification`, headless Chromium, software GL, id1 e1m1), verified:

- `fov 200`, `gamma 2`, `volume 5` and `viewsize 10` end 170, 1, 1 and 30, each with the warning (`"fov" set to "170",
  it takes 10 to 170`). The view at size 30 is drawn correctly. `fov foo` warns `takes a number, stays "90"`.
- `r_bloom_downsample 0`, `r_planar_reflections 9` and `r_speeds 7` end 1, 4 and 3 with the warning. The printout has
  `- Takes 1 to 8, whole numbers.`
- id1's options sliders reach both ends: `viewsize` 30..120, `gamma` 0.5..1 (inverted), `bgmvolume` and `volume` 0..1.
- `gl_clear 1` (Phase 1): the GL clear color reads `1,0,1,1` and the border around a size-30 view is magenta;
  `gl_clear 0` goes back to black. Outside the map with noclip the void stayed black. That was not pursued: the clear
  color itself is right.
- The latch (Phase 2 leftover): during the map, `r_envprobe_max 64` prints `"r_envprobe_max" is "128", "64" on the
  next map` and `- New values wait for the next map.`, and `cvarlist r_envprobe` shows `L` and `128 -> 64`. After
  `map e1m2` it is `64` with no pending value, so the client's `ApplyLatched()` before `R.NewMap()` works.

Not checked: sound output (only the values), the other ranged `r_*` variables beyond those named, real-GPU look.

**Docs:** `docs/console.md` ("Ranges": a value that is not a finite number is refused); JSDoc of `Cvar.set`,
`EnvProbeBaker.SizeOf`, `getBloomBufferSize`, `Viewport.Recalculate`, the `budget` parameters in `PlanarSelection` and
`PlanarReflections`. The plan's Documentation section lists nothing else for this phase.

**Left open:** nothing for Phase 4 to do first. Phase 4 drops id1's slider limits that equal the variable's range:
`Slider` already takes `min`/`max` from its variable when the config gives none (Phase 1).

## What actually shipped in Phase 4 (2026-12-20)

Run in a fresh session; the tree matched the plan at `c507a072` (Phase 3 in `56e5dc9f`; id1 on `engine-structure` at
`607a292`, later G1 commits on top of `d583f12`; Hellwave clean on `main` at `977c18b`, its `engine-structure` branch
created from there).

**Shipped** (committed on `engine-structure`: id1 `cfcd494`, Hellwave `2d14848`, and the outer repo's commit that
carries this log, the id1 pointer and plan-file-sync.md):

- **id1** ([GameAPI.ts](../source/game/id1/GameAPI.ts)): `skill` registers with `{ min: 0, max: 3, integer: true }`;
  the clamp in `init()` is gone, the coop rule next to it stays. [client/Menu.ts](../source/game/id1/client/Menu.ts):
  the `viewsize`, `gamma`, `bgmvolume` and `volume` sliders lost their `min`/`max` (`Slider` takes the variable's);
  `sensitivity` keeps 1..11.
- **Hellwave** ([GameAPI.ts](../source/game/hellwave/GameAPI.ts)): `hw_rounds` registers with `SERVER | LATCH` and
  `{ min: 2, max: 12, integer: true }`, `hw_quiet_time` with `{ min: 30, max: 120 }`; their descriptions lost the
  numbers and "Must be set before the map starts" (the printout says both). `GameManager.configure()` takes
  `game.rounds` as it is. [NewGameSettingsMenu.ts](../source/game/hellwave/client/menu/NewGameSettingsMenu.ts): the
  `ROUNDS_*` and `QUIET_TIME_*` constants are gone; `onEnter` copies `min`/`max` of `hw_rounds` and `hw_quiet_time`
  onto the two `NumberInput`s and loads their values through `#nextGameValue` (the pending value if there is one).
  `hw_maxplayers` keeps its cap by map.

**Deviations:**

- **The menu shows `hw_rounds`'s pending value**, not only the value in effect (`#nextGameValue`). Without it, a
  `hw_rounds 4` typed during a game showed 10 on the New Game page, and Start without a change left 4 waiting, so the
  next game had 4 rounds while the page had said 10.
- **No fallback when `hw_rounds` or `hw_quiet_time` is missing**: the defaults (`ROUNDS_DEFAULT`,
  `QUIET_TIME_DEFAULT`) were constants of the same kind. The game registers both at boot in every realm
  (`ClientHost.Boot` runs `GameModule.Init` for an in-thread server, or starts the worker and calls `attachConsole()`
  before the menus are used), so the page reads them with `!`. The `sv_public` and `hw_maxplayers` fallbacks were left
  as they were.
- **Behavior change from the latch, as Q2 decided**: a `hw_rounds` set in a map while it waits for players used to
  be taken by the game started on that map (`#initGame` calls `configure()`); now it waits for the next map, as the
  New Game page does it anyway (`disconnect`, then `map`).
- id1's client test mock (`test/client/fixtures.ts`): `MockCvar` has `min`, `max` and `pending`, and `RegisterCvar`
  takes the options, for Hellwave's menu test.

**Tests:** id1 `test/core/game-api.test.ts`: "init normalizes guaranteed cvars in place" is now "init lets coop win
over deathmatch" (the skill part went with the clamp); new "ServerGameAPI.Init" runs the real `Init` with a real
`Cvar` and sets `skill` to `7`, `-1`, `2.9` (ends `3`, `0`, `2`). Hellwave `test/hellwave-game-api.test.ts`: new
"Hellwave ServerGameAPI.Init" (real `Init` and `Cvar`, a map running: `hw_rounds 1` waits as `2` and `configure()`
keeps 10; after `ApplyLatched()` `configure()` takes 2); the lifecycle test takes the round limit from `hw_rounds` (6)
instead of expecting a clamp. `test/client/menu/new-game-settings-menu.test.ts`: the rig registers both variables with
their ranges as the game does at boot; new "keep to the range their variables declare" (ranges that are not the
game's, 3..7 and 45..75) and "shows the rounds waiting for the next map"; removed "defaults to 10 rounds ... when the
cvars have never been set" (a missing variable cannot happen at boot, see above) and "Quiet Time field is bounded to
30-120 seconds" (replaced). Each new test fails without what it covers (by reading; not run against the old code). Last run:
`npm run typecheck` 0 errors, `npm test` 3969 of 3969, ESLint clean on every changed file.

**Verification:** two browser runs (`browser-ui-verification`, headless Chromium, software GL), both verified:

- **id1** (its own production build and dedicated server in a scratch folder, since the running watch build is baked
  for Hellwave): the options sliders reach both ends by keyboard (`viewsize` 30 and 120, `gamma` 1 and 0.5 inverted,
  `sensitivity` 1 and 11, `bgmvolume` and `volume` 0 and 1). On e1m1, `skill 7`, `skill 1.7`, `skill -2` end `3`, `1`,
  `0` with the warning; `skill` prints `- Takes 0 to 3, whole numbers.`
- **Hellwave** (the running watch build, current with the tree): on the New Game settings page Rounds stops at 2 and
  12, Quiet Seconds at 30 and 120. Without a map `hw_rounds 1` and `20` end `2` and `12` with the warning, the printout
  has the range and `- New values wait for the next map.`, `hw_quiet_time 10` ends `30`. In a map `hw_rounds 4`
  shows `"10", "4" on the next map` and `cvarlist hw_` `L` and `10 -> 4`; the New Game page then shows 4, and after
  Start without a change the new map has `hw_rounds` 4 with no pending value.

Not checked: mouse clicks and drags on the sliders and number fields (keyboard only; pointer input is not real in
headless Chromium), typing digits into a number field, a `skill` given on the command line before the server starts,
Hellwave multiplayer (the master server was not running).

**Docs:** none in the games: neither id1's `README.md` nor Hellwave's `docs/` documents `RegisterCvar` or the menu
limits (checked). JSDoc of `NewGameSettingsMenu.build` (the fields' range comes from the variables) and
`#nextGameValue`.

**Left open:** nothing in this plan.

## Open questions

None left: Q1 to Q5, D1 and D2 are decided.

# Collision moves out of `server/physics/`: one narrow phase for both realms, typed on a contract

## Status

Planned 2026-12-20. G1 design item 3 in [plan-file-sync.md](plan-file-sync.md) (picked by the developer as the
second design item after the game entity contract, 2026-12-20).

- **Branch:** `engine-structure` (all of G1 is on one branch, plan-file-sync.md decision 3). Engine only: no game
  imports any of this (games reach collision through `ServerEngineAPI`/`ClientEngineAPI` traces, unchanged here), so
  neither `source/game/id1` nor Hellwave needs a branch.
- **Decided 2026-12-20:** Q1 and Q2 (see "Decisions").
- **Done: all four phases.** Phase 1 (2026-12-20), committed on `engine-structure`; Phase 2 (2026-12-20, run in the
  same session as Phase 1 at the developer's request), committed on `engine-structure`; Phase 3 (2026-12-20, a fresh
  session), committed on `engine-structure`; Phase 4 (2026-12-20, a fresh session), committed on
  `engine-structure`. See "What actually shipped in Phase N". G1 item 3 in
  [plan-file-sync.md](plan-file-sync.md) is marked done.
- **Next:** nothing left in this plan. No PR of its own: `engine-structure` carries all of G1 and stays open
  (plan-file-sync.md decision 3). Follow-ups found in Phase 4 are listed under its "Left open"; none blocks anything.
- **Live check (developer, 2026-12-20, after Phase 3):** succeeded. Shooting enemies and the rest worked; this closes
  the paths Phase 2's headless run could not cover (decals, the client's entity traces, mouse-driven play).
- Line references in "Context" and "Design" are as of `8e638ca0`. Since then `ServerCollisionSupport.ts` was split
  (Phase 1), `ServerCollision.ts` split into `common/collision/EntityCollision.ts` and the broad phase, and
  `client/ClientCollision.ts` deleted (Phase 2); the phase logs say where everything went.

## Context

Researched 2026-12-20 from the code at `8e638ca0`. Nothing was run.

### The client imports the server's collision

[Track E](track-e-collision-and-movement.md) gave each realm its own `CollisionModelSource` and took the stand-in
`Server` out of `ClientCollision` (it passes a `CollisionHost` now). It left the files where they were, in
`server/physics/`, and noted the last cast as "left for later". Three client files import server collision code:

| Client file | What it takes from `server/physics/` |
| :-- | :-- |
| [ClientCollision.ts:9-13](../source/engine/client/ClientCollision.ts#L9-L13) | `CollisionPlane`, `CollisionTrace` (`ServerCollisionSupport.ts`), `ServerCollision`, legacy `pointContents` (`ServerLegacyHullCollision.ts`) |
| [ClientEntityPhysics.ts:3](../source/engine/client/ClientEntityPhysics.ts#L3) | `type CollisionTrace` |
| [BrushEnvProbeWorld.ts:4](../source/engine/client/renderer/lighting/BrushEnvProbeWorld.ts#L4) | `type CollisionTrace` |

Ten test files import from `server/physics/ServerCollision*.ts` as well (`test/support/fixtures.ts`,
`test/physics/{server-physics,server-movement,server-collision,collision-regressions,hull-traversal}.test.ts`,
`test/client/{client-entity-physics,client-entities}.test.ts`, `test/common/game-apis.test.ts`,
`test/server/server-collision-model-source.test.ts`). The boundary test
([engine-boundaries.test.ts](../test/common/engine-boundaries.test.ts)) forbids only `client/` → `server/Server.ts`, so
nothing stops more of this.

### What is in `server/physics/` and who needs it

| File | Lines | Used by the client | Notes |
| :-- | --: | :-- | :-- |
| `ServerCollisionSupport.ts` | 1228 | yes | `CollisionTrace`, `CollisionPlane` (results, used everywhere); the collision states and triangle adapters (narrow phase); `MoveClip` (broad phase, server only, [:890](../source/engine/server/physics/ServerCollisionSupport.ts#L890)) |
| `ServerCollision.ts` | 1023 | yes, the narrow phase | narrow phase, static-world queries, `traceModelAtRest`, and the broad phase (`_createMoveClip`, `clipToLinks`, `move`, `testEntityPosition`, touch filtering, [:795-1023](../source/engine/server/physics/ServerCollision.ts#L795-L1023)) |
| `ServerLegacyHullCollision.ts` | 20 | yes | `pointContents` through clipnode hulls |
| `ServerCollisionModelSource.ts` | 44 | no | the server's model source (Track E); stays |
| `GroundSupport.ts`, `Defs.ts` | 81, 44 | no | server movement and `Navigation`; stay |
| `ServerArea.ts`, `ServerMovement.ts`, `ServerPhysics.ts`, `ServerClientPhysics.ts` | | no | server only; stay |

`common/collision/` already exists: `BrushTrace`, `Hull`, `EntityHulls`, `BrushHullCompatibility`,
`BrushHullDiagnostics`, `CollisionContracts` (the `Pmove` contracts).

### What the narrow phase reads of an entity

`ServerCollision` and the collision states are typed on `ServerEdict` throughout. The client gets the narrow phase by
casting its target ([ClientCollision.ts:48](../source/engine/client/ClientCollision.ts#L48),
`target as unknown as ServerEdict`) and building a `ServerCollision` with an empty entity list and no tree
([:57-63](../source/engine/client/ClientCollision.ts#L57-L63)).

What the code actually reads, split by phase:

- **Narrow phase** (`clipMoveToEntity`, the states, `EntityHulls.forEntity`): `num` (a debug message), and of
  `entity`: `modelindex`, `classname` (a warning), `solid`, `origin`, `angles`, `mins`, `maxs`, `movetype` (an
  assertion in `EntityHulls`), `frame`. The client's `ClientEdict` has all of them.
- **World identity:** `ent === this.sv.server?.edicts?.[0]` ([:93](../source/engine/server/physics/ServerCollision.ts#L93),
  [:316](../source/engine/server/physics/ServerCollision.ts#L316)). `CollisionModelSource.getWorldEntity()` answers the
  same on the server and `null` on the client, where `edicts` is empty anyway.
- **Time:** `this.sv.server?.time` for alias-model frame interpolation ([:694](../source/engine/server/physics/ServerCollision.ts#L694)).
- **Broad phase only:** `entity.flags`, `entity.size`, `entity.owner`, `equals`, `sv.server.edicts[0]` for the move
  clip, `sv.area.tree` ([:928-1023](../source/engine/server/physics/ServerCollision.ts#L928-L1023)).

`ServerEdict` is also type-imported into `common/` already: [EntityHulls.ts:1](../source/engine/common/collision/EntityHulls.ts#L1)
and [CollisionModelSource.ts:1](../source/engine/common/CollisionModelSource.ts#L1). Phase 3 removes both.

Server code reads the hit entity back from a trace in about 12 places (`trace.ent.entity` in `Edict.ts`,
`ServerMovement.ts`, `ServerPhysics.ts`, `GameApiSupport.ts`). It needs a `ServerEdict` there, with the game's entity
methods.

### Duplicate code on the client

`ClientCollision.pointContents` and `traceStaticWorldLine` repeat `ServerCollision.staticWorldContents` and
`traceStaticWorld` with hull 0 and point extents: the same legacy-hull fallback, the same current-to-water folding, the
same zero-length position test (`_traceBrushModel`'s `start.equals(end)` branch,
[:373](../source/engine/server/physics/ServerCollision.ts#L373)). `test/client/client-collision.test.ts` pins the
client's behavior (no world, legacy hulls only, brush world, zero-length trace, entity traces).

Unused or nearly unused aliases on `ServerCollision`: `worldContents` and `traceWorld` (no callers),
`traceWorldLine` (2 callers, also on `ClientCollision`), `pointContents` (an alias of `staticWorldContents`).

## Decisions

Settled with the developer on 2026-12-20:

1. **(Q1) Scope:** all three steps: move the shared files to `common/collision/`, split `ServerCollision` into a
   shared narrow phase and a server broad phase (the client's duplicate static-world code goes), and a typed contract
   so the client's cast and every `server/` import in `common/collision/` go.
2. **(Q2) Trace type:** generic on the edict. `CollisionTrace<TEdict extends CollisionEdict>`, produced by
   `EntityCollision<TEdict>`; the server works with `CollisionTrace<ServerEdict>`, the client with
   `CollisionTrace<ClientCollisionTarget>`. No casts; the type argument is erased, so the hot path pays nothing.

Taken while planning (the developer can overrule at the start of the phase):

3. **`ServerCollision extends EntityCollision<ServerEdict>`** (Phase 2), one level deep. The server's static-world
   queries have about 60 callers (`staticWorldContents` 28, `traceStaticWorldLine` 27, `traceStaticWorld` 8, ...).
   With composition they would all change to `collision.world.…`, or `ServerCollision` would need forwarders, which
   the code style rules out. The broad phase really is "the narrow phase plus entities in a tree", so a subclass
   states it honestly.
4. **`MoveClip` stays on the server**, in a file of its own (`server/physics/MoveClip.ts`).

Taken in Phase 2 (2026-12-20):

5. **One contents query, `pointContents(point)`.** `staticWorldContents` and the `hullNum` parameter went: no caller
   passed a hull number, and with one the query only skipped the brush path while still reading hull 0. The 7 server
   callers of `pointContents` stayed; `ServerEngineAPI.DetermineStaticWorldContents` and the tests moved over.
   `worldContents`, `traceWorld` and `traceWorldLine` went too (`traceWorldLine`'s caller,
   `ClientEngineAPI.Traceline`, and the test mocks moved to `traceStaticWorldLine`). `traceStaticWorld` keeps its
   `hullNum`.
6. **(Developer, 2026-12-20) The `_` members tests reach into are deferred.** About 30 test sites in
   `server-collision.test.ts` and `collision-regressions.test.ts` call or monkey-patch `_getEntityCollisionState`,
   `_traceBrushModel`, `_clipMoveToHullState`, `_clipMoveToEntityWithState`, `_createTriangleTraceContext`,
   `_shouldSkipTouch` and `_traceTouch`. They kept their names and stay public, so the server tests ran unchanged
   against the split (the proof it changed nothing). Follow-up after Phase 3: make them protected, with test
   subclasses that override them, and public methods where a test checks which state is chosen.

   **(Developer, 2026-12-20, after Phase 3) Approach picked:** protected members and one test subclass for the sites
   that replace a method, and testing through the public API wherever that is cheap (Design F, Phase 4). Rejected:
   public API only everywhere (some regression cases came from real maps and are hard to rebuild in code), injecting
   the trace backends as strategies (a refactor of the narrow phase just for the tests), leaving it (breaks the
   code style's "Boundaries" rule).
7. **`ClientCollision.ts` is gone**, it had nothing of its own left. `ClientCollisionTarget` and
   `createClientCollision(modelSource)` live in `ClientPhysics.ts` next to `clientCollision`; `ClientEngineAPI`'s
   duplicate `ClientTraceEntityAdapter` became `ClientCollisionTarget`. `scripts/measure-probe-influence.mts` and the
   test build through the factory.

Taken in Phase 3 (2026-12-20):

8. **`CollisionEdict` is `{ entity: CollisionEntity | null }`, no `num`.** Design E listed `num`; Phase 2 moved its
   only narrow-phase reader (the debug log of a point trace hit) into `ServerCollision`, so by the design's own rule
   (fields only the broad phase reads stay off) it went. `ClientCollisionTarget` lost `num` and `equals` with it:
   nothing read them.
9. **No default type argument**, on `CollisionTrace`, `CollisionModelSource` or `EntityCollision`. A default of
   `CollisionEdict` would let a server site that forgets `<ServerEdict>` compile and lose its type silently, which
   the design ruled out; without one, forgetting is a compile error. About 20 source sites name the edict. Code
   that does not care about it says `<CollisionEdict>` (`EntityHulls`, `BrushEnvProbeWorld`,
   `CollisionTriangle.fromTraceContext`).

## Goals

- Nothing under `client/` imports anything from `server/physics/`; a boundary test keeps it so.
- Nothing under `common/collision/` (and `common/CollisionModelSource.ts`) imports anything from `server/`, type
  imports included.
- One implementation of the narrow phase and of the static-world queries, used by both realms.
- No casts between client and server edicts in collision code.
- No change in behavior: every trace answers exactly as before.

## Non-goals (this pass)

- Entity physics on the client (toss, push, step: `ServerPhysics`). They stay server-only
  ([client-entity-architecture.md](client-entity-architecture.md) owns that question).
- `Pmove`'s own `Trace` and `PlayerCollisionWorld`/`PlayerCollisionEntity`: a separate, already shared path.
- The entity broad phase (`ServerArea`'s octree): it stays where it is and how it is.
- `GroundSupport`, `server/physics/Defs.ts`: server only, they stay.
- Anything a game sees: `ServerEngineAPI.Traceline`, `ClientEngineAPI.Traceline` and their result shapes do not
  change.
- Renaming the client's `traceStaticWorldLine`/`pointContents` call sites beyond what the merge needs.

## Design

### A. New files in `common/collision/` (Phase 1)

Split `ServerCollisionSupport.ts` along what uses it, and move the legacy hull helper:

| New file | Contents (from) |
| :-- | :-- |
| `common/collision/CollisionTrace.ts` | `CollisionTrace`, `CollisionPlane`, `CollisionTraceOptions`, `CollisionPlaneSource` (`ServerCollisionSupport.ts`) |
| `common/collision/CollisionStates.ts` | `CollisionState`, `TriangleCollisionState`, `Mesh`/`Alias`/`Skeletal`/`Brush`/`HullCollisionState`, the triangle adapters, the triangle spatial index and its caches, `TriangleTraceContext`, `CollisionTriangle` (`ServerCollisionSupport.ts`) |
| `common/collision/LegacyHullCollision.ts` | `pointContents` (`ServerLegacyHullCollision.ts`) |
| `server/physics/MoveClip.ts` | `MoveClip` (`ServerCollisionSupport.ts`) |

`ServerCollisionSupport.ts` and `ServerLegacyHullCollision.ts` are deleted. Pure moves: no logic changes, comments and
TODOs kept, the `ServerEdict` type imports stay for now (as in `EntityHulls` today; Phase 3 removes them). If
`CollisionStates.ts` reads better as two files (states and triangle tracing) once split, the phase may do that and log
it. `ServerCollision.ts` stays in `server/physics/` in this phase; the client still imports it until Phase 2.

### B. `EntityCollision`, the shared narrow phase (Phase 2)

`common/collision/EntityCollision.ts`, class `EntityCollision`, takes from `ServerCollision`:

- the narrow phase: `clipMoveToEntity`, `clipMoveToMesh`, `_getEntityCollisionState`, the brush, hull and triangle
  paths, the hull point fallback, the missing-geometry warning;
- the static-world queries: `staticWorldContents`, `pointContents`, `traceStaticWorld`, `traceStaticWorldLine`,
  `traceModelAtRest`;
- world identity through `this._modelSource.getWorldEntity()` instead of `sv.server.edicts[0]`.

What it needs from its owner shrinks to:

```ts
export interface EntityCollisionHost {
  readonly con: Pick<ConsoleOutput, 'DPrint' | 'PrintWarning'>;
  readonly hulls: EntityHulls;
  /** Time used to interpolate alias-model frames: the server's time, 0 on a client. */
  readonly time: number;
}
```

The name `CollisionHost` is free for the server's richer one if it still needs one (edicts, tree).

### C. `ServerCollision`, the broad phase (Phase 2)

`ServerCollision extends EntityCollision` (decision 3) keeps what only a server has: `MISSILE_MINS`/`MISSILE_MAXS`,
`_getTouchTraceExtents`, `_shouldSkipTouch`, `_touchOverlapsClipBounds`, `_shouldUseHullFallbackForTouch`,
`_traceTouch`, `_updateClipTrace`, `_updateClipBounds`, `_createMoveClip`, `clipToLinks`, `move`,
`testEntityPosition`, `_debugLogPointTraceHit`. `Server` builds it as today
([Server.ts:261](../source/engine/server/Server.ts#L261)). Callers of the static-world queries do not change.

Methods tests call from outside (`_getEntityCollisionState` and other `_` members in `server-collision.test.ts`,
`collision-regressions.test.ts`) are checked at the start of the phase: a test that reaches into a `_` member gets a
public method that states the behavior, or tests through the public API (code style, "Boundaries").

### D. The client uses `EntityCollision` (Phase 2)

`ClientCollision` loses its own `pointContents`/`traceStaticWorldLine`/`traceWorldLine` and its lazily built
`ServerCollision`. Recommended shape: `clientCollision` becomes an `EntityCollision` built in `ClientPhysics.ts` from
`clientCollisionModelSource`, with time 0, the page's `Con` and an `EntityHulls` over the client's models, and
`ClientCollision.ts` keeps only `ClientCollisionTarget` (or the type moves to where `ClientEngineAPI` builds targets).
The phase checks the callers first (`ClientEngineAPI.ts:210`, `BrushEnvProbeWorld`, particles, dynamic lights, the
chase camera) and keeps the class instead if it still has behavior of its own.

Before the client's code is deleted, `test/client/client-collision.test.ts` runs against `EntityCollision` unchanged,
so the merge proves the two answered the same. Checked while planning: both fold `allsolid` into `startsolid`
(the client's `#fromBrushTrace`, the server's `_toServerTrace` with no world entity, which is the client's case,
[ServerCollision.ts:185-203](../source/engine/server/physics/ServerCollision.ts#L185-L203)).

Dead aliases go in this phase: `worldContents`, `traceWorld` (no callers), `traceWorldLine` (2 callers move to
`traceStaticWorldLine`). Whether `pointContents` and `staticWorldContents` both stay is decided from their callers
(49 and 28 matches across all classes; count the collision ones) and logged.

### E. The collision contract (Phase 3)

In `common/collision/CollisionContracts.ts`, next to the `Pmove` contracts:

```ts
/** What the narrow phase reads of an entity it traces against. */
export interface CollisionEntity {
  readonly classname: string | null;
  readonly modelindex: number;
  readonly solid: Defs.solid;
  readonly movetype: Defs.moveType;
  readonly frame: number;
  readonly origin: Vector;
  readonly angles: Vector;
  readonly mins: Vector;
  readonly maxs: Vector;
}

/** An entity slot the narrow phase traces against; a trace that hits it hands it back. */
export interface CollisionEdict {
  readonly num: number;
  readonly entity: CollisionEntity | null;
}
```

The final field list comes from what Phase 2 left in `EntityCollision` (anything read only by the broad phase stays
off it). Then, generic on `TEdict extends CollisionEdict` (decision 2): `CollisionTrace<TEdict>` (`ent: TEdict | null`),
the collision states, `EntityCollision<TEdict>`, `CollisionModelSource<TEdict>` (`getWorldEntity(): TEdict | null`) and
`EntityHulls.forEntity(ent: CollisionEdict, …)`. `ServerCollision extends EntityCollision<ServerEdict>`, the server's
model source is a `CollisionModelSource<ServerEdict>`; the client's are `<ClientCollisionTarget>`. The cast in
`ClientCollision.clipMoveToEntity` goes; `ServerEdict` and `ClientEdict` satisfy the contract structurally (`readonly`
fields accept the mutable ones). Server code that reads `trace.ent.entity` keeps working with no change, since its traces
are `CollisionTrace<ServerEdict>`.

Whether `CollisionTrace` gets a default type argument is decided in the phase: a default of `CollisionEdict` keeps
signatures that do not care short, but must not let a server site silently lose its `ServerEdict`. `npm run
typecheck` finds every site.

`GameApiSupport.ts` (`ent: trace.ent ? trace.ent.entity : null`, line 96) converts traces for games from both realms;
check it still types without a cast.

### F. Test seams instead of `_` members (Phase 4, decision 6)

Counted 2026-12-20 at `7903477e`, in `test/physics/server-collision.test.ts` and `collision-regressions.test.ts`
(nothing under `source/` or `scripts/` reaches into the collision classes from outside):

| Member | Replaced | Called | What the tests want |
| :-- | --: | --: | :-- |
| `_clipMoveToHullState` | 6 | 0 | force the hull path's answer, to test which of brush and hull wins, or which hit `move` keeps |
| `_traceBrushModel` | 6 | 2 | force the brush path's answer (replaced); the zero-length position test (called) |
| `_clipMoveToEntityWithState` | 5 | 0 | record which entities `move` traces and with which extents (missiles), or wrap it to return a malformed trace |
| `_getEntityCollisionState` | 0 | 7 | which mode an entity gets: mesh, alias, skeletal, hull fallback |
| `_shouldSkipTouch` | 0 | 2 | zero-volume movers and touched entities |
| `_traceTouch` | 0 | 1 | a touch trace against a mesh blocker |
| `_createTriangleTraceContext` | 0 | 1 | the candidate triangles of a mesh trace |

1. **Visibility.** Every `_` member of `EntityCollision` and `ServerCollision` becomes `protected` (still `_name`) when
   the subclass or the test subclass needs it, `#name` when only its own class does (code style: "Overridable:
   `protected _name`; internal: `#name`"). `ServerCollision` reads `_getEntityModel`, `_isPointTrace`,
   `_getEntityCollisionState`, `_getHullFallbackState` and `_clipMoveToEntityWithState` of its base. Public stays what
   other code calls: the static-world queries, `clipMoveToEntity`, `clipMoveToMesh`, `move`, `testEntityPosition`,
   `MISSILE_MINS`/`MISSILE_MAXS`.
2. **One test subclass for the 17 replacing sites**, in `test/support/` (for example `ScriptedServerCollision`): built
   like `ServerCollision` plus an optional script of `traceBrushModel`, `clipMoveToHullState` and
   `clipMoveToEntityWithState` functions; each override runs the script's function when given, `super`'s otherwise
   (one site wraps the original, so the script gets a way to call it). The scenarios and their assertions stay as they
   are. This is the pattern the `writing-engine-tests` skill already names for a protected member.
3. **The 13 calling sites go through public behavior where that is cheap**, each checked at the start of the phase:
   - the mode checks (`_getEntityCollisionState`) assert what the mode does to a trace: a hull fallback stops at the
     bounding box, triangles stop at the surface and report `joint`, the missing-geometry warning is printed once;
   - the triangle candidates (`_createTriangleTraceContext`) through `TriangleTraceContext`, which is public, built
     from a `MeshCollisionState` the test constructs itself;
   - the zero-length position test (`_traceBrushModel`) through `clipMoveToEntity` with `start` equal to `end`;
   - `_shouldSkipTouch`/`_traceTouch` through `move` over a mocked area, if a test world for it stays small; if not,
     the test subclass exposes them, and the phase logs which and why.
   A site where public behavior cannot pin what the test pins stays on the test subclass, never on a new public method
   that exists for tests only.
4. **Out of scope:** the `_` members of other classes the same files reach into (`loader._buildAllowedClipnodeMask`,
   `loader._loadBrushList`, `model._triangles`, `model._scale`): not collision, a boy-scout item of their own; the
   phase lists them in its log.

## Phasing

Each phase leaves `npm test`, `npm run typecheck` and ESLint green, and ships as its own commit on `engine-structure`
after the developer's go-ahead.

### Phase 1: move the shared files

Design A. Pure moves and import updates in source and tests. New boundary test (`engine-boundaries.test.ts`): nothing
under `client/` imports `server/physics/CollisionTrace…`/`…States…`/`…LegacyHull…`; in this phase that means
`ClientCollision.ts` still imports `ServerCollision.ts` only. Phase 2 tightens it to "nothing under `client/` imports
from `server/physics/`". No behavior change, so no browser run needed; the production build must succeed
(`npm run build:production`, and `dedicated:build:production` since the dedicated server's import closure changes).

### Phase 2: split `ServerCollision`, the client uses the shared class

Designs B, C and D. Tighten the boundary test to "nothing under `client/` imports from `server/physics/`". Browser
run needed (client collision feeds particles, dynamic-light occlusion, the chase camera, env probes, client-side
entity traces): ask the developer before running it (GPU runs overheat the notebook, one run at a time).

### Phase 3: the typed contract

Design E. Boundary test: no file under `common/collision/`, and `common/CollisionModelSource.ts`, imports anything
from `server/` or `client/`, type imports included. No behavior change; typecheck is the main proof. Close-out: update
G1 item 3 in [plan-file-sync.md](plan-file-sync.md) and its Status.

After Phase 2 (read with Design E): `ClientCollision` no longer exists, so "the cast in
`ClientCollision.clipMoveToEntity`" is now the `TODO` cast in `ClientEngineAPI.ts`'s `traceClientEntities` and the
`asEdict` helper of `client-collision.test.ts`; both go. `ClientCollisionTarget` is in `ClientPhysics.ts`, and the
client's collision is `EntityCollision<ClientCollisionTarget>` from `createClientCollision`. `EntityCollision`'s
`StaticWorldSource.worldEntity` and `CollisionTrace.fromSharedTrace`'s `ent` become `TEdict | null` as well.

### Phase 4: test seams instead of `_` members

Design F (decision 6's follow-up). Tests and `EntityCollision`/`ServerCollision` visibility only: no logic changes, no
behavior change, so no browser run. Proof that a rewritten test still guards what it did: for each site moved to
public behavior, break the behavior it pinned for a moment (a mutation, reverted) and see the test fail; log them.
The test count may change only where one test splits in two; the phase logs the count before and after.

### What actually shipped in Phase 1 (2026-12-20)

- **Shipped** (committed on `engine-structure`):
  - `source/engine/common/collision/CollisionTrace.ts`: `CollisionTrace`, `CollisionPlane` (exported),
    `CollisionPlaneSource`, `CollisionTraceOptions` (module-private, as before).
  - `source/engine/common/collision/CollisionStates.ts` (`git mv` of `ServerCollisionSupport.ts`, so git sees the
    rename): the triangle spatial index and its caches, the skeletal collision geometry, the collision states and
    triangle adapters, `TriangleTraceContext`, `CollisionTriangle`.
  - `source/engine/common/collision/LegacyHullCollision.ts` (`git mv` of `ServerLegacyHullCollision.ts`).
  - `source/engine/server/physics/MoveClip.ts`: `MoveClip`.
  - `ServerCollisionSupport.ts` and `ServerLegacyHullCollision.ts` are gone. Imports updated in `ServerCollision.ts`,
    `ServerPhysics.ts`, `ServerMovement.ts`, `GroundSupport.ts`, `Navigation.ts`, `ClientCollision.ts`,
    `ClientEntityPhysics.ts`, `BrushEnvProbeWorld.ts`, and the ten test files listed in "Context".
  - Pure move, checked: with import lines and blank lines dropped, the sorted lines of the three new files equal those
    of the old `ServerCollisionSupport.ts`. The `ServerEdict` type imports stay in `CollisionStates.ts` and
    `CollisionTrace.ts` (Phase 3 removes them).
- **Deviations:**
  - `CollisionStates.ts` stays one file (1070 lines). The triangle tracing part (`TriangleTraceContext`,
    `CollisionTriangle`, `computeLocalTraceBounds`) shares `updateBounds`, `TRIANGLE_QUERY_PADDING` and the
    `TriangleCollisionAdapter` interface with the spatial index and the states; a second file would have to export
    those three, which a pure move should not do. Phase 2 or 3 may split it if the file reads worse then.
  - Boy scout: `scripts/simulate-monster-chase.mts` type-imported `CollisionModelSource` from
    `ServerCollisionSupport.ts`, which never exported it (erased, so it went unnoticed; the script is outside the
    typecheck). It now imports it from `common/CollisionModelSource.ts`.
- **Tests:** new boundary test in `engine-boundaries.test.ts` ("client runtime: takes collision from common/, apart
  from the narrow phase of ServerCollision"): nothing under `client/` imports from `server/physics/` other than
  `ServerCollision.ts`, and only `client/ClientCollision.ts` imports that. It fails on `79fe4c95` (three client files
  import `ServerCollisionSupport.ts`). Phase 2 replaces it with "nothing under `client/` imports from
  `server/physics/`". Last runs: `npm test` 3932 pass, 0 fail; `npm run typecheck` zero errors; ESLint clean on every
  touched file; `npm run build:production` and `npm run dedicated:build:production` both succeed.
- **Verification:** no browser run (none needed: no behavior change, Phasing says so).
- **Docs:** none listed for Phase 1; no doc under `docs/`, `.github/` or `.claude/` named the moved files. Older plans
  (`bsp-flat-layout.md`, `server-model-memory.md`, `skeletal-models.md`, `plan-file-sync.md`) still name
  `ServerCollisionSupport`/`ServerLegacyHullCollision` as historical records; left as they are.
- **Left open:** nothing for Phase 1. Phase 2 starts from `ServerCollision.ts`, still in `server/physics/` and still
  imported by `ClientCollision.ts`.

### What actually shipped in Phase 2 (2026-12-20)

- **Shipped** (committed on `engine-structure`; run in the same session as Phase 1, at the developer's request):
  - `source/engine/common/collision/EntityCollision.ts`: class `EntityCollision` and `EntityCollisionHost`
    (`con: Pick<ConsoleOutput, 'PrintWarning'>`, `hulls`, `time`). The narrow phase (`clipMoveToEntity`,
    `clipMoveToMesh`, the state selection, brush/hull/triangle paths, hull point fallback, missing-geometry warning)
    and the static-world queries (`pointContents`, `traceStaticWorld`, `traceStaticWorldLine`, `traceModelAtRest`).
    World identity comes from `CollisionModelSource.getWorldEntity()` (two sites: `_getEntityModel`,
    `_canUseHullPointFallback`).
  - `ServerCollision extends EntityCollision`: the broad phase (`MISSILE_MINS`/`MAXS`, touch filtering,
    `_createMoveClip`, `clipToLinks`, `move`, `testEntityPosition`, `_debugLogPointTraceHit`). Its constructor hands
    `super` a host whose `con`, `hulls` (`sv.area.hulls`) and `time` (`sv.server?.time ?? 0`) are getters, so they
    are read at trace time as before (tests swap `SV.area.hulls` after building the collision). `CollisionHost`
    keeps the broad phase's needs; its doc no longer mentions the client.
  - `CollisionTrace.fromSharedTrace(brushTrace, ent)` takes `ent: ServerEdict | null`; it replaces the server's
    `_toServerTrace`, which duplicated it for a null entity (and built the plane as a plain object, not a
    `CollisionPlane`; now always a `CollisionPlane`).
  - Client: `client/ClientCollision.ts` deleted (decision 7). `clientCollision` in `ClientPhysics.ts` is
    `createClientCollision(new ClientCollisionModelSource(...))`: an `EntityCollision` with time 0, the page's `Con`
    (a getter, so an import cycle cannot hand it over unevaluated) and `EntityHulls` over the client's models.
    `ClientEngineAPI`'s entity trace casts its target to `ServerEdict` with a `TODO` naming Phase 3.
  - Aliases gone (decision 5); `ServerEngineAPI.DetermineStaticWorldContents` calls `pointContents`.
  - Boundary test tightened: "client runtime: does not import anything of the server's physics, collision comes
    from common/" (nothing under `client/` imports from `server/physics/`).
- **Deviations:** decisions 5 to 7. Design C's rework of the tests that reach into `_` members is deferred
  (decision 6). `EntityCollisionHost.con` is narrower than designed (`PrintWarning` only: `DPrint` is used by the
  broad phase's debug log alone, which reads the server's own console).
- **Tests:**
  - Design D's proof: before `ClientCollision` was deleted, `client-collision.test.ts`'s 14 tests ran against an
    `EntityCollision` built like the client's, assertions unchanged (a temporary copy of the file, removed): 14 pass.
  - `client-collision.test.ts` now builds through `createClientCollision`; two tests went: "traceWorldLine is the
    same query" (the alias is gone) and "the entity collision is reused" (nothing is built lazily any more).
  - New `test/common/entity-collision.test.ts`: a static-world trace that hits the world hands back the model
    source's world entity, and none when the source has none (a client). The two changed identity comparisons
    (`_getEntityModel`, `_canUseHullPointFallback`) stay covered by the server tests, whose mocked source answers
    `edicts[0]`, what the old code compared against. A test with a world entity whose slot holds another model was
    tried and dropped: `EntityHulls` reads that slot for the hull fallback, so the setup cannot happen on a server.
  - Renames in tests: `staticWorldContents` to `pointContents` (server-collision, collision-regressions,
    server-collision-model-source), `traceWorldLine` mocks to `traceStaticWorldLine` (game-apis,
    client-entity-physics docs); `navigation.test.ts` lost seven dead `staticWorldContents` mocks (Navigation calls
    `pointContents` only). `Pmove.staticWorldContents` and its tests are a different API and were not touched.
  - Last runs: `npm test` 3932 pass, 0 fail; `npm run typecheck` zero errors; ESLint clean on every touched file;
    `npm run build:production` and `npm run dedicated:build:production` succeed. A sorted line diff of the old
    `ServerCollision.ts` against `EntityCollision.ts` plus the new `ServerCollision.ts` shows only the edits listed
    here.
- **Verification:** one headless Chromium run (software GL, id1, e1m1, `browser-ui-verification`): the map loads, no
  exceptions and nothing from `EntityCollision`/`ClientPhysics`/Particles/DynamicLights/Decals/EnvProbes/Chase in
  the console; the player stays on the floor and stops at walls; nailgun impact particles land on the wall surface;
  the chase camera stays out of walls while turning near one. **Not verified:** decals (no shotgun, none seen),
  the entity trace path (`Traceline` with `includeEntities`, `clipMoveToEntity` on the client), anything
  mouse-driven (no pointer lock headless). A live check with a shotgun at a wall and a shot at a door would cover them.
- **Docs:** `docs/bspx.md` (names `EntityCollision` and its file, the stale line link gone), `docs/navigation.md`
  (`traceModelAtRest` of the server's collision, from `EntityCollision`), `docs/traceline.md` (the static-world
  helpers belong to `EntityCollision`, both realms answer them; `clientCollision` in `ClientPhysics.ts`; `ent` is
  null on a client because it has no world entity). JSDoc: `CollisionModelSource`, `CollisionHost`,
  `ServerCollision`, the new `EntityCollision`/`EntityCollisionHost`, `createClientCollision`, `clientCollision`,
  `CollisionTrace.fromSharedTrace`.
- **Left open:** the two `TODO` casts (Phase 3 removes them), decision 6's follow-up, and the unverified browser paths
  above.

### What actually shipped in Phase 3 (2026-12-20)

- **Shipped** (committed on `engine-structure`):
  - `common/collision/CollisionContracts.ts`: `CollisionEntity` (classname, modelindex, solid, movetype, frame,
    origin, angles, mins, maxs, all `readonly`) and `CollisionEdict` (`entity: CollisionEntity | null`), decision 8.
  - Generic on `TEdict extends CollisionEdict`: `CollisionTrace` (and its options, `empty`, `hullInitial`,
    `fromSharedTrace`), every collision state and `TriangleTraceContext` (`CollisionStates.ts`), `EntityCollision`
    (and its `StaticWorldSource`), `CollisionModelSource`. `EntityHulls` takes any `CollisionEdict` and a
    `CollisionModelSource<CollisionEdict>`.
  - Server: `ServerCollision extends EntityCollision<ServerEdict>`; `ServerCollisionModelSource implements
    CollisionModelSource<ServerEdict>`; `ServerArea`, `MoveClip`, `GroundSupport`, `Navigation`, `ServerMovement`,
    `ServerPhysics` name `CollisionTrace<ServerEdict>`/`CollisionModelSource<ServerEdict>`. No logic changed.
  - Client: `ClientCollisionTarget` is `{ entity: ClientEdict }`; `ClientCollisionModelSource implements
    CollisionModelSource<ClientCollisionTarget>`; `createClientCollision` returns
    `EntityCollision<ClientCollisionTarget>`. The `TODO` cast in `ClientEngineAPI.ts`'s `traceClientEntities` is
    gone, and the two `as InternalTraceLike` casts there became annotations (they were upcasts once the trace was
    typed). `ClientEntityPhysics`, `BrushEnvProbeWorld` name their trace types.
  - Nothing under `common/collision/` or in `common/CollisionModelSource.ts` imports from `client/` or `server/` any
    more, type imports included. `GameApiSupport.internalTraceToGameTrace` takes both realms' traces with no cast.
  - `scripts/simulate-monster-chase.mts` (outside the typecheck): its model source cast names `<ServerEdict>`.
- **Deviations:** decisions 8 and 9. Design E's `num` is not on the contract.
- **Tests:**
  - New boundary test (`engine-boundaries.test.ts`, "collision does not know the client or the server, not even a
    type of theirs"): fails before the change on exactly the five files the plan named (`CollisionStates`,
    `CollisionTrace`, `EntityCollision`, `EntityHulls`, `CollisionModelSource`), passes after.
  - `client-collision.test.ts`: `asEdict` gone, targets are `{ entity }`; the box-entity test now also checks
    `trace.ent` is the target, through a `ClientCollisionTarget | null` annotation (compile-time) and
    `assert.equal` (runtime), the test the Testing section asked for.
  - Type arguments only, no assertion changed: the server tests build traces as `new CollisionTrace<ServerEdict>(…)`
    and `CollisionTrace.empty<ServerEdict>(…)` (collision-regressions, server-collision, server-movement,
    server-physics, game-apis, `fixtures.ts`), because a mock built from options with `ent: null` cannot infer the
    edict; client tests name `CollisionTrace<ClientCollisionTarget>`; entity-collision, entity-hulls and the
    fixture's model source name theirs.
  - Last runs: `npm test` 3933 pass, 0 fail (a first run failed the two `workers.test.ts` checks of
    `dist/dedicated/workers/`: stale build output, green after `dedicated:build:production`); `npm run typecheck`
    zero errors; ESLint clean on every touched file; `npm run build:production` and
    `npm run dedicated:build:production` succeed.
- **Verification:** no browser run, none needed: types only, every type argument is erased, and the one runtime
  difference (the client's target object has no `num`/`equals`) is something the typecheck proves nobody read.
- **Docs:** JSDoc of `CollisionEntity`, `CollisionEdict`, `CollisionTrace` (class and `ent`), `CollisionModelSource`,
  `EntityCollision`, `ClientCollisionTarget`. `docs/traceline.md` and the other `docs/` pages name no edict type or
  cast: unchanged. [track-e-collision-and-movement.md](track-e-collision-and-movement.md) says where its cast went;
  [plan-file-sync.md](plan-file-sync.md) marks G1 item 3 done.
- **Left open:** decision 6's follow-up. The live check listed then was done by the developer afterwards (Status). `CollisionStates.ts` stays one file
  (Phase 1's reason still holds).

### What actually shipped in Phase 4 (2026-12-20)

- **Shipped** (committed on `engine-structure`):
  - `EntityCollision`: `protected` are the members `ServerCollision` reads or the test subclass overrides:
    `_getEntityModel`, `_getEntityCollisionState`, `_getHullFallbackState`, `_isPointTrace`, `_traceBrushModel`,
    `_clipMoveToHullState`, `_clipMoveToEntityWithState`. Everything else is `#private` (`#getModelByIndex`,
    `#getStaticWorldSource`, `#shouldPreferHullPointTrace`, `#canUseHullPointFallback`,
    `#clipMoveToBrushStateWithHullFallback`, `#traceLegacyHullLine`, `#normalizeStaticWorldContents`,
    `#pointContentsBrushStaticWorld`, the triangle helpers, `#createTriangleTraceContext`, `#clipMoveToTriangleState`).
    Boy scout, no logic changed: the four type-guard wrappers `_isBrushModel`/`_isMeshModel`/`_isAliasModel`/
    `_isSkeletalModel` became plain `instanceof` (the code style rules out wrappers around simple operations), and
    `_clipMoveToBrushState`, which only forwarded to the hull-fallback variant, is gone.
  - `ServerCollision`: every member of the broad phase is `#private`, `clipToLinks` included (no caller outside
    `move`), and `sv` is `#sv`. Public: `move`, `testEntityPosition`, `MISSILE_MINS`/`MISSILE_MAXS`, and what it
    inherits. `clipToLinks`' JSDoc ("Recursively checks the links in the area node BSP") described the old area
    tree; it now says what it does. The two malformed-trace assertion messages name `#traceTouch`/`#createMoveClip`.
  - `test/support/ScriptedServerCollision.ts`: `ScriptedServerCollision extends ServerCollision`, built with a
    `CollisionScript` of `traceBrushModel`, `clipMoveToHullState`, `clipMoveToEntityWithState`. Each override runs
    the script's function when given, the real backend otherwise, and hands the script the real backend as its
    last argument (the malformed-trace test wraps it that way).
  - `test/support/fixtures.ts`: `createDistantWorld()` (and its `DistantWorld` interface), a world edict
    (`SOLID_BSP`, `MOVETYPE_PUSH` as a server spawns it) and model (a brush box at x = 1024 in a room of legacy hulls)
    that a move near the origin never hits, through the brush path or the hull point fallback.
- **The 30 test sites:**
  - The 17 replacing sites (11 tests) build a `ScriptedServerCollision` where they assigned the stubs; scenarios and
    assertions unchanged.
  - The 13 calling sites go through public behavior; none stays on the subclass, none needed a new public method:
    - position test (`_traceBrushModel`, both files): `clipMoveToEntity` with `start` equal to `end` against a
      `SOLID_BSP` entity. See the deviation below for the case it gained.
    - monster touch (`_getEntityCollisionState` + `_traceTouch`, `assertMonsterTouchUsesMeshHullFallback`): `move`
      twice against the same `SOLID_MESH` blocker, a player stopping at the model's wall (x = 240) and a monster at
      the blocker's bounding box (x = -176). The contrast replaces the `expectedStateCtor` check; the helper's
      `expectedStateCtor` and unused `time` options went.
    - skeletal joints (`traceSkeletalEntity`'s `state`): dropped; the `joint` assertions already prove the triangle
      path (the bounding box reports no joint). The helper returns the trace only.
    - missing geometry, alias and skeletal (4 `_getEntityCollisionState` calls): `clipMoveToEntity` twice, hitting
      the bounding box (x = -8) instead of the wall (x = 0), with no joint; the warning is still checked once. The
      entities got a bounding box and the mocked area hulls (`new EntityHulls(mockedCollisionModelSource())`).
    - triangle candidates (`_getEntityCollisionState` + `_createTriangleTraceContext`): a `MeshCollisionState` and
      `TriangleTraceContext` the test builds itself; no server mock needed any more.
    - `_shouldSkipTouch` (2 tests in collision-regressions, renamed `ServerCollision.move …`): `move` over a mocked
      area (`withDistantWorldAround`, a helper in that file): a point mover is stopped by a real entity at x = 16, a
      boxed mover passes a zero-volume one.
- **Deviations:**
  - The position test pinned nothing of the zero-length branch it was written for. Removing the branch failed
    neither the old test (checked by running HEAD's test file against the mutation) nor its rewrite: for a box that
    only touches the brush, a zero-length sweep answers the same. Probed: the only difference today is a box sunk
    into the brush, which the branch reports at fraction 0 and a zero-length sweep at fraction 1 (both startsolid and
    allsolid). Both copies of the test now also check that case, and the comment says so.
  - Boy-scout items beyond Design F: the type-guard wrappers and the forwarder above, `createDistantWorld`, the
    `clipToLinks` JSDoc.
- **Tests:**
  - Counts unchanged: `server-collision.test.ts` 36 before and after, `collision-regressions.test.ts` 70.
  - Mutation checks, each applied in a separate worktree, run against both files and reverted: (M1) zero-length
    branch removed: both position tests fail; (M2) monsters never take the hull fallback: both monster-touch tests;
    (M3) mesh models traced as their bounding box: monster-touch (mesh) and two mesh tests; (M4) skeletal as bounding
    box: the three skeletal trace tests; (M5, M6) alias or skeletal without geometry traced as triangles anyway: the
    two missing-geometry tests; (M7) the mesh spatial index returns every triangle: the candidates test; (M8) the
    zero-volume skip removed: the boxed-mover test; (M9) zero-volume movers skip everything: both skip tests. For the
    scripted tests: (M10) the hull point trace never wins: the four hull-preference tests; (M11) missiles not
    expanded: both missile tests.
  - Last runs: `npm test` 3933 pass, 0 fail; `npm run typecheck` zero errors (it also proves nothing outside the
    classes reaches a member that became `protected` or `#private`); ESLint clean on every touched file;
    `npm run build:production` and `npm run dedicated:build:production` succeed, and the browser bundle keeps the
    private methods native (es2022, no `__privateMethod` helpers on the trace path).
- **Verification:** no browser run, none needed (Phasing): visibility, two removed wrappers and tests only.
- **Docs:** `docs/bspx.md` names `EntityCollision#canUseHullPointFallback`/`#shouldPreferHullPointTrace`. The
  `writing-engine-tests` skill lists `createDistantWorld` and `ScriptedServerCollision`. JSDoc: `_traceBrushModel`,
  `_clipMoveToHullState` and `_clipMoveToEntityWithState` say a subclass may answer in their place; `clipToLinks`;
  the new subclass, its script, the fixture.
- **Left open** (none of it blocks anything; candidates for a boy-scout pass of their own):
  - Design F item 4, out of scope as planned: the two files still reach into `_` members of other classes:
    `BSP29Loader._buildAllowedClipnodeMask` (8 sites), `_loadBrushList` (1), and `AliasModel`'s `_triangles`,
    `_scale`, `_scale_origin`, `_num_tris`, `_num_verts` (test models built by hand).
  - About a dozen tests exist in both `server-collision.test.ts` and `collision-regressions.test.ts` under the same
    name (position test, world brush sweep, both hull-preference tests, rotated BSP, missiles, the legacy hull masks
    and split points, the brush-backed contents tests). Phase 4 kept both copies, since the phase may not change the
    test count; deleting one copy of each is a separate change.
  - `EntityCollision.clipMoveToMesh` has no caller anywhere (source, scripts, tests); kept as Design F listed it as
    public.
  - `ServerArea._getModelByIndex` is a public `_` member of another class; not reached from outside, not collision's.
  - `ServerCollision.#debugLogPointTraceHit` probes the model with `typeof … === 'object' && 'name' in …`; the model
    types all have `name`, so it could narrow with `instanceof`.

## Documentation

- [docs/bspx.md:37-38](../docs/bspx.md): names `ServerCollision._canUseHullPointFallback`/`_shouldPreferHullPointTrace`
  with a stale line link (`ServerCollision.ts:239`); Phase 2 points it at `EntityCollision`.
- [docs/navigation.md:50](../docs/navigation.md): `ServerCollision.traceModelAtRest`; Phase 2 (`EntityCollision`, still
  reached as the server's collision).
- [docs/traceline.md:142-152](../docs/traceline.md): the worldspawn-only helpers on `SV.collision`; Phase 2 says they
  belong to `EntityCollision` and the client's collision answers the same queries.
- JSDoc: `CollisionModelSource` (names `ServerCollision`'s static-world helpers; Phases 2 and 3), the `CollisionHost`
  doc (Phase 2), `ClientCollision`'s class doc (Phase 2), the new `EntityCollision`, `EntityCollisionHost`,
  `CollisionEdict`, `CollisionEntity` (Phases 2 and 3).
- No new `docs/` page, no `docs/README.md` or `README.md` change (nothing a user or modder sees), no events.
- [track-e-collision-and-movement.md](track-e-collision-and-movement.md)'s "left for later" note on the cast: Phase 3
  adds a line saying where it was resolved.
- Phase 4: the `writing-engine-tests` skill (`.claude/skills/writing-engine-tests/SKILL.md`) lists the new test
  subclass under "Elsewhere in `test/support/`"; JSDoc of any member whose visibility changes and of the subclass.

## Testing

- **Kept passing, imports updated:** `server-collision`, `collision-regressions`, `server-physics`, `server-movement`,
  `hull-traversal`, `client-collision`, `client-entity-physics`, `client-entities`, `game-apis`,
  `server-collision-model-source`, `test/support/fixtures.ts`.
- **Boundary tests** (`test/common/engine-boundaries.test.ts`), one per phase as above. Phase 1's and Phase 2's fail
  on today's tree (three client files import `server/physics/`); Phase 3's fails on `EntityHulls.ts` and
  `CollisionModelSource.ts` today.
- **Phase 2:** `client-collision.test.ts` against `EntityCollision` before the client's own code is deleted (Design D),
  plus a test for any difference the run turns up. A server test that the world identity now comes from
  the model source: a trace against the world entity still takes the world model.
- **Phase 3:** a client trace against an entity hands back the client's own target as `trace.ent`, typed as such (a
  compile-time check through `npm run typecheck` plus a runtime `assert.equal(trace.ent, target)`).
- **Phase 4:** the 17 replacing sites run unchanged on the test subclass; the calling sites move to public
  behavior with a mutation check each (Phasing, Phase 4). `npm run typecheck` proves nothing outside the classes
  still reaches a member that became `protected` or `#private`.
- **Globs and Docker:** no new test directory, no fixture file (`dockerfile-fixture-sync`: nothing to do unless that
  changes).
- **Real browser:** Phase 2 only (see Phasing). Pointer lock is not involved.

## Open questions

None open. The three design points left to the phases are settled: `CollisionStates.ts` stays one file (Phase 1),
one contents query `pointContents` (decision 5), no default type argument (decision 9).

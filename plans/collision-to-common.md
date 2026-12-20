# Collision moves out of `server/physics/`: one narrow phase for both realms, typed on a contract

## Status

Planned 2026-12-20. G1 design item 3 in [plan-file-sync.md](plan-file-sync.md) (picked by the developer as the
second design item after the game entity contract, 2026-12-20).

- **Branch:** `engine-structure` (all of G1 is on one branch, plan-file-sync.md decision 3). Engine only: no game
  imports any of this (games reach collision through `ServerEngineAPI`/`ClientEngineAPI` traces, unchanged here), so
  neither `source/game/id1` nor Hellwave needs a branch.
- **Decided 2026-12-20:** Q1 and Q2 (see "Decisions").
- **Done:** Phase 1 (2026-12-20, see "What actually shipped in Phase 1"), committed on `engine-structure`.
- **Next:** Phase 2 (split `ServerCollision`, the client uses the shared class) in a fresh session. Nothing blocks it.
  Its browser run needs the developer's go-ahead first.
- Line references in "Context" and "Design" are as of `8e638ca0`; Phase 1 moved `ServerCollisionSupport.ts`'s
  contents (see its log for where), `ServerCollision.ts` changed only in its imports (its lines shift by one).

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
- **Globs and Docker:** no new test directory, no fixture file (`dockerfile-fixture-sync`: nothing to do unless that
  changes).
- **Real browser:** Phase 2 only (see Phasing). Pointer lock is not involved.

## Open questions

None open. The three design points left to the phases (whether `CollisionStates.ts` splits in two, whether
`CollisionTrace` gets a default type argument, the fate of `pointContents` vs `staticWorldContents`) are
implementation details the phase decides and logs.

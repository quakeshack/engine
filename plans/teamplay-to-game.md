# `teamplay` belongs to the game

## Status

G1 design item 11 of [plan-file-sync.md](plan-file-sync.md). Plan written and decided 2026-12-21 on the branch
`engine-structure` (id1 and Hellwave on their branches `engine-structure`). One phase, engine and id1 together (a shared
contract changes in one step). Phase 1 done and committed 2026-12-21 (see its log); the plan is done.

## Context

The engine registers `teamplay` ([Server.ts:301](../source/engine/server/Server.ts#L301), "actually a game cvar, but we
need it here") only to read it in two places that decide who is on whose team:

- `ServerEdict.aim` ([Edict.ts:970](../source/engine/server/Edict.ts#L970), [:994](../source/engine/server/Edict.ts#L994)):
  QuakeC's auto-aim skips a target with the shooter's `team` when `teamplay` is on.
- `ServerHost.say` ([ServerHost.ts:570](../source/engine/server/ServerHost.ts#L570)): `say_team` reaches only the
  clients with the sender's `team` when `teamplay` is on; otherwise everybody.

The game knows `teamplay` only through `GetCvar('teamplay')` (id1 `GameAPI._lookupCvars`) and uses it with `team` for
its own rules (the frag penalty in `Player.ts`, friendly fire in `Weapons.ts`). Hellwave extends id1's `ServerGameAPI`
and has no teams of its own. `team` is in the `ServerEntity` contract; the engine's `color` command writes it
(`team = bottom + 1`, Quake's rule, [ServerHost.ts:650](../source/engine/server/ServerHost.ts#L650)).

`aim` stays an engine builtin: game-entity-contract.md lists the QuakeC movement builtins, `aim` among them, as
conventions to keep.

## Decisions (2026-12-21)

1. The engine asks the game: an optional `ServerGameInterface.areTeammates?(a, b): boolean`, used by `aim` and
   `say_team`. Without it nobody is a teammate: `aim` takes every target, `say_team` reaches everybody (as Quake does
   with `teamplay 0`). The game registers `teamplay` itself.
2. `team` stays in the `ServerEntity` contract, written by the `color` command, read by the game only.

## Goals

- No game variable registered by the engine; the engine reads neither `teamplay` nor `team`.
- id1 registers `teamplay` (as `deathmatch` and `coop`) and answers `areTeammates` from it and `team`.

## Non-goals (this pass)

- Moving `aim` into the game; the `color` command's rule for `team`.
- Team support in Hellwave beyond what it inherits from id1.

## Design

### A. Engine

- `GameInterfaces.ts`: `areTeammates?(a: ServerEdict, b: ServerEdict): boolean` on `ServerGameInterface`.
- `Edict.aim`: a direct hit, and a candidate around it, are skipped when `server.gameAPI.areTeammates?.(this, other)`
  says so.
- `ServerHost.say`: with `teamonly`, a client gets the message unless the game says it is not the sender's teammate;
  without the hook everybody gets it. The sender always gets their own message (Quake: the sender is their own
  teammate whenever `teamplay` is on; with the hook asked about the same edict, id1 answers by its rule, which is true
  for a sender on a team and false for one with `team 0`, so the sender is always included explicitly).
- `Server.ts`: `teamplay` field and its registration gone.
- `ServerEntity.team` JSDoc: written by `color` (and the game), read by the game.

### B. id1

- `GameAPI.Init` registers `teamplay` (`'0'`, `SERVER` flag as before) into `_cvars`; `Shutdown` frees it with the rest.
  `EngineCvarMap.teamplay` and its `GetCvar` lookup go; `get teamplay()` reads the static cvar.
- `areTeammates(a, b)`: `teamplay !== 0`, both entities with `team > 0` and the same `team`.

## Phasing

1. Engine and id1 together, one commit in id1 and one outer commit with the pointer.

## Documentation

- `docs/game-module-contract.md`: the new hook (Phase 1).
- `docs/dedicated.md`: `teamplay` row says id1 registers it (Phase 1).
- JSDoc: `ServerGameInterface.areTeammates`, `ServerEntity.team`, `ServerEdict.aim` (Phase 1).

## Testing

- Engine: `aim` skips a teammate the hook names and takes it without the hook; `say_team` reaches only teammates
  and the sender with the hook, everybody without it.
- id1: `areTeammates` by `teamplay` and `team`; `teamplay` registered and freed by `Init`/`Shutdown`.
- No browser pass needed beyond a `say_team` sanity check if one runs anyway (needs two players).

## Open questions

None.

### What actually shipped in Phase 1 (2026-12-21)

- **Shipped**, committed on `engine-structure` in all three repos (id1 first, Hellwave, then the outer commit with
  the id1 pointer):
  - `ServerGameInterface.areTeammates?(first, second)` (`GameInterfaces.ts`). `ServerEdict.aim` skips a direct hit,
    and a candidate around it, that the game calls a teammate; `ServerHost.say` with `say_team` sends to the sender
    and to every client the game does not call a non-teammate (no hook: everybody). `Server.teamplay` and the
    engine's `teamplay` cvar are gone; the engine reads neither `teamplay` nor `team` now.
  - id1: `GameAPI.Init` registers `teamplay` (`SERVER`, freed by `Shutdown` with the rest), `get teamplay()` reads it
    from the static `_cvars`, `EngineCvarMap.teamplay` is gone; `areTeammates` is true while `teamplay` is on for two
    entities with the same `team` other than 0. `cvarFlags` joins the shared enums id1's `Defs.ts` re-exports.
  - Hellwave: only its test, whose engine mock no longer answers `GetCvar('teamplay')`; it inherits `teamplay` and
    `areTeammates` from id1.
- **Deviations**: `say_team` includes the sender explicitly instead of asking the game about the same edict twice;
  a player with `team` 0 therefore always gets their own message, and (id1's rule) nobody else's team messages, where
  Quake let every player without a team hear the others'. A first try kept the check in a `#private` helper on
  `ServerEdict`: that changes the class's nominal type, and every game's `Readonly<ServerEdict>` stopped being one,
  so the call is inlined.
- **Tests**: `test/common/server-host.test.ts` "say_team" (sender and teammates, the sender without a team,
  everybody without the hook; the first two fail on the old code, run in a separate worktree);
  `test/physics/server-edict.test.ts` "aim" (keeps a straight hit; turns past a teammate hit straight on to a target
  next to it; does not turn toward a teammate; turns toward a target; all four fail on the old code, which needed
  the engine's `teamplay`); id1's `test/core/game-api.test.ts` "ServerGameAPI.areTeammates" (on, no team, off) and the
  cvar getter reading the static `teamplay`. Last run: `npm test` 4073 of 4073, `npm run test:game` 540 of 540,
  `npm run typecheck` 0 errors, ESLint clean, both production builds succeed.
- **Verification**: not in a browser (`say_team` needs two players).
- **Docs**: `docs/game-module-contract.md` (per player, item 6), `docs/dedicated.md` (`teamplay` row), JSDoc of
  `areTeammates`, `ServerEntity.team`, `ServerEdict.aim`, `ServerHost.say`; id1's `README.md` checks off "move game
  related cvars into the GameModule" (`teamplay` was the last).
- **Left open**: nothing.

### Follow-up: `say_team` with teams off (2026-12-22)

- **What was wrong**: with `teamplay 0` id1's `areTeammates` answers false for every pair (`aim` needs that answer),
  and `ServerHost.say` skipped every client the game called a non-teammate, so `say_team` reached only the sender.
  Decision 1 and Quake say it reaches everybody; before Phase 1 the engine filtered only while `teamplay` was on. The
  Phase 1 test covered a game with the hook only with its teams on.
- **What changed**: a second optional hook, `ServerGameInterface.usesTeams?(): boolean`. `ServerHost.say` keeps team
  chat to the sender and their teammates only while it answers true; without it, or while it answers false,
  `say_team` reaches everybody and `areTeammates` is not asked. id1 answers `teamplay !== 0`; Hellwave inherits it
  and overrides neither hook nor `teamplay`. `areTeammates` and `aim` are unchanged.
- **Tests**: `test/common/server-host.test.ts` "say_team" (teams off: everybody, with and without a team; the mock game
  now follows id1's rule), id1's `test/core/game-api.test.ts` "ServerGameAPI.usesTeams".
- **Docs**: `docs/game-module-contract.md` (per player, item 6), JSDoc of `usesTeams`, `areTeammates`,
  `ServerHost.say`.
- **Not verified**: in a browser (`say_team` needs two players).

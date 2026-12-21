# Quake's data editions: what the engine knows about shareware, registered and mission packs

## Status

Planned 2026-12-21. G1 design item 10 ("Quake's data editions") in [plan-file-sync.md](plan-file-sync.md), picked by
the developer as the next design item after model-precache-in-play.md (2026-12-21, decision 14 there).

- **Branch:** `engine-structure` (all of G1 is on one branch, plan-file-sync.md decision 3); id1's branch
  `engine-structure` for Phase 2. Hellwave is not touched (it reads none of this, see "Context").
- **Decided 2026-12-21:** Q1 to Q3, each as recommended (see "Decisions").
- **Phase 1 done (2026-12-21)**, committed on `engine-structure` (see its entry below): `registered` when
  `gfx/pop.lmp` exists, the mission packs, `gameFlavors` and the dead code gone, and the dedicated server's
  `LoadOptionalFile` fixed on the way.
- **Phase 2 done (2026-12-21)**, in the same session at the developer's request, committed on `engine-structure` in
  both repos (see its entry below): the sell screen is id1's `SELL_SCREEN` client event, `svc.sellscreen` is gone.
- **The plan is done**, and with it G1 design item 10. Not checked in a browser (see Phase 2, Verification).
- Line references are as of `0b2e5837` (engine) and id1 `9eabf21`.

## Context

Researched 2026-12-21 from the code at `0b2e5837`, FTE's source (`~/Work/private/fteqw`) and the data in `data/`.
Nothing was run in a browser.

### What the engine detects

- **Registered or shareware.** `COM.CheckRegistered` ([Com.ts:277-295](../source/engine/common/Com.ts#L277-L295)) loads
  `gfx/pop.lmp`. If the file is missing, the data counts as shareware. If its CRC16 is not 25990, the boot dies with
  `CorruptedResourceError` ("not genuine registered version"). Otherwise it sets the read-only cvar `registered` to 1.
  The comment there already says the checksum "protects nothing". It carries `// TODO: consider patching it out or
  feature flag it`. It runs in `COM.Init` on the page and on the dedicated server (`NodeCOM` inherits it). The server
  worker gets the result in its init payload (`edition`, [ServerWorkerProtocol.ts:26](../source/engine/common/ServerWorkerProtocol.ts#L26)).
  - Checked 2026-12-21: `gfx/pop.lmp` in Quake's `data/id1/pak1.pak` and in LibreQuake's `data/librequake/pak1.pak`
    is 256 bytes with CRC 25990, so LibreQuake counts as registered (it ships the file for that reason). The repo
    itself ships only the shareware `pak0.pak` (README), so public deploys run as shareware.
  - The event `com.registered` is published with the result and has no subscriber (`grep -rn "com.registered"`:
    only `EngineEvents.ts` and `docs/events.md`).
  - `Sys.Quit` ([client/Sys.ts:392-398](../source/engine/client/Sys.ts#L392-L398)) branches on `com.registered`, and
    both branches hold nothing but commented-out code (WinQuake's end screens).
- **Mission packs.** `-rogue` and `-hipnotic` ([Com.ts:304-310](../source/engine/common/Com.ts#L304-L310)) set
  `COM.rogue`/`COM.hipnotic` and clear `COM.standard_quake`. `InitFilesystem` then adds the `rogue/` or `hipnotic/`
  directory on top of the base ([Com.ts:709-713](../source/engine/common/Com.ts#L709-L713)), but the game module
  is still id1's, which knows none of the mission packs' entities. Nothing reads `standard_quake`. `COM.modified`
  is set in four places and read nowhere.
- **For games.** `CommonEngineAPI` ([CommonEngineAPI.ts:33-63](../source/engine/common/CommonEngineAPI.ts#L33-L63)) gives
  both realms `registered` and `gameFlavors` (`GameFlavors.shareware`, `hipnotic`, `rogue`;
  [GameApiSupport.ts:6-29](../source/engine/common/GameApiSupport.ts#L6-L29)), read from a `GameEdition` the
  composition roots build with `editionOf(com)`. `shareware` in `gameFlavors` only repeats `!registered`.

### What the games read

- **id1** reads `registered` in four places and `gameFlavors` nowhere:
  - the sell screen: `Player._intermissionExit` calls `ShowSellScreen()` at the end of a shareware episode (id1
    `entity/Player.ts:1710`), and the episode finale texts depend on it (`:1739`);
  - `trigger_onlyregistered` (id1 `entity/Triggers.ts:478`);
  - the knight's spike and the enforcer's laser skip their precache on shareware (id1
    `entity/monster/Knights.ts:329`, `entity/Weapons.ts:906`), because the models are only in `pak1.pak`.
- **Hellwave** reads none of it (`grep -rn "registered\|gameFlavors\|ShowSellScreen" source/game/hellwave`: only
  unrelated hits). Its client menu builds no help page (F10 in plan-file-sync.md).

### The sell screen

`ServerEngineAPI.ShowSellScreen` ([ServerEngineAPI.ts:608-613](../source/engine/server/ServerEngineAPI.ts#L608-L613))
writes `svc.sellscreen` (33) into the reliable datagram, so every client gets it. The client's `handleSellScreen`
([ClientServerCommandHandlers.ts:956-958](../source/engine/client/ClientServerCommandHandlers.ts#L956-L958)) runs the
console command `help`. Since F10's fix, id1 registers `help` next to its help page (id1 `client/Menu.ts:644`). The
engine therefore depends on a game registering a command of that name. That dependency is written down only in
`docs/menu-system.md` ("Commands") and in the comment at id1 `Menu.ts:643`.

### Prior art (checked in FTE's source)

- `COM_CheckRegistered` (`engine/common/common.c:5525`) sets the `registered` cvar when `gfx/pop.lmp` exists, with no
  checksum and no error ("Set if quake's pak1.pak is available").
- `-rogue`/`-hipnotic` are game presets in FTE's table (`engine/common/fs.c:159-160`): base `id1`, the pack's
  directory, and the pack's own `progs.dat`. Here, the matching path is a game module, chosen with `-game`.
- `svc_sellscreen` runs `help` (`engine/client/cl_parse.c:8096`, `:9920`), as here today.

## Goals

- The engine decides "registered" the way every Quake engine does (the file exists), without checking a checksum
  and without being able to stop the boot.
- Nothing about mission packs is left in the engine until a game module for one exists.
- The sell screen is id1's own: the engine no longer runs a game command by name, and no longer has a protocol
  message for one game's shareware screen.
- Dead code around these goes: `com.registered`, `standard_quake`, `modified`, the empty branches in `Sys.Quit`.

## Non-goals (this pass)

- id1's shareware behavior (finale texts, `trigger_onlyregistered`, skipped precaches): game logic, unchanged.
- Hellwave's F1 bind to `help` (`Unknown command "help"`, F10): for Hellwave to decide, as before.
- A mission pack game module.
- The other Quake knowledge listed in game-entity-contract.md "Bigger than this plan" (`teamplay` is G1 item 11; menu
  art and `map start` are kept as conventions).

## Design

### A. `registered`: the file exists (Q1)

`COM.CheckRegistered` sets `registered` to 1 when `gfx/pop.lmp` exists, through `LoadOptionalFile` (no miss printed).
The CRC, the `CorruptedResourceError` and the TODO go. (On the dedicated server `LoadOptionalFile` found nothing at
all; fixed in Phase 1, see its entry.) `CRC16CCITT` stays imported in `Com.ts` for the CDN shards
([Com.ts:552](../source/engine/common/Com.ts#L552)). The console line "Playing registered/shareware version." stays.
The `registered` cvar and `CommonEngineAPI.registered` keep their names and meaning; JSDoc says what decides it.

### B. Mission packs and flavors go (Q2)

Deleted: `-rogue`/`-hipnotic` in `InitArgv`, `COM.rogue`, `COM.hipnotic`, `COM.standard_quake`, `COM.modified`
(in `common/Com.ts` and `server/Com.ts`), the two `AddGameDirectory` calls for the packs, `GameFlavors`,
`CommonEngineAPI.gameFlavors`, and `GameEdition.hipnotic`/`rogue`. `GameEdition` keeps `registered` alone. The
interface stays, so the worker payload and the constructors keep their shape. `editionOf` reads only `registered`.
A mission pack becomes a game module of its own, selected with `-game` like any other.

### C. Dead code

- The event `com.registered` (no subscriber): out of `EngineEvents.ts` (both maps) and `docs/events.md`
  (`event-bus-docs-sync`).
- `Sys.Quit`'s `com.registered` branch, with its commented-out lines.

### D. The sell screen as an id1 client event (Q3)

- **id1, server:** a new `clientEvent.SELL_SCREEN` (next free number, 23) in `Defs.ts`, with no arguments, typed in
  `Events.ts`. `Player._intermissionExit` sends it reliably to every client (`IterateClients`,
  `DispatchClientEvent(client, false, ...)`), as Quake's `MSG_ALL` did, instead of calling `ShowSellScreen()`.
- **id1, client:** the per-connection client code subscribes to it, next to the other `clientEvents(...)`
  subscriptions in `ClientAPI` (the per-connection bus is wiped at every disconnect and map load). It opens the help
  page (`Menu.Open('help')`). The `help` command stays for the F1 bind; its comment loses "the engine runs it for
  the sell screen".
- **Engine:** `ServerEngineAPI.ShowSellScreen`, `handleSellScreen` and `svc.sellscreen` go. Protocol.ts gets the
  usual note: `// 33 was sellscreen until protocol 46: a game shows its own sell screen.` No version bump: protocol
  47 was introduced on this branch (model-precache-in-play.md) and has not left it, so no 47 server sends 33.
- A game that reaches its own sell screen and has no client handler for it now shows nothing, rather than printing
  `Unknown command "help"`.

## Phasing

1. **Engine: detection and deletions** (A, B, C). Engine only: no game reads `gameFlavors`, `rogue`, `hipnotic` or
   `com.registered`; `npm run typecheck` confirms it for both games.
2. **The sell screen** (D). id1 first (event, server send, client handler, its `docs/events.md`), then the engine
   removes `ShowSellScreen`, the handler and `svc.sellscreen`, with the id1 pointer bump. Typecheck needs both in one
   step (`submodule-aware-commit`).

## Documentation

- Phase 1: `docs/events.md` (the `com.registered` row out); `docs/game-module-contract.md` line 209 (`gameFlavors`
  out of the list of shared members); JSDoc of `COM.CheckRegistered`, `CommonEngineAPI.registered` and `GameEdition`.
  Check `docs/console.md` and `README.md` for `-rogue`/`-hipnotic`/`registered` (none found on 2026-12-21).
- Phase 2: `docs/menu-system.md` "Commands" (the engine no longer runs `help`); id1's `docs/events.md` (the new
  `client.event-received.23` row); the comment at id1 `client/Menu.ts:643`.
- plan-file-sync.md: G1 item 10 marked done after Phase 2.

## Testing

- Phase 1, `test/common/com.test.ts`: `registered` is 1 for a `pop.lmp` of any content (with the CRC check in place,
  this one fails) and 0 without the file; boot does not throw for a `pop.lmp` with a wrong checksum; the `-rogue`
  test goes. `test/client/page-services.test.ts`, `test/common/server-engine-api.test.ts` and the `GameEdition`
  literals in other tests lose `hipnotic`/`rogue` and the `gameFlavors` assertions. `test/client/client-messages.test.ts`
  mocks `COM: { standard_quake: true }` five times (lines 94-259), which goes too.
- Phase 2, id1: `_intermissionExit` on shareware sends `SELL_SCREEN` to every client and on registered data does not;
  the client handler opens `help`. Engine: no test references `svc.sellscreen` today.
  No browser pass is needed for Phase 1. Phase 2's real path needs the end of e1m7 on shareware data, which is worth a
  browser run if one happens anyway (`changelevel e1m7`, kill Chthon, wait through the finale), but it is not
  required: the menu page opening is the same `Menu.Open('help')` the browser run of 2026-12-19 checked.

## Decisions

Decided with the developer 2026-12-21, each as recommended:

1. **Q1. How registered is decided:** FTE's way. `registered` is 1 when `gfx/pop.lmp` exists, with no checksum and no
   error. Not kept as is (a boot stopped by a checksum that protects nothing), not moved into the game (that would need
   a file-exists API on both game APIs, plus the server side in the worker, for what every Quake engine does).
2. **Q2. Mission packs:** deleted. `-rogue`/`-hipnotic`, `rogue`/`hipnotic`/`standard_quake`/`modified`, `GameFlavors`
   and `gameFlavors` go. Not kept as aliases of `-game`, which would do nothing useful until a mission pack game
   module exists.
3. **Q3. The sell screen:** an id1 client event. The engine drops `ShowSellScreen`, its handler and `svc.sellscreen`.
   Not kept as FTE's convention, because that leaves the engine running a game command by name.

## Phase log

### What actually shipped in Phase 1 (2026-12-21)

- **Shipped** (engine only, committed on `engine-structure`):
  - `COM.CheckRegistered` sets `registered` from whether `gfx/pop.lmp` exists (`LoadOptionalFile`), without a CRC or an
    error, and prints which version is played as before. The `com.registered` event is gone (no subscriber), out of
    `EngineEvents.ts` and `docs/events.md`; `com.argv.ready` no longer names the deleted fields.
  - Deleted: `-rogue`/`-hipnotic` in `InitArgv` and their `AddGameDirectory` calls, `COM.rogue`, `COM.hipnotic`,
    `COM.standard_quake`, `COM.modified` (also the two places in `server/Com.ts` that set it from the pack's file count
    and CRC, with the CRC import), `GameFlavors`, `CommonEngineAPI.gameFlavors`, `GameEdition.hipnotic`/`rogue`
    (`GameEdition` keeps `registered`; `editionOf` reads only that), the empty branches of `Sys.Quit`.
  - **Found on the way, fixed in the same commit:** `NodeCOM` (the dedicated server) overrode `LoadFile` only, so
    `LoadOptionalFile` and `LoadOptionalTextFile` went to the browser's stores, which it does not have, and never found
    anything. The registered check needs it there, and so did `ImageSpriteLoader`'s sidecar (`<image>.json`): a
    dedicated server never read an image sprite's sidecar (its sequences and regions). `NodeCOM` now searches the same
    way for both and prints the miss only for `LoadFile`.
- **Deviations:** the `NodeCOM` fix above. Nothing else.
- **Tests:** `test/common/com.test.ts`, "CheckRegistered": a `pop.lmp` of any content is registered (fails on the old
  code, run in a separate worktree), none is shareware; the `-rogue` test and the `modified` assertion gone.
  `test/server/node-com.test.ts`, "NodeCOM.LoadOptionalFile": finds a file in the game directory (fails on the old
  code), prints nothing for a miss that `LoadFile` reports. `page-services.test.ts` and `server-engine-api.test.ts`
  keep one test each that `registered` is read on use; the flavor tests went with the feature. Other tests lost
  `hipnotic`/`rogue` from their edition literals, `client-messages.test.ts` its `standard_quake` mocks. Last run:
  `npm test` 4059 of 4059, `npm run test:game` 534 of 534, `npm run typecheck` 0 errors, ESLint clean on every changed
  file, both production builds succeed.
- **Verification:** no browser run (nothing visible changed; the console line at boot is the same). Not run on a real
  dedicated server either: the sidecar fix is covered by the unit test only.
- **Docs:** `docs/events.md`, `docs/game-module-contract.md` (`registered` explained, `gameFlavors` out), JSDoc of
  `COM.CheckRegistered`, `COM.registered`, `CommonEngineAPI.registered`, `GameEdition`, `NodeCOM.LoadOptionalFile`.
- **Left open:** nothing for Phase 2.

### What actually shipped in Phase 2 (2026-12-21)

- **Shipped** (id1 and engine, committed on `engine-structure` in both, the engine commit with the id1 pointer):
  - id1: `clientEvent.SELL_SCREEN` (23, no arguments) in `Defs.ts` and `Events.ts`. `Player._intermissionExit` on
    shareware sends it reliably to every spawned client (`IterateClients`, `DispatchClientEvent(client, false, ...)`).
    `ClientGameAPI.init` subscribes it on the per-connection bus and calls the new `Id1Menu.ShowSellScreen`, which
    opens the help page when `Init` built one (the classic front end) and does nothing otherwise. The `help` command
    stays for the F1 bind.
  - Engine: `ServerEngineAPI.ShowSellScreen`, `handleSellScreen` (and its export) and `Protocol.svc.sellscreen` are
    gone; Protocol.ts notes that 33 was `sellscreen` until protocol 46. No version bump (see Design D).
- **Deviations:** the help page check (`Id1Menu.ShowSellScreen` and its flag) was not in the design. A mod without the
  classic front end (`classicFrontend: false`) has no help page, and the engine's `Menu.Open` of an unknown page logs
  an error and switches the keys to a menu that is not there.
- **Tests:** id1 `test/entity/player-lifecycle.test.ts` (shareware: every client gets `SELL_SCREEN` reliably, no map
  is loaded), `test/client/client.test.ts` (the event opens the help page), `test/client/menu.test.ts` (no sell
  screen without the classic front end; the `help` test's comment no longer mentions the sell screen). The first two
  fail on the old code from reading (the old path called `ShowSellScreen`, which the stand-in does not have, and
  nothing subscribed the event); not run against it, since the worktree has no id1 checkout. `events-docs.test.ts`
  checks the new row. Last run: `npm test` 4062 of 4062, `npm run test:game` 537 of 537, `npm run typecheck`
  0 errors, ESLint clean on every changed file, both production builds succeed.
- **Verification:** no browser run. The real path needs the end of e1m7 on shareware data (`map e1m7`, kill Chthon,
  wait through the finale and press a key twice); worth doing in the next browser run. The page that opens is the
  one the browser run of 2026-12-19 opened with `help`.
- **Docs:** `docs/menu-system.md` ("Commands"), id1 `docs/events.md` (`client.event-received.23`), JSDoc of
  `Id1Menu.ShowSellScreen`, the comment at the `help` command.
- **Left open:** Hellwave's F1 bind to `help` (a non-goal, Hellwave's to decide).


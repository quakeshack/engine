# Sync the old `.plan` with the code

## Status

Audit done 2026-12-12 at `58b2dd71` on the `reflections` branch. Reflections has been merged into
`main` since (`8b8548d2`, version 1.4.0), and the audit was re-checked against `main` at `c831cc70`
on 2026-12-19: every finding in sections C, D and F and every count in G1 still holds, and the three
G1 bugs are still open. Two line references had moved and are corrected. No code changed.

Decided with the developer (2026-12-12):

1. `.plan` is retired, and `deprecated-todo-triage.md` with it: every part
   of both has a home now (section H).
2. The engine structure is broken out first (section G1), in the shape proposed there: the bugs as
   single commits, one cleanup plan for the mechanical items, a plan for each design item.
3. All of G1 is done on one branch of its own, created from `main` when the work starts.
4. The first design item is the game entity contract.
5. The resource links in `.plan` are dropped.
6. (2026-12-19) A demo ends quietly: `ClientHost.EndGame` publishes no `host.alert` when a demo
   ends, and id1 keeps showing every alert it gets. Nothing changed in id1.
7. (2026-12-19) F9 is a fourth G1 bug: a client connected to a remote server follows that server's
   `sv_cheats`.
8. (2026-12-19) F10 is a G1 bug: the sell screen shows id1's help screen again. id1 registers the
   console command `help` (opening its help page), as the menu rework had planned and parked
   (`menu-rework.md`, "What's left of the command surface"). The engine keeps running `help` until
   the data editions are redesigned (G1 design item 10).
9. (2026-12-19) game-entity-contract.md: Q1 to Q5 and Q7 answered (its "Decisions"); Q6 waits for a
   suggestion to discuss, written into that plan. The answers to Q7 add G1 design items 10 to 12
   and Phase 7 of engine-structure-cleanup.md.
10. (2026-12-19) game-entity-contract.md Q6: entity callbacks, named for what happens
    (`enteringWater`, `leavingWater`, `touchingLand`), not for the sounds.
11. (2026-12-19) F12 and F13 are G1 bugs, one commit each (G1 bugs 6 and 7).
12. (2026-12-19) `cl_areaportals` stays `0` for now: area portals are an unfinished prototype, buggy as
    the developer remembers them, and have to be redone properly before they are turned on (F5, G2).
13. (2026-12-19) More than 1k NPCs is still a target (section C, G2).
14. (2026-12-21) G1 design item 10 (Quake's data editions) is the next design item:
    [quake-data-editions.md](quake-data-editions.md).
15. (2026-12-21) F14 is G1 bug 8: a static entity or ambient sound made while the map runs is refused with
    `HostError`, like a brush model precached during play (model-precache-in-play.md Q4). Not sent to the connected
    clients as well (that would still be lost after a savegame load, and could overflow the 16 KiB signon during play),
    and not just a warning. id1's `debug_marker` is static only while the map loads (asked while fixing it).
16. (2026-12-21) G1 design items 9 then 11 are next. Item 9 needs no plan: everything it names is deleted, together
    with every `svc` and `clc` name nothing sends or reads (the engine's own reserved ones included).
17. (2026-12-21) G1 design item 11: the engine asks the game through an optional `areTeammates` hook (no hook: nobody
    is a teammate), the game registers `teamplay`, `aim` stays an engine builtin, `team` stays in the contract and
    the `color` command keeps writing it.
18. (2026-12-21) G1 design item 8: when a datagram is full, entity updates go by DarkPlaces-style priority (own, new,
    removed and muzzle-flash entities first, then distance plus waiting time); what does not fit waits instead of
    being freed (entity-update-overflow.md).
19. (2026-12-21) G1 design item 7: id1's entity index is deleted, not finished. Nothing read it, and the lookups (mostly
    when a trigger fires) scan the edicts in the engine; whether an index pays is measured under "More than 1k NPCs"
    (G2) before one is built, and then in the engine behind `FindByFieldAndValue`, for both games.
20. (2026-12-21) G2 starts with "More than 1k NPCs", measured first: [many-npcs.md](many-npcs.md), on its own branch
    `many-npcs` stacked on `engine-structure` until G1's PRs merge.
21. (2026-12-23) "Acknowledged entity deltas" is G2's next item: [entity-delta-acks.md](entity-delta-acks.md), on its own
    branch `entity-delta-acks` from `dev/2.0`. FTE's resend bits, a delivery enum for client events, redundant moves.

**G1 on the branch `engine-structure`** (from `main` at `c831cc70`; not pushed, no PR, the branch
stays open for the rest of G1):

- Committed: `1f5e778a` (this file), `232471af` (`.plan` and `deprecated-todo-triage.md` deleted,
  section H corrected), and the three bugs, one commit each with a test that fails without the
  fix: `d236b66c` (F7, `COM.WriteFile`), `7553df78` (F7, the cheat rule for `eb_topics` and
  `eb_publish`), `39dcb34c` (F1, the end of a demo; checked in a browser on 2026-12-19: a recorded
  demo played to its end, and `stopdemo` during one, bring the main menu back with no alert and no
  world left on screen; a demo loop, ambient sounds and pointer lock after the end were not checked).
  Last run before `39dcb34c`: `npm test` 3872 passing, `npm run typecheck` zero errors, ESLint clean.
- Committed 2026-12-19 (second session): `8ecb7621` (the three plans with the developer's answers:
  decisions 7 to 9 here, "Decisions" in game-entity-contract.md, cleanup Phase 7), `4d3c7068` (F9),
  `73e73885` (F10: id1 pointer bump to `d583f12` on id1's new branch `engine-structure`, and
  `docs/menu-system.md`). Checked in one browser run on 2026-12-19: `help` opens id1's help page and
  Escape closes it; on a local dedicated server, `r_fullbright 1` is refused with `sv_cheats 0` and
  accepted with `sv_cheats 1` (two connections: switching `sv_cheats` during one connection was not
  checked, because the run could not reach the server's console, see F12).
- Game entity contract Phase 1 (engine only) done and committed the same day (see that plan's
  Status and phase log). Last run: `npm run typecheck` 0 errors, `npm test` 3879 of 3880 (the failure is F13,
  not this work), ESLint clean.
- Waiting for the developer: everything under "Open questions" at the end of this file.
- Decided after Phase 1 (decisions 10 to 13): Q6 of the contract, F12 and F13 as G1 bugs, area
  portals to be redone, more than 1k NPCs a target. Recorded in the plans; F12 and F13 not fixed yet.
- Game entity contract Phases 2 to 5 done and committed 2026-12-19/20 (see that plan's Status): the
  contract is finished. F13 now also fails `navigation.test.ts` run alone (2 of 11), since Phase 5 added three box-world builds.
- F13 fixed 2026-12-20 (G1 bug 7), one commit, engine only: `Navigation` no longer leaves a debug timer behind (see
  G1 bug 7). Last run: `navigation.test.ts` alone 25 of 25 runs green (it failed 1 of 12 just before the fix),
  `npm test` 3929 of 3929, `npm run typecheck` 0 errors, ESLint clean. Browser run (one, worker server): `start`,
  `nav_debug_graph 1`/`0`, `nav_debug_waypoints 1`/`0`, `map e1m2` with the graph on, `map e1m3` with both off: no
  errors, each `.nav` loaded once, a few dots seen with the graph on; dots not counted, so their refresh and their
  map after a change are covered by the unit tests only. Waypoint dots need a local build (nav files hold none).
- F12 fixed 2026-12-20 (G1 bug 6), one commit, engine only: an `exec` now holds back the rest of the command buffer
  (see G1 bug 6). Last run: `npm test` 3931 of 3931, `npm run typecheck` 0 errors, ESLint clean. Not run on a real
  dedicated server (see G1 bug 6); worth a `+sv_rcon_password` check in the next browser run.
- 2026-12-20: the developer picked G1 design item 3 (collision out of `server/physics/`) as the next design item.
  Plan written: [collision-to-common.md](collision-to-common.md), its Q1 (move, split and a typed contract, three
  phases) and Q2 (a trace generic on the edict) decided. No code changed.
- G1 design item 3 done 2026-12-20: all three phases of [collision-to-common.md](collision-to-common.md),
  each phase committed on `engine-structure`.
  Collision lives in `common/collision/`, typed on a `CollisionEdict` contract; nothing under `client/` imports
  `server/physics/`, nothing in `common/collision/` imports `client/` or `server/`. Left open there: its decision 6
  (tests reaching into `_` members of the collision classes). Live check by the developer afterwards: succeeded. Decision 6 became Phase 4 of that plan (approach picked by the
  developer 2026-12-20), done 2026-12-20: the collision classes' internals are `protected` or `#private`, the tests
  go through public behavior or a test subclass (`ScriptedServerCollision`). Its follow-ups (duplicate tests across
  two files, other classes' `_` members) are listed in that plan's Phase 4 log.
  Last run: `npm test` 3933 of 3933, `npm run typecheck` 0 errors, ESLint clean, both production builds succeed.
- [engine-structure-cleanup.md](engine-structure-cleanup.md): all seven phases done 2026-12-20 (the "Mechanical
  cleanup" group of G1 below); see that plan's Status for which are committed. Last run: `npm test` 3947 of 3947,
  `npm run typecheck` 0 errors, ESLint clean, both production builds succeed.
- 2026-12-20: the developer picked G1 design item 4 (cvar system) as the next design item. Plan written:
  [cvar-system.md](cvar-system.md), its Q1 to Q4 decided (declared ranges that every `set()` clamps, `DEFERRED` as a
  latch for the next map, an `onChange` callback for the owner, engine and both games), four phases. No code changed.
- [cvar-system.md](cvar-system.md) Phase 1 done 2026-12-20 (declared ranges, the owner's `onChange`). Last run:
  `npm test` 3960 of 3960, `npm run typecheck` 0 errors, ESLint clean.
- [cvar-system.md](cvar-system.md) Phase 2 done 2026-12-20 (the latch: `LATCH`, `Cvar.pending`, `cvar.latched`,
  `ApplyLatched()` at both map starts, across the worker), committed as `48baba01`. Last run: `npm test`
  3980 of 3980, `npm run typecheck` 0 errors, ESLint clean.
- [cvar-system.md](cvar-system.md) Phase 3 done 2026-12-20 (the engine's variables declare their ranges, the hand
  clamps and their helpers gone, browser pass verified), committed as `56e5dc9f`. Last run: `npm test` 3967 of 3967,
  `npm run typecheck` 0 errors, ESLint clean.
- [cvar-system.md](cvar-system.md) Phase 4 done 2026-12-20 (both games declare their ranges: id1's `skill` and
  options sliders, Hellwave's latched `hw_rounds`, `hw_quiet_time` and its new-game menu; a browser pass with each
  game verified), committed as id1 `cfcd494`, Hellwave `2d14848` and the outer commit with the id1 pointer. The plan is done, and with it G1 design item 4. Last run: `npm test` 3969 of
  3969, `npm run typecheck` 0 errors, ESLint clean.
- 2026-12-20: the developer picked G1 design item 2 (client API names) as the next design item. Plan written:
  [engine-api-names.md](engine-api-names.md), its Q1 to Q4 decided (PascalCase methods and camelCase properties on both
  engine APIs, `CL`/`SV`/`VID`/`SCR` replaced by the topic namespaces `View`, `Screen`, `Time`, `Session`, an `Iterate`
  prefix for generators, reaching both APIs, `ServerEngineAPI extends CommonEngineAPI` and the engine's and games' own
  generators), three phases, each moving engine and both games together. No code changed.
- Left open from cvar-system.md Phase 4: a live check of mouse clicks and drags on id1's options sliders and
  Hellwave's new-game number fields (the headless runs used the keyboard only).
- [engine-api-names.md](engine-api-names.md) Phases 1 to 3 done 2026-12-20 (the client API, the server API on
  `CommonEngineAPI`, the engine's and games' own generators named `iterate*`, linted by `quakeshack/iterate-prefix`),
  committed (id1 `c09a488`, `e866864`, `9eabf21`, Hellwave `846fce6`, `e2d2807`, `f795497`, and the outer commits with
  the id1 pointer). The plan is done, and with it G1 design item 2.
- 2026-12-20: the developer picked G1 design item 5 (timers bound to scopes) as the next design item. Plan written:
  [timer-owners.md](timer-owners.md). Of the 16 timers only two belong to a map or a connection, and both already end
  with it; the leaks belong to sockets, the WebRTC driver and the page. Q1 decided: each owner clears its own timer, no
  `Scope` and no new abstraction. Two phases, engine only. No code changed.
- [timer-owners.md](timer-owners.md) Phases 1 and 2 done 2026-12-20 (WebSocket delays owned by the socket, the WebRTC
  signaling socket released when nothing needs it, a full `WebRTCDriver.Shutdown`; `PeerRelay` stopped at
  `host.shutting-down`, GL's profiling interval cleared by `GL.Shutdown`, the rule in the code style guide). The plan
  is done, and with it G1 design item 5. See that plan's Status for which phases are committed.
- Fixed after timer-owners.md, as bugs (2026-12-20, `39422fd6`, `f489936a`; details at the end of that plan): `quit`
  typed in the console did not write `config.cfg`, ran the rest of the buffer against a shut-down engine and read from
  the closed socket; a client that left while the map loaded called the game's `shutdown()` without `init()`.
- Left open from that run: `SessionDiscovery` reconnecting after `Sys.Quit`, and "Only the server may changelevel"
  printed at `quit`. Both fixed 2026-12-21 as bugs, no plan, one commit each, each with tests that fail on the code
  before (run in a separate worktree):
  - `43e4f53c`: `SessionDiscovery` (the menu's session list). The game's menu stays subscribed when the page quits, and
    nothing but the last unsubscribe ended the channel, so the `/browser` socket, its ping probes and its 5 s
    reconnect timer outlived the engine. While anyone subscribes, it now listens for `host.shutting-down` and then
    drops its subscribers and disconnects (before `net.Shutdown`, which its probes use). Tests:
    `session-discovery.test.ts`, "SessionDiscovery at host.shutting-down" (open channel closed and probes stopped,
    a pending reconnect cancelled, no bus listener left after the last unsubscribe; the first two fail on the old
    code). JSDoc of `SessionDiscovery.subscribe` and `Multiplayer.SubscribeSessions`.
  - `2df790b0`: the `changelevel` message. Hellwave restarts its map (`ChangeLevel`) when its last player leaves.
    With the server in a worker, the page's `clc_disconnect` and the channel's close reach it as packets, each running
    a frame (`createServerWorker.ts`), ahead of the `stop` request: one frame drops the player and the game queues
    `changelevel`, the next sends it as a `session-request`, and the page, whose mirror already says the server is
    stopped, prints the refusal from `Changelevel_f`. With the server in the page's thread (`?serverthread`), dropping
    the clients at shutdown queues the same change in the page's own buffer, which a `quit` clears but a plain
    `disconnect` runs. Fixed at both ends: `ServerEngineAPI.ChangeLevel` queues nothing once the server is not
    active, `ClientHost.HandleSessionRequest` drops a request once the page has stopped that server. Tests:
    `server-engine-api.test.ts`, "ChangeLevel" (running server queues it, stopped server does not);
    `server-host-shutdown.test.ts`, "a game that changes the level while its clients are dropped changes none";
    `client-host.test.ts`, "drops a level change asked for by a server the page has stopped" (the restart test there
    now installs a running server). `docs/server-worker.md`, "Level changes and restarts". The chain was worked out
    from the code and pinned by the tests at each end, not watched in a browser; the in-thread `disconnect` case was
    found by reading only.
  - Last run: `npm test` 4035 of 4035, `npm run typecheck` 0 errors, ESLint clean on every changed file. No browser
    run. Worth checking in the next one: `quit` on a Hellwave map with the menu's session list open (no reconnect
    lines, no `changelevel` message), and quitting mid-load, not run in a browser again since its fix.
- 2026-12-21: the developer picked G1 design item 6 (model precache during play, F2) as the next design item. Plan
  written: [model-precache-in-play.md](model-precache-in-play.md), its Q1 to Q7 decided, each as recommended (one
  `svc.precache` in the FTE/DarkPlaces shape replacing `svc.loadsound`, protocol 47; the entity shows nothing until
  its model has loaded and is filled in then; sounds in the same plan; brush models refused during play; savegames
  remap `modelindex` by name; `ClientEngineAPI.FindModel`; unit tests only for the model path). Three phases,
  engine only. Found while researching it: sounds precached during play are broken today (id1's `startSound`
  precaches first, so `svc.loadsound` never goes out, and where it does it is unreliable and arrives after the
  sound; that plan's Phase 1), and F14 below. No code changed.
- [model-precache-in-play.md](model-precache-in-play.md) Phases 1 to 3 done 2026-12-21, in one session at the
  developer's request: `svc.precache` (protocol 47) replaces `svc.loadsound`; sounds and models precached during play
  reach every connected client reliably, a sound's first play goes after its announcement, the client loads a late
  model without blocking and fills it in on the entities that have its index, brush models are refused during play,
  `ClientEngineAPI.FindModel`, savegames remap `modelindex` by name. G1 design item 6 is done. Reviewed by the
  developer and committed, one commit per phase. Last run: `npm test` 4057 of 4057,
  `npm run test:game` 532 of 532, `npm run typecheck` 0 errors, ESLint clean, both production builds succeed. No
  browser run.
- 2026-12-21: the developer picked G1 design item 10 (Quake's data editions) as the next design item and decided
  F14 (decisions 14 and 15). Plan written: [quake-data-editions.md](quake-data-editions.md), its Q1 to Q3 decided,
  each as recommended (`registered` when `gfx/pop.lmp` exists, FTE's way, with no checksum and no boot error;
  `-rogue`/`-hipnotic`, `GameFlavors` and `gameFlavors` deleted; the sell screen an id1 client event, `svc.sellscreen`
  gone). Two phases: engine only, then id1 with the engine. No code changed.
- 2026-12-21, one session at the developer's request: G1 bug 8 (F14) fixed and committed (see G1 bug 8), then
  [quake-data-editions.md](quake-data-editions.md) Phase 1 (see that plan's phase log; it also fixes the dedicated
  server's `LoadOptionalFile`, which found nothing, so image sprite sidecars were never read there).
- Then, in the same session, [quake-data-editions.md](quake-data-editions.md) Phase 2: the sell screen is id1's own
  client event, `svc.sellscreen` gone. The plan is done, and with it G1 design item 10. Last run: `npm test` 4062 of
  4062, `npm run test:game` 537 of 537, `npm run typecheck` 0 errors, ESLint clean, both production builds succeed. No
  browser run; worth checking in the next one: the sell screen at the end of e1m7 on shareware data, and Hellwave with
  `hw_debug_spawnpoints 1` on a map whose `INACTIVE` monster spawn zone is used during play (markers appear, no error).
- 2026-12-21: the developer picked G1 design items 9 and 11, in that order (decision 16). Item 9 done and committed
  (see G1 design item 9). Last run: `npm test` 4063 of 4063, `npm run test:game` 537 of 537, `npm run typecheck`
  0 errors, ESLint clean, both production builds succeed. No browser run.
- Then, in the same session: G1 design item 11, [teamplay-to-game.md](teamplay-to-game.md) written, decided
  (decision 17) and done in one phase, committed in id1, Hellwave and the outer repo. Last run: `npm test` 4073 of
  4073, `npm run test:game` 540 of 540, `npm run typecheck` 0 errors, ESLint clean, both production builds succeed.
  No browser run; worth checking in the next one with two players: `say_team` with `teamplay 1` and matching pants
  colors.
- 2026-12-21: the developer picked G1 design item 8 (entity updates on overflow). Plan written,
  [entity-update-overflow.md](entity-update-overflow.md), Q1 decided (DarkPlaces-style priority, decision 18), both
  phases done and committed in the same session at the developer's request. G1 design item 8 is done. Last run:
  `npm test` 4085 of 4085, `npm run typecheck` 0 errors, ESLint clean, both production builds succeed. No browser run.
- 2026-12-21: G1 design item 7 (entity index), decided with the developer (decision 19): deleted, no plan, one commit in
  id1 and the outer commit with the id1 pointer (see G1 design item 7). Last run: `npm test` 4086 of 4086,
  `npm run test:game` 541 of 541, `npm run typecheck` 0 errors, ESLint clean, both production builds succeed. No browser
  run (nothing a player sees changed).
- **G1 is done**: all bugs, the mechanical cleanup and design items 1 to 12. Pushed and in review since 2026-12-21:
  quakeshack/engine#20, quakeshack/game#3 (id1, merged first and not squashed: the engine's pointer names its head) and
  quakeshack/hellwave-game#2 (merged together with the engine; it also carries two game-entity-contract commits that had
  sat unpushed on Hellwave's local `main`). The browser checks still open are listed in the engine PR. Next: G2, broken
  out plan by plan. The cleanup's Q3 was decided in its Phase 3.
- 2026-12-21: G2 began with "More than 1k NPCs" (decision 20): [many-npcs.md](many-npcs.md) written, its Q1 to Q3
  decided (a Hellwave horde, an engine `spawn` cheat, the sound limit above edict 4095 fixed as its Phase 1). No code
  changed.
- 2026-12-22: **"More than 1k NPCs" is done**, G2's first item: [many-npcs.md](many-npcs.md) has no phase left (eight
  phases; the server at 22.0 ms with 1000 monsters and 4 players, budget 25; the client at 15.7 ms with 200 monsters
  drawn, budget 16). What it leaves open is in its phase log (entities numbered 4096 and up in a browser, the client with
  1000 monsters, a mirror in view about 2 ms over the budget, a chasing horde seen in motion).
- 2026-12-22: a review of `engine-structure` and `many-npcs` before the merge (four read-only reviews by area, then the
  fixes) found one regression of G1 and four smaller things, all fixed on `many-npcs`: `say_team` reached only its
  sender with `teamplay` 0 (the contract gained an optional `usesTeams`, [teamplay-to-game.md](teamplay-to-game.md)),
  Hellwave's ranges for `hw_rounds` and `hw_quiet_time` refused what a config could set before, the octree's node
  bounds (many-npcs.md), the loopback driver's buffer ([entity-update-overflow.md](entity-update-overflow.md)), the
  skeletal GL objects at `gl.shutdown`, and three ESLint errors from `intermission` becoming an enum. Last run:
  `npm test` 4148 of 4148, `npm run typecheck` 0 errors, ESLint clean on `source`. No browser run.
- **Where the branches stand (2026-12-22), replacing the merge notes of the "G1 is done" entry above**: `many-npcs`
  holds all of `engine-structure` and 14 commits more in the engine, two more in id1 (`9ace45f`, `4f1ab89`) and one more
  in Hellwave (`2a35d3b`). None of the three `many-npcs` branches is pushed, and the open PRs (quakeshack/engine#20,
  quakeshack/game#3, quakeshack/hellwave-game#2) still name `engine-structure`: they carry G1 without the review's
  fixes, the `say_team` one among them. The engine's id1 pointer on `many-npcs` names `4f1ab89`, which is on no remote
  yet. So `many-npcs` is what gets merged, in this order: id1 pushed and merged first and not squashed (the pointer
  names its head), then Hellwave together with the engine. `main` has not moved since `c831cc70`, so the engine merge
  is a fast-forward. Next in G2: not decided.
- **The rework merges into `dev/2.0`, not `main` (2026-12-22, decided with the developer), replacing the merge target
  of the entry above**: protocol 48 and the changed game module contract make this version 2.0.0, called only once
  the rework's open todos are done. Until then `main` stays at 1.4.0 and releasable, and the branch `dev/2.0` exists
  in all three repositories, branched from each `main`; the engine's carries `2.0.0-dev` in `package.json`,
  `package-lock.json` and `Def.productVersion` (`33a93e8c`). The game PRs (quakeshack/game#3,
  quakeshack/hellwave-game#2) and quakeshack/engine#20 target `dev/2.0`, with quakeshack/engine#21 stacked on #20
  (GitHub refuses a new base for a stacked PR: the developer dissolved the stack, changed the base and stacked them
  again). All three `many-npcs` branches are pushed by now, and in both games `engine-structure` was fast-forwarded to
  `many-npcs` (id1 `4f1ab89`, Hellwave `2a35d3b`), so the game PRs carry the review's fixes.
- **The engine's two PRs are in `dev/2.0` (2026-12-23)**, each squashed into one commit: quakeshack/engine#20 as
  `61e1a1e4`, quakeshack/engine#21 as `d807a46d`. The phase commits the plans name by hash are on the branches
  `engine-structure` and `many-npcs` only, which therefore stay (as `reflections` and
  `engine-architecture-modernization` did). The two game PRs followed the same day: quakeshack/game#3 with a merge
  commit (`9e8a9dd`, not squashed: the engine's pointer in `dev/2.0` names id1's `4f1ab89`, which is in id1's
  `dev/2.0` that way), quakeshack/hellwave-game#2 squashed (`a88d897`). Nothing of G1 or "More than 1k NPCs" is left
  unmerged in any of the three repositories. Rules for `dev/2.0` from here: one
  squashed commit per PR; a branch that touches the protocol or the game contract starts from it; when a fix lands on
  `main`, `dev/2.0` is rebased onto `main` (not merged with it), so that 2.0.0 reaches `main` as a fast-forward, never
  as a squash. The todos that gate 2.0.0 are listed below ("Before 2.0.0").

- 2026-12-23: the developer picked "Acknowledged entity deltas" as the next item (decision 21). Plan written:
  [entity-delta-acks.md](entity-delta-acks.md), its Q1 to Q3 decided. No code changed.
- 2026-12-23: **"Acknowledged entity deltas" is done**, all six phases, on `entity-delta-acks` in the engine and both games.
  Merged into `dev/2.0` the same day: quakeshack/engine#24 squashed (`1d7e2f54`), quakeshack/game#4 (`2408c91`) and
  quakeshack/hellwave-game#3 (`77abbe1`) with merge commits. Next: "Before 2.0.0" below; in G2, not decided.
- 2026-12-23: "Before 2.0.0" continued: the open browser checks are one list now, and the headless half is done
  ("Browser checks before 2.0.0"). Eight findings, F15 to F22, one of them new in 2.0 (F22).
  F22 (engine) and F17 (id1) fixed the same day at the developer's request, on a branch `release-checks` in both, from
  `dev/2.0`, not pushed; `npm run test:engine` 3705 of 3705, `npm run test:game`
  548 of 548, `npm run typecheck` 0 errors, ESLint clean on the changed files. Next: the
  developer decides on the other findings and goes through list B; then the rebase onto `main` and the version.
- 2026-12-23: the developer decided to fix all findings before 2.0.0. F15, F16 and F18 to F21 fixed in the engine, on
  `release-checks`, committed there; no game repo touched. Every fix has tests, and the tests of F15, F16, F18, F19, F20 and
  F21 were seen to fail without it. Last run: engine tests 3743 of 3743, `npm run test:game` 548 of 548, `npm run typecheck` 0
  errors, ESLint clean on the changed files, both production builds succeed. Checked in headless Chromium in two runs (results with
  each finding below). Next: list B, then the rebase onto `main` and the version.

### Before 2.0.0

A proposal of 2026-12-23, for the developer to correct. What changes the protocol or the game contract has to land before the
release; everything else can come at any time.

- [x] [entity-delta-acks.md](entity-delta-acks.md): protocol 49, and the delivery of client events (contract). *Merged
      2026-12-23.*
- [x] The deprecated `ServerEngineAPI.Navigate` removed (contract). Nothing called it, in the engine or either game. *Done
      2026-12-23.*
- [x] F22 below: the backlog limit of the data channel dropped datagrams without congestion (new in 2.0). *Fixed 2026-12-23,
      `22d65415` on the branch `release-checks`.* The other findings below are fixed too, at the developer's request.
- [ ] The browser checks quakeshack/engine#20, [many-npcs.md](many-npcs.md) and [entity-delta-acks.md](entity-delta-acks.md)
      leave open: one list, "Browser checks before 2.0.0" below. *Headless ones done 2026-12-23; the developer's (list B) are open.*
- [x] The engine's `dev/2.0` rebased onto `main` first: `main` has `61d45dbd` (the fix for vanishing game fields, on its own there),
      which `dev/2.0` has only inside the squash `1d7e2f54`, so a fast-forward is not possible as it stands. Tried on 2026-12-23 in a
      throwaway worktree, nothing pushed: the one conflict is `test/client/client-server-command-handlers.test.ts` at `1d7e2f54`;
      with that commit's version of the file the result is the same tree as `dev/2.0` at `a2ea7abc`, so what was checked before
      the rebase holds after it. It rewrites `dev/2.0` (a force push, and new hashes for the commits these plans name). Both games'
      `dev/2.0` already contain their `main`. *Done 2026-12-26, the old head was `e6373f11`: hashes of `dev/2.0` commits in these plans
      are from before the rebase.*
- [x] Both games' `dev/2.0` in their `main`. *Done 2026-12-26 by rebase merges (quakeshack/game#8, quakeshack/hellwave-game#9), so the
      commits have new hashes. Their `dev/2.0` was reset to `main`, and the engine's pointer names id1's `459754c`.*
- [x] `2.0.0-dev` becomes `2.0.0` (`package.json`, `package-lock.json`, `Def.productVersion`). *Done 2026-12-26.*
- [ ] The engine's `dev/2.0` reaches `main` as a fast-forward: quakeshack/engine#36.

Not gating: [reflections-structure.md](reflections-structure.md) (moves code only), splitting `NetworkDrivers.ts`, renaming
`moveTypes` (in `source/shared/`, but no game uses it), the runtime fog API (only adds to the contract), area portals,
printing without a notify line as a print option (G2, "Features named by TODOs"; decided 2026-12-23: an optional argument of
`ConsolePrint` only adds to the contract, and `\x03` keeps working until then).

### Browser checks before 2.0.0

Collected 2026-12-23 from quakeshack/engine#20 ("Not checked in a browser yet"), [many-npcs.md](many-npcs.md) (every phase's
"Not checked" and "Left open") and [entity-delta-acks.md](entity-delta-acks.md) (Phase 5's "Not checked", and what Phases 3 and 4 had
not checked and Phase 5 neither checked nor listed again). The source is in brackets: E20, N and A with the phase. A result stands
behind its entry; a tick means it was checked, not that it was good.

**List A is done** (2026-12-23, six runs, development builds of `a2ea7abc`, `browser-ui-verification` subagents; the causes
given for F15 and F17 to F20 and F22 were confirmed in the source). Sounds were checked as started, never by ear. List B is the developer's and open.

**A. Headless Chromium** (software GL, one run at a time; [docs/browser-verification.md](../docs/browser-verification.md)):

- [x] A1. id1: a demo loop goes on to the next demo; no ambient or static sound channel is left when a demo has ended (E20).
      *The loop fails: F15. After a demo or `stopdemo` no static or dynamic channel plays, the ambient ones are at gain 0, the
      menu is back. Checked with demos recorded for it: the pak's own are protocol 15, which no longer plays.*
- [x] A2. id1: a model and a sound precached during play reach the client, `ent_create` of a monster the map does not have (E20).
      *Good: a shambler on e1m1, its model and nine sounds precached during play, drawn, its sounds started (server in the
      worker).*
- [x] A3. id1: attack and use, and an impulse given during a pause (A4).
      *Good. The weapon asked for during a pause comes once, when the game goes on.*
- [x] A4. id1: riding lifts and other moving brushes (N7); a door with `net_fakeloss` on (A5).
      *Good: a lift and doors on e1m1, also with 0.2 (`status` 27), the same position on both sides at rest. No train.*
- [x] A5. id1: the finale at the end of an episode with registered data (A3), and the sell screen on shareware data (E20).
      *Good, both, up to the next map. The level was ended by its exit, Chthon not killed. For shareware data the loose 3 byte
      `gfx/pop.lmp` in `data/id1` has to go as well as `pak1.pak`, it alone makes the game registered.*
- [x] A6. id1's options sliders and Hellwave's new-game number fields by mouse click and drag (E20). Synthetic mouse events, no
      hovering: B2 has the real mouse.
      *Clicks good on five sliders and the number fields, up to the values the game starts with. Sliders have no dragging: a held
      button does nothing (`Slider` only knows a click). A number typed above the maximum stays on screen while the field has the
      focus, the value is clamped.*
- [x] A7. A dedicated server: `+sv_rcon_password` on its command line holds (F12), and `sv_cheats` switched during one
      connection is followed by the client (E20).
      *Good, both: the command line wins over `config.cfg`; `r_fullbright` is refused, accepted, and reset with the switch.*
- [x] A8. Hellwave: `quit` with the session list open, and `quit` while a map loads (E20).
      *Good with the session list open (12 s watched). While a map loads: good early, F16 late.*
- [x] A9. Hellwave: `hw_debug_spawnpoints 1` and an `INACTIVE` spawn zone used during play (E20).
      *Good on `hw_e1m2` (zone `t73`): 12 markers on both sides, no error.*
- [x] A10. Hellwave: buying, `NAV_HINT`, the second round (A5).
      *Good, the second round also with `net_fakeloss 0.2`. A weapon can be bought again for its ammo, as the game is written.*
- [x] A11. Skeletal models: another player (shirt and pants colors, spine bend), view weapons, translucent ones (N6).
      *Good: colors in both games and changed during play, gun and axe, spine bend, all eight view weapons, a translucent hell
      knight. Found F17. B9 came out of it.*
- [x] A12. Entities numbered 4096 and up: seen, moving and heard (N1, N3); 1000 monsters around the client (N3, whether it is
      right, not how fast).
      *Good, both: 20 soldiers numbered 4200 to 4219, 204 sounds with their real numbers; 1010 monsters in view, all on the client
      within 0.15 units. Found F18.*
- [x] A13. A full datagram: what does not fit waits, nothing is dropped, the near and the moving come first (E20).
      *Good: 1433 items new at once, 897 in a full datagram of 65535 bytes, the rest in the next, nothing lost. New entities all have
      the top priority and go by number, so near ones can wait a frame. The order by distance was not reached.*
- [x] A14. A crowd that chases and pushes the player: no stuck player, client and server agree at rest (N7).
      *Partly: agreement at rest, no overlap, nobody thrown about, with and without loss; but the player stood boxed in for most of
      it, so walking through a crowd stays with B3. Found F19 (mesh models).*
- [x] A15. Two pages: `say_team` with `teamplay 1` and with `0` (E20).
      *Good between clients. The host of a listen server reads the other team's chat: F20.*
- [x] A16. Two pages, Hellwave: joining a running round (A3).
      *Good: the late joiner spectates, has the right values and monsters, plays and buys from the next round on, and can leave and
      come back. Found F21.*
- [x] A17. The backlog limit in the game itself: a horde over a data channel with real loss (A5).
      *Failed: F22, fixed and run again there. The limit does bound the channel, nobody was dropped, and everything agreed 4 s after the loss ended. Its benefit in
      the game was not seen: at up to 45 kB per second the channel did not fall behind without it either.*

**B. The developer** (a real GPU, a real mouse and ears, a second machine):

- [ ] B1. Mouse look: turning while walking, after a teleporter and a respawn, on a remote server too (A2, A4, A5, N7); pointer
      lock after a demo ends (E20).
- [ ] B2. A real mouse on the sliders and number fields of A6 (E20).
- [ ] B3. A chasing horde in motion on the real GPU: how it moves (N5), its shadows (N6), walking through it (A14 could not), jitter
      at 60 frames per second (N7).
- [ ] B4. The client with 1000 monsters on the real GPU: the frame time (N3). The budget was only ever measured with 200 drawn.
- [ ] B5. A game at the real GPU's frame rates since the acknowledged deltas (A1 to A5): anything that stutters or snaps.
- [ ] B6. Two machines over WebRTC, on a real network and on a bad one (wifi at its edge, a phone's hotspot) (A5).
- [ ] B7. Listening: music, ambient sounds gone after a demo (E20), monsters' sounds in a horde (N1, A3, A5).
- [ ] B8. Firefox and Safari (A5).
- [ ] B9. A look at the thunderbolt's view model in Hellwave: is the red-edged band at its right meant to be there (from A11)?

**Found by these runs** (numbers go on from section F; all are fixed). F22 is new in 2.0. The code
behind F15 and F17 to F20 is the same in `main`; F16 and F21 were not compared:

- **F22. The backlog limit drops datagrams on a perfect network.** `PeerRelay.pump` forwards all the worker has sent in one task, and
  `bufferedAmount` does not go down within a task, so the check in `WebRTCDriver` counts what the same burst has just queued:
  past 4000 bytes the rest is dropped, and that is the newest. Without any loss, 233 to 242 monsters: 23 % of the datagrams dropped
  with a host at about 12 frames per second, 36 % at `sys_ticrate 0.014` (in both the buffer was empty at the first send of every
  task), 86 % on a slower page. A host that keeps up rarely has two datagrams in a task at 20 server frames; a hitch
  has, and so should a tab in the background (timers slowed to one a second; from reading, not tried). *Fixed 2026-12-23,
  engine only: what counts is what waited before the current task sent anything (`WebRTCDriver.#backlogBeforeTask`), so a burst goes out
  whole or not at all. Test: `network-drivers.test.ts`, "sends a burst whole ..." (fails without the fix). The two pages again, 236
  monsters, about 12 frames per second, 15 to 20 s each:*

  | Link | dropped before | dropped now | the guest's state behind the host's (median, 95 %) |
  |---|--:|--:|---|
  | perfect | 115 of 508 | 0 of 397 | none |
  | 5 % loss, 30 ms each way | 324 of 1294 | 23 of 514 | 0.05, 0.20 s |
  | 160 kbit/s, 30 ms, too slow for the scene | not taken | 313 of 532 | 0.89, 1.37 s |
  | the same with the limit off | not taken | 0 of 532 | 5.6, 10.2 s, and growing |

  *The last two rows are the limit's benefit in the game, which A17 had not seen. With it the age still crept up over the 20 s (medians per
  5 s from 0.66 to 1.12 s) while the channel's own queue stayed under 12.1 kB; whether it levels off was not measured. Nothing was missing
  or different 4 s after the link was good again.*
- **F15. A demo loop repeats one demo.** `client.signon` calls `M.CloseMenu()`, and `M.ReturnToGame()` then always writes back the
  `demonum` saved when a menu was last opened, also when none is open, over the one `playNext()` has just advanced. After a loop,
  a plain `playdemo` goes on into the loop as well. *Fixed 2026-12-23: the menu gives back only a place it took from a demo that was
  playing, and forgets it when the client disconnects; `demos` sets its place after disconnecting. That uncovered a second bug: every demo
  after the first played in about 1.3 s instead of 7, because the signon of the last demo tied the new one's clock to the old
  time (`ClientDemos.startPlayback` starts the signon over). Tests: `menu.test.ts`, "the menu and a demo loop"; `client-demos.test.ts`, "every demo of a
  loop plays by its own clock". Browser: b, c, a, b, c, a, each as long as with `playdemo`. A menu left open when a demo ends still
  ends the loop, as before.*
- **F16. `quit` late in a map load throws.** The world model's load goes on after `GL` is shut down (`GLTexture.upload` reads
  `createTexture` of null). The page is ending anyway: an error in the console, nothing else. *Fixed 2026-12-23: the precache chain in
  `ClientServerCommandHandlers.ts` stops once the host is down. Test: `client-server-command-handlers.test.ts`, "quitting while the map
  loads". Browser: `quit` at delays from 1 to 2100 ms after `map e1m1`, no error.*
- **F17. A player who runs along a world axis stands.** id1's `PlayerEntity._stateAssertStanding` asks for a velocity in x *and* y
  where it means *or*. Other players see it, in Hellwave too. *Fixed 2026-12-23 in id1, `72a22bd` on its branch
  `release-checks`. Test: `player-weapons.test.ts`, "standing turns into
  running ..." (fails without the fix); not looked at in a browser again.*
- **F18. A client dropped for an overflow is not told why.** `Server.dropClient` appends its reason to the overflowed buffer, which starts in
  the middle of a message: the client stops at `Unknown server message 227`. Reached with 1000 monsters spawned in one frame
  (Hellwave sends `monsters_total` reliably for each, about 21 bytes; 700 fit): entity-delta-acks.md, "Found on the way" 7, with
  spawns instead of kills. *Fixed 2026-12-23: the buffer is cleared before the reason when it overflowed or has no room for it. The
  overflow itself is as it was. Test: `server-drop-client.test.ts`, "the reason it sends". Browser: 1000 monsters in one frame, the client reads
  "Connectivity issues, too many messages".*
- **F19. Players walk through `SOLID_MESH` entities.** The physents of server and client take `SOLID_BSP`, `SOLID_BBOX` and
  `SOLID_SLIDEBOX` only. Tried with a `misc_model`; Chthon and Shub-Niggurath are `SOLID_MESH` too (not tried). Traces do hit them.
  *Fixed 2026-12-23: players run into the triangles, not the box, on the server and in prediction (`collision/TriangleMoveBlocker.ts`, an exact
  sweep; docs/skeletal-models.md, "Collision"). An entity without a size does not block (Chthon before he rises). Tests:
  `player-mesh-movement.test.ts`, among them 5000 random moves against a cube as a mesh and as a box, which end in the same place. Browser: walking into,
  sliding along, jumping and dropping onto a box, server and client at the same place, also with the server in its worker. Only looked at
  lightly: the risen Chthon, who moves (client and server up to 9 units apart while he pushes the player). Not tried: Shub-Niggurath, and the
  cost of large animated meshes.*
- **F20. The host of a listen server reads every team's chat**, and every line twice: `ServerHost.say` prints each line to the server's
  console, which on a listen server is the host's. *Fixed 2026-12-23: only a dedicated server prints chat to its console. Test:
  `server-host.test.ts`, "the console of the server". Browser: the other team's `say_team` does not show, `say` shows once.*
- **F21. A guest is not told that the host quit**: "lost server connection" instead of "Server shutting down". *Fixed 2026-12-23. The page
  closed its guests before the worker's goodbye came, closing a peer connection threw away what was on its way, the master server's
  `session-closed` could overtake it, and messages waiting on a closed socket were not read. Now the relay says goodbye itself and the
  connection closes after delivery (docs/webrtc.md, "Closing"). Tests: `peer-relay.test.ts`, `network-drivers.test.ts`. Browser: the
  guest reads it 0.6 s after `quit` and after `disconnect`, stays through a `changelevel`, and is dropped by `map`, with the same message.*

Not a browser check, but from the same lists: `hw_doom.nav` is out of date (version 3, N3; the command `nav` on the running map
rebuilds it). And one that none of the three lists has: game-entity-contract.md Phase 3 parked its run for the developer (on e1m1 a
monster landing, a splash, picking up items from the usual distance, walking onto a plat).

Line references are as of `c831cc70`; the commits above moved none of those in G1 (checked), and
F1 and F7 describe the code as it was before their fixes. The ones in sections C, F and G1 were
re-checked by hand; the rest come from the read-only audit and were not re-verified one by one.

[reflections-structure.md](reflections-structure.md) (not started, moves renderer code only) is
also waiting for a branch from `main`. It touches none of the files G1 does, so the order between
the two is free.

## Context

The `.plan` in the repository root was the to-do list and development log until 2026-08-02. About
135 commits have landed since then, and tracking moved to `plans/` (43 plans with a Status section
each) and the `plan-first-workflow` skill. `README.md` has a short Roadmap as well. `.plan` was never
updated, so its to-do list no longer says what is open.

This file records, for every open `[_]` item and every idea in `.plan`, whether it is done, partly
done, not done or no longer relevant, so the open ones can be broken out. Four read-only agents read
the engine, id1 and Hellwave source against each item; a sample of their claims was re-checked by
hand. Nothing was run and nothing was checked in a browser.

## A. Shipped since 2026-08-02 (mostly not in `.plan`)

- **1.3.0, the architecture modernization** ([engine-architecture-modernization.md](engine-architecture-modernization.md)):
  registry gone, `Host` split into client and server runtimes, the server in a Web Worker by default
  in the browser, typed engine events, `Scope` lifetimes. Track plans: [track-c-lifetimes-and-events.md](track-c-lifetimes-and-events.md),
  [track-e-collision-and-movement.md](track-e-collision-and-movement.md), [r-split.md](r-split.md),
  [scr-v-split.md](scr-v-split.md), [frame-graph.md](frame-graph.md).
- **Engine and game contracts:** [client-entity-architecture.md](client-entity-architecture.md),
  [game-module-contract.md](game-module-contract.md), all tests in TypeScript
  ([tests-to-typescript.md](tests-to-typescript.md), [game-tests-to-typescript.md](game-tests-to-typescript.md)).
- **Renderer:** shader chunks ([shader-chunks.md](shader-chunks.md)), `r_speeds` frame sections and
  shadow performance fixes, refraction of liquids and glass ([refraction.md](refraction.md)).
- **Sprites:** GIF, APNG, WebP, Aseprite and Half-Life sprites, lit sprites, sprites on the screen
  ([animated-image-sprites.md](animated-image-sprites.md)), sprites casting shadows
  ([sprite-shadows.md](sprite-shadows.md) Phase 1), Doom-style rotations
  ([doom-style-sprite-rotations.md](doom-style-sprite-rotations.md) Phases 1 and 2).
- **IQM skeletal models** with tags, attachments and skeletal `SOLID_MESH` ([skeletal-models.md](skeletal-models.md)).
  All Hellwave view models and eleven of its monsters are IQM.
- **Navigation:** links per monster size (`.nav` v4), doors cut links while they block (`.nav` v5)
  ([monster-chase-navigation.md](monster-chase-navigation.md) Phases 1, 2, 4, 5).
- **Generated files in IndexedDB** ([indexeddb-generated-files.md](indexeddb-generated-files.md)).
- **1.4.0, reflections** ([reflections.md](reflections.md) Phases 0 to 14b, then
  [reflections-rework.md](reflections-rework.md) and [reflections-polish.md](reflections-polish.md)):
  environment probes, planar reflections and screen-space reflections, on brushes and liquids.

## B. Open `.plan` items that are done now

| `.plan` item | What there is now |
| :-- | :-- |
| Shader preprocessor (`#include`), clean up duplicate functions | [ShaderPreprocessor.ts](../source/engine/client/renderer/programs/ShaderPreprocessor.ts), 25 chunks in `shaders/include/`, no function defined twice |
| Smooth transitions between post-processing stacks | `setStack(stack, { fade })` and `fadeIn`/`hold`/`fadeOut` pulses (`GameInterfaces.ts:238-298`); linear only, the exp/log curves from the 2026-04-14 note were not built |
| M: rewrite the code using the new framework | `MenuStack`, `MenuPage`, `MenuItem` in `source/engine/client/menu/`, pages in each game ([menu-rework.md](menu-rework.md)) |
| M: expose the GUI toolkit to the client game code | Through `ClientEngineAPI.Menu` and the `Draw*` calls, types re-exported from `GameInterfaces.ts`; only `LineEditor` moved to `shared/` |
| Textboxes: cursor navigation and editing | [LineEditor.ts:117](../source/shared/LineEditor.ts#L117), shared by the menu textbox, the console prompt and chat |
| CL: finished demos trigger a `Host.Error` | No path from a finished demo reaches `HostError` any more; loose ends in section F |
| `getFaces()` → `facesIter()` | `*facesIter()` and `*sidesIter()` in `BSP.ts` |
| Split the server into its own worker | `ServerWorker.ts`, the browser default; `?serverthread` opts out. A dedicated Node server stays on the main thread by design |
| Idea: IQM support | Shipped, see section A |
| Idea: `sv_timelimit`, `sv_maplist` | Engine `sv_maplist`/`sv_nextmap` ([Server.ts:335](../source/engine/server/Server.ts#L335)); id1 `timelimit`/`fraglimit` ([GameAPI.ts:698](../source/game/id1/GameAPI.ts#L698)); Hellwave `hw_rounds` |
| Idea: increase the limit to 32 players | Already 32 before the TypeScript port ([Def.ts:26](../source/engine/common/Def.ts#L26)) |
| Log: A* lookups in workers | One `NavigationWorker` answers `nav.path.request`; paths are not computed in parallel with each other |

## C. Partly done

### Engine structure

- **Pending loads** ("since IO is no longer blocking..."): handled case by case on the server
  (`Edict.setModel` defers sizing, `ServerEngineAPI.#storeLoadingModel`, `Mod.pendingLoads`). Gap:
  see section F, model precache during play.
- **Exceptions:** the hierarchy in [Errors.ts](../source/engine/common/Errors.ts) (`SysError`,
  `HostError`, `ResourceError`, `MissingResourceError`, `CorruptedResourceError`,
  `NotImplementedError`) is used more than in August; 38 bare `throw new Error` remain.
- **Generators:** about 30 generators with no naming rule (`*GetEntities`,
  `*FindAllByFieldAndValue`, `*traversePVS`, `*queryAABB`, `*facesIter`). A rule could go into the
  code style instructions.
- **Client API lingo:** the entity vocabulary was cleaned up. `ClientEngineAPI` still has the Quake
  namespaces `CL`, `SV`, `VID`, `SCR`, names like `ModForName` and `AllocDlight`, the FIXME on
  `CL.time` ([ClientEngineAPI.ts:679](../source/engine/client/ClientEngineAPI.ts#L679)), and
  `CL.intermission` next to `CL.intermissionState`. [game-entity-contract.md](game-entity-contract.md) is still a stub.
- **`SV.WriteEntitiesToClient`:** now [ServerMessages.writeEntitiesToClient](../source/engine/server/ServerMessages.ts#L715),
  split into `writePlayersToClient`, `traversePVS`, `writeDeltaEntity`; games add fields through
  `clientEntityFields`. Still one fixed pass, the free pass uses `visedicts.includes` (quadratic),
  and on overflow it stops writing with no priority ([:730](../source/engine/server/ServerMessages.ts#L730)).
- **C-style code:** no `var`, no `.js` left, the server realm is instances. The client's static
  classes (`CL`, `M`, `R`, `GL`, `S`, `IN`, `Key`, `Draw`) are not a leftover: keeping them static
  was decided in Phase 4 of [engine-architecture-modernization.md](engine-architecture-modernization.md)
  ("Phase 4: forks settled before starting"). What is left of the verbatim port: 46 module-level
  `let`, 29 `// CR:` port comments, Quake names (`ModForName`, `ParseServerMessage`, `SzBuffer`).
- **Physics on both sides:** `Pmove` is in `source/engine/common/` and
  `test/physics/pmove-determinism.test.ts` checks client and server agree. Client collision still
  imports from `server/physics/` ([ClientCollision.ts:9-13](../source/engine/client/ClientCollision.ts#L9-L13)),
  and entity physics (toss, push, step) is server-only.
- **Timers scoped to a game** (log 2025-11-08): id1's `_scheduleThink` covers game code and survives
  savegames ([BaseEntity.ts:163](../source/game/id1/entity/BaseEntity.ts#L163)). The engine's
  `Scope.onDispose` ([Scope.ts:121](../source/engine/common/Scope.ts#L121)) is not given to games;
  the engine still uses raw `setTimeout` in about 15 places.
- **Dangling entity references** (log 2025-08-29): `isValid()` ([BaseEntity.ts:896](../source/game/id1/entity/BaseEntity.ts#L896)),
  the edict held through a `WeakRef`, `free()` nulls every property, freed edicts reused after 0.5 s.
  Links such as `owner`, `enemy`, `goalentity` are strong references, with no handle or generation counter.
- **`null` vs `undefined`** (log 2026-06-28): `null` won in `typescript-port.instructions.md`; the
  code is about 9:1 in its favor. No lint rule enforces it.

### Loading, network, input

- **Asset caching** (log 2026-02): files persist in Cache Storage (`AssetSource.ts`) and IndexedDB
  (`GeneratedFileStore.ts`). The in-memory model cache is still cleared per map
  ([ClientConnection.ts:164](../source/engine/client/ClientConnection.ts#L164), `Server.SpawnServer`),
  with no size-based or least-recently-used eviction.
- **Save and load** (log 2026-04-13): real tests now (`test/common/savegame.test.ts` with an E1M1
  round trip, `test/server/server-savegame.test.ts` and others). The round trip covers worldspawn
  and the player on one map; in-flight path requests are lost ([Navigation.ts:2115](../source/engine/server/Navigation.ts#L2115)).
- **Textbox clipboard:** paste works ([Sys.ts:152](../source/engine/client/Sys.ts#L152)); no
  selection, select-all or copy.
- **New-player profile** (also the idea "ask player to set a username"): Hellwave replaces the
  default name with a random one and shows its profile page before the first game. id1 has no
  such gate. A lasting identity is missing: `uniqueId` returns `'N/A'` ([Client.ts:200](../source/engine/server/Client.ts#L200)).
- **Pause:** still vanilla. Any client toggles it while `pausable` is on; no admin-only pause,
  limits or timeout.
- **Skins and avatars:** shirt and pants colors only, on alias and skeletal player models.

### Rendering

- **More interesting warp:** the classic texture warp, the underwater screen warp and refraction
  exist; liquid surfaces are still not displaced ([turbulent.vert:30](../source/engine/client/shaders/turbulent.vert#L30)).
  Liquids reflect since 1.4.0. Not displacing them is a decision by now: vanilla maps do not have the
  PVS for it (the comment above `main` in that shader).
- **Streamlining sprites and particles** (log 2026-06-21): sprites were reworked; particles are
  still Quake's hard-coded effects in `renderer/effects/Particles.ts`, separate from sprites.
- **Shadows:** cube shadows for the three most important dlights only ([dlight-shadows.md](dlight-shadows.md),
  parked); sprites cast but do not receive shadows ([sprite-shadows.md](sprite-shadows.md) Phase 2, parked).
- **Materials and shader scripting** (log 2026-01-28): `.qsmat.json` through `_qs_mat` gives
  per-texture maps, flags, alpha and refraction. No shader scripting;
  [animated-brush-materials.md](animated-brush-materials.md) is parked with nothing built.
- **Decals:** the fixed 4-unit quads from 2025-12 (`renderer/effects/Decals.ts`), no clipping to
  the surface and no brush-entity attachment.
- **`SOLID_MESH` on alias models** (log 2026-04-13): still traces the current frame only, no
  interpolation. Opt-in `meshCollision`, client traces without crashing, and skeletal `SOLID_MESH`
  with the hit joint are new.

### World and navigation

- **Navigation** (log 2026-05-16): links per monster size and doors are done. Open: choosing start
  and goal nodes the monster can reach ([monster-chase-navigation.md](monster-chase-navigation.md)
  Phase 3), and plats and trains, which no game reports (`Doors.ts` is the only caller of
  `SetNavigationBlocked`).
- **PVS and PHS areas** (log 2026-05-16): BSP38 loads its native areas, BSP29 builds them by a
  heuristic from door bounds and the PVS, `func_areaportal` and doors toggle portals. Only the
  client uses areas, behind `cl_areaportals`, which defaults to `0` (on purpose for now: the feature
  is an unfinished prototype that has to be redone first, decision 12)
  ([ClientCvars.ts:59](../source/engine/client/ClientCvars.ts#L59)). The server sends entities by
  the plain fat PVS ([ServerMessages.ts:718](../source/engine/server/ServerMessages.ts#L718)) and
  leaves sound occlusion to the client ([:217](../source/engine/server/ServerMessages.ts#L217)).
- **More than 1k NPCs** (still a target, decision 13): nothing targets it yet. Commit `c63619ae`'s "stable sharding" is about CDN
  hosts. `Edict.Alloc` scans every slot for a free one ([Edict.ts:217](../source/engine/server/Edict.ts#L217)),
  and `Def.limits.entities` is defined but unused.

## D. Not done

| `.plan` item | Notes |
| :-- | :-- |
| Replace `Sys.Print`/`Con.Print` with `console.*` | 182 `Con.Print*` call sites. Warnings and errors still go out as `console.info`; TODOs at [Console.ts:167](../source/engine/common/Console.ts#L167) and [:177](../source/engine/common/Console.ts#L177), `deprecated-todo-triage.md` Tier 5e |
| Clean up `charCodeAt` | 37 in engine and shared, the same as on 2026-08-01; some compare to bare numbers (`=== 125`, `!== 32`, `=== 10`), some are legitimate byte encoding |
| Password-required dialog | No join password at all, only rcon; `sv_public` gives unlisted sessions |
| Touch-first menu navigation and escape | No touch handlers anywhere; only the mobile detection and the external-input warning |
| Gameplay touch controls, virtual joystick and keyboard | Nothing, and no plan |
| Runtime fog changes from game code | [id1 Misc.ts:22](../source/game/id1/entity/props/Misc.ts#L22) still has the TODO; `func_fog` volumes are read once at map load, global fog once from worldspawn. Client game code can only set `r_fog_*` cvars |
| LOD considering fog | No LOD or culling by fog distance |
| Entity cache for `target`/`targetname`/`classname` | [EntityIndex.ts](../source/game/id1/helper/EntityIndex.ts) is an empty stub with an unused `EntityIndexWIP` next to it; lookups scan every edict ([ServerEngineAPI.ts:407](../source/engine/server/ServerEngineAPI.ts#L407)). `deprecated-todo-triage.md` Tier 2a. *The stub was deleted 2026-12-21 (G1 design item 7); an index waits for a measurement (G2).* |
| LibreQuake: missing or broken brush models | No trace of an investigation |
| Quake 2: PCX, `colormap.pcx`, MD2, game port | None. `.wal` uses Quake's palette; `README.md` Roadmap lists MD2 and `baseq2` |
| VitePress docs site | `docs/` is plain markdown with `docs/README.md` as the index |
| Share resources across workers, `SharedArrayBuffer` | Parked ([engine-architecture-modernization.md:1517](engine-architecture-modernization.md)); isolation headers are already sent |
| Ideas: registration, K/D and accuracy, avatars, idle kick, voice chat | None; stats are per level only |
| Ideas: Doom asset loading, cannon.js/ammo.js | None; reading Doom WADs in the engine is a non-goal of [doom-style-sprite-rotations.md](doom-style-sprite-rotations.md), its converter (Phase 3) not started |
| Reliable vs unreliable messages over WebSocket | Both still exist. Over WebSocket they differ only in a type byte on one TCP stream ([NetworkDrivers.ts:789-807](../source/engine/network/NetworkDrivers.ts#L789-L807)); WebRTC does use separate reliable and unreliable channels |

## E. No longer relevant

- **QuakeC VM and `progs.dat`:** removed on purpose in 2026-04; only model `.qc` animation info is
  still parsed.
- **`CL.state.intermission`/`ExitIntermission` on a dedicated server:** the game owns intermission
  (id1 `_intermissionThink` → `loadNextMap`), and the client game API and HUD are rebuilt at every
  `svc.serverdata`. Not checked live against a remote server
  ([track-c-lifetimes-and-events.md](track-c-lifetimes-and-events.md) Open questions).
- **A key destination for the client game** (log 2026-07-06): game screens go through
  `KeyDestination.menu` and the `MenuStack`; [hellwave-buy-menu-mouse.md](hellwave-buy-menu-mouse.md)
  turned down a raw-input path.
- **GitHub Projects for the roadmap** (log 2026-07-06): `plans/` and the plan-first workflow took
  that role.
- **Communicate between components purely through messages:** true between realms (one
  `MessagePort` between page and server worker, bus events to the navigation worker). Inside a realm,
  direct calls replace events where a return value or hot path is involved, by design (Track C).

## F. Found on the way

1. **Demo end does not clean up.** At the end of the file `ClientDemos.getMessage` calls
   `CL.StopPlayback` and returns 0 ([ClientDemos.ts:98-100](../source/engine/client/ClientDemos.ts#L98-L100), [:119-121](../source/engine/client/ClientDemos.ts#L119-L121)).
   `stopPlayback` only sets the state to disconnected, so `CL.Disconnect` never runs and the client
   game API and client state are not torn down. `stopdemo` ([CL.ts:223](../source/engine/client/CL.ts#L223)) does the same.
   When a demo ends with `svc_disconnect` and `demonum` is -1, `ClientHost.EndGame` publishes an
   `info` `host.alert` ([ClientHost.ts:323-333](../source/engine/client/ClientHost.ts#L323-L333)),
   and id1 opens its alert page for every `host.alert` regardless of severity
   ([id1 Menu.ts:177](../source/game/id1/client/Menu.ts#L177)), titled "Host.EndGame".
   *Fixed 2026-12-19 (`39dcb34c`): the end of the file and `stopdemo` disconnect (a demo loop goes
   on with the next demo), and `EndGame` publishes no alert at the end of a demo; id1 unchanged
   (decided with the developer). One more path the audit missed: `demonum` is 0 at boot, so a
   `playdemo` with the menu closed ended in `NextDemo`, which printed "No demos listed with
   startdemos" and left the stale client until the end of the file, where it now disconnects
   (from reading: no unit test takes this path, and the browser run had connected once, which sets
   -1, so it did not either).*
2. **A model precached during play never reaches connected clients.** Only sounds have a message
   for that (`svc.loadsound`, [ServerMessages.ts:197](../source/engine/server/ServerMessages.ts#L197));
   the client quietly falls back to no model (`model_precache[modelindex] || null`,
   [ClientServerCommandHandlers.ts:310](../source/engine/client/ClientServerCommandHandlers.ts#L310), [:550](../source/engine/client/ClientServerCommandHandlers.ts#L550)).
3. **The `EntityIndex` stub costs without giving anything.** id1 still calls `reindexEntity` and
   `freeEntity` on it (`MiscHelpers.ts`, `BaseEntity.ts`, `GameAPI.ts`) while it does nothing.
   *Deleted 2026-12-21 (G1 design item 7).*
4. **`writeEntitiesToClient`:** the overflow warning still says `SV.WriteEntitiesToClient`, and the
   quadratic `visedicts.includes` could be a `Set` (section C).
5. **`cl_areaportals` defaults to `0`**, so area portal culling is off for everyone unless they
   turn it on. *Answered 2026-12-19 (decision 12): area portals are an unfinished prototype, buggy as
   the developer remembers them; they are redone properly (a G2 plan) before the default changes.*
6. **Stale plan text:** [nav-dynamic-mover-awareness.md](nav-dynamic-mover-awareness.md) says
   "not started" though its door slice shipped as chase-navigation Phase 5;
   [client-entity-architecture.md](client-entity-architecture.md) names `source/shared/PhysicsMath.ts`
   and `source/shared/ClientEntityPhysics.ts`, which are at `source/engine/common/PhysicsMath.ts`
   and `source/engine/client/ClientEntityPhysics.ts`.
7. **Two bugs from `deprecated-todo-triage.md` Tier 5a are still open.**
   The dedicated server's `COM.WriteFile` ignores `len` ([server/Com.ts:153](../source/engine/server/Com.ts#L153)),
   so a demo recorded there carries up to 16 KiB of zeros at its end. `eb_topics` and `eb_publish`
   have no cheat gate ([Host.ts:319-345](../source/engine/common/Host.ts#L319-L345)).
   *Fixed 2026-12-19 (`d236b66c`, `7553df78`). No demo is recorded on a dedicated server (`record`
   is a client command), so nothing hit the `len` bug yet; the override broke the contract for any
   caller.*
8. **The engine imports a game type:** [Edict.ts:2](../source/engine/server/Edict.ts#L2) imports id1's
   `WorldspawnEntity`, next to the `BaseEntity` FIXME at line 22. The engine is meant to stay
   game-agnostic ([game-entity-contract.md](game-entity-contract.md), a stub).
   *Fixed 2026-12-19 by Phase 1 of game-entity-contract.md; `test/common/engine-boundaries.test.ts`
   now fails on any import of a game from engine or shared code.*
9. **A client connected to a remote server ignores that server's `sv_cheats`** (found 2026-12-19,
   from reading the code, not run against a remote server). The client tells the cheat rule
   `isServerActive: () => clientStaticState.serverController.state.active`
   ([ClientHost.ts:90](../source/engine/client/ClientHost.ts#L90)), and the server controller is the
   *local* server (`WorkerServerController` or `InThreadServerController`). During a game on a
   remote server no local server runs, so `Cvar.CheatsAllowed` answers true and every cheat
   variable (`r_fullbright`, `r_drawentities`, `fov`, ...) and `eb_publish` can be changed there.
   `reportedCheats` already carries the remote server's `sv_cheats` from its server info; the
   rule just never asks it. *G1 bug, decided 2026-12-19 (decision 7). Fixed 2026-12-19 (`4d3c7068`):
   being connected, not to a demo, counts as a running server. A client's own `sv_cheats` (the variable
   of its local server code) still reads `0` on a remote server with cheats on; the rule reads the
   remote value from `serverInfo` first, so that is only confusing to look at.* The reset of cheat variables when a server turns `sv_cheats` off
   ([ClientServerCommandHandlers.ts:362](../source/engine/client/ClientServerCommandHandlers.ts#L362))
   does not help, since they can be set again right after.
10. **The sell screen runs a console command that does not exist** (found 2026-12-19, from reading).
    `svc.sellscreen` runs `Cmd.ExecuteString('help')`
    ([ClientServerCommandHandlers.ts:1001-1003](../source/engine/client/ClientServerCommandHandlers.ts#L1001-L1003)),
    and nothing registers a command `help` (id1 has a menu *page* of that name). id1 sends it at the
    end of the shareware episode (`Player.ts:1711`), so the player gets `Unknown command "help"`.
    Tied to how the engine detects Quake's data editions (game-entity-contract.md, Q7).
    The engine used to register `help` itself (pushing the page); the menu rework (`d2a99ea2`)
    deleted it, and its plan parked the id1 replacement, so `bind F1 "help"` (Hellwave's
    `default.cfg`, Quake's) does nothing either. *G1 bug, decided 2026-12-19 (decision 8). Fixed
    2026-12-19: id1 `d583f12` registers `help` with its classic front end, pointer bump `73e73885`.
    Hellwave builds no help page, so its `bind F1 "help"` still gets `Unknown command "help"`: for
    Hellwave to decide (drop the bind, or a help page of its own).*
11. **No nail or gunshot impact sounds since the port** (found 2026-12-19). The client preloads
    `weapons/tink1.wav` and `ric1-3.wav` and plays none of them: `te.spike`, `te.superspike` and
    `te.gunshot` only spawn particles. Quake's client played `tink1` on four of five spike impacts
    and a ricochet on the fifth (FTEQW `cl_tent.c:1243-1254`). *They come back, played by id1's own
    code (decided 2026-12-19): game-entity-contract.md Phase 4 (temp entities as client events; id1's
    client handler plays them). Gunshots stay silent: Quake played nothing on `te.gunshot` (the title
    was wrong about that; decision Q10 there).*

12. **The dedicated server seems to drop `+sv_rcon_password` from its command line** (found
    2026-12-19 in the browser run, not investigated). `+sv_rcon_password testpw` had no effect: rcon
    was refused, and the server logged the line it prints only for an empty password
    ([Server.ts:701](../source/engine/server/Server.ts#L701)). `+sv_cheats 1` did work. A likely
    cause, from reading: the dedicated host runs `better-quake.rc`
    ([DedicatedHost.ts:107](../source/engine/bootstrap/DedicatedHost.ts#L107)), which execs
    `config.cfg` with `seta "sv_rcon_password" ""` (`data/id1/config.cfg:6`), after the `+` arguments.
    `sv_cheats` is not archived, so it survives. If that is it, every archived variable set on a
    dedicated server's command line is lost. *G1 bug 6 (decision 11). Cause confirmed and fixed 2026-12-20, see G1
    bug 6: the guess named the trigger, the cause was the order of the command buffer.*
13. **`test/physics/navigation.test.ts` fails now and then in a full `npm test`** (found 2026-12-19).
    The test "a monster gets no path through a teleporter that only works once it was fired" leaves
    async work running after it ends, which throws `TypeError: Cannot read properties of null
    (reading 'value')`. Node reports it as an uncaught exception of the whole file. Three of seven full
    runs on 2026-12-19 failed this way; the file alone passed all four times it ran. Cause not investigated. A deploy runs
    `npm test`, so it can fail a deploy. *G1 bug 7 (decision 11). Cause found and fixed 2026-12-20, see G1 bug 7.*
14. **Static entities and ambient sounds made during play reach only clients that connect later** (found
    2026-12-21, from reading, while planning G1 design item 6). `Edict.makeStatic`
    ([Edict.ts:804](../source/engine/server/Edict.ts#L804)) and `ServerEngineAPI.SpawnAmbientSound`
    ([ServerEngineAPI.ts:91](../source/engine/server/ServerEngineAPI.ts#L91)) write to `server.signon`, which a
    client reads once while connecting. Neither checks `IsLoading()`, so one made while the map runs is silently
    missing on every connected client. Not in model-precache-in-play.md (a non-goal there). Quake, DarkPlaces and FTE
    behave the same (FTE keeps a list it sends at prespawn); no game makes one during play today (every call is in a
    `spawn()`). *G1 bug 8, decided 2026-12-21 (decision 15): refused during play with `HostError`. Fixed 2026-12-21,
    see G1 bug 8; the from-reading claim missed one: Hellwave's debug markers of a spawn zone used during play.*

## G. Breaking it out

### G1. Engine structure first (agreed 2026-12-12)

Pulled together from sections C, D and F and the open items of
`deprecated-todo-triage.md`, re-checked 2026-12-12 (that plan's own line
references are stale since the 1.3.0 split: `SCR.ts` and `V.ts` are gone, `Host.ts` was split).
Three groups, smallest first, all on one branch of their own. Not in scope: the static client classes (a Phase 4 decision, see
section C) and `null` vs `undefined` (the rule exists; fix it where code is touched anyway).

**Bugs, one commit each, no plan:**

1. The dedicated server's `COM.WriteFile` and `len` (F7). *Done, `d236b66c`. Test:
   `test/server/node-com.test.ts` writes 3 of 6 bytes into a temporary game directory and expects
   a 3-byte file (6 without the fix).*
2. The cheat gate on `eb_topics` and `eb_publish` (F7). *Done, `7553df78`. The commands act on
   their own realm's bus and cannot forward to the server like the other cheat commands, so they
   ask the rule cheat variables follow, now `Cvar.CheatsAllowed()` (documented in
   `docs/console.md`). Test: `test/common/host-commands.test.ts`, refused with a message and no
   event while a server runs with `sv_cheats 0`, working with `1` and with no server (2 of 5 fail
   without the fix).*
3. Demo end cleanup and the id1 alert (F1). *Done, `39dcb34c`, engine only (`CL.StopPlayback` is
   gone). Tests: `test/client/client-demos.test.ts` (end of the file without a demo loop
   disconnects and shuts the client game down; with a loop the next demo plays without a
   disconnect; `stopdemo` disconnects) and `test/common/host-alert.test.ts` (no alert at the end
   of a demo); 4 fail without the fix. Browser check in Status. Not covered: the boot path in F1's
   note.*
4. The client's cheat rule on a remote server (F9). *Done, `4d3c7068`. Test:
   `test/client/client-host.test.ts`, "cheat rule" (a remote server's `sv_cheats 0` blocks cheats
   with no local server running; fails without the fix); browser check in Status.*
5. The sell screen runs a command that does not exist (F10). *Done: id1 `d583f12` registers `help`
   (decision 8), pointer bump and `docs/menu-system.md` in `73e73885`. Test: id1's
   `test/client/menu.test.ts` (the command opens the help page; fails without the fix; none without
   the classic front end); browser check in Status.*
6. The dedicated server and `+` arguments for archived variables (F12). *Done 2026-12-20, one commit, engine
   only. The guess was the trigger, not the cause: `Cmd.Execute` did not hold the buffer back at an `exec`, so the
   commands after it ran in the same frame, and the file, read asynchronously, was appended to the end of the
   buffer. `better-quake.rc`'s `stuffcmds` therefore ran before `config.cfg` (and before `default.cfg`, `client.cfg`,
   `autoexec.cfg`) had arrived, and `config.cfg`'s `seta` lines then undid every archived variable of the command
   line; `sv_cheats` is not archived, so it survived. Both hosts boot the same way, so the browser client lost them
   too. Now an `exec` stops the buffer until its file is read and the file's commands go in front of the rest, as in
   Quake (`docs/console.md`, "Command buffer and scripts"). Tests: `test/common/cmd.test.ts`, "exec" (nested `exec`
   runs in script order; `+sv_rcon_password` and `+hostname` win over the saved configuration of a boot script
   like `better-quake.rc`); both fail without the fix. Not checked on a real dedicated server: one was running,
   and a second would have rewritten `data/id1/config.cfg` on shutdown. Left as it was: an `exec` typed while
   another file is still being read can still run out of order.*
7. The navigation test that leaves async work behind (F13). *Done 2026-12-20, one commit, engine only. Every
   `Navigation.build()` and every `load()` on the server's thread scheduled a refresh of the debug dots, a real
   one-second `setTimeout` nobody held or cancelled, even with both debug variables off. The last test of the file
   ("Navigation.load on the worker thread") sets `nav_debug_*` to null for about 30 ms; a timer of a build or load less
   than a second earlier that fired in that window read `nav_debug_waypoints!.value` and threw, and Node blamed the
   test that had just ended (since Phase 5 the teleporter tests' box-world builds run right before it). Fix in
   `Navigation`: the refresh is scheduled only while `nav_debug_graph` or `nav_debug_waypoints` is on (turning one on
   schedules its own), one at a time, and `shutdown()` cancels it, so a map change no longer gets the old graph's dots
   a second later. Tests: `test/physics/navigation.test.ts`, "Navigation debug dots" (a build and a load with the dots
   off leave no timer, `shutdown` cancels a pending refresh: 3 of 4 fail without the fix; the fourth, the dots a second
   after a build with the graph shown, checks the refresh still works).*
8. Static entities and ambient sounds made during play (F14). *Decided 2026-12-21 (decision 15): `Edict.makeStatic`
   and `ServerEngineAPI.SpawnAmbientSound` throw `HostError` once the map runs ("make it a normal entity, or do it
   while loading"), as a brush model precached during play does. Done 2026-12-21, one commit with the id1 pointer:
   both check `server.loading` first and write nothing when they refuse. One game path hit it: Hellwave's
   `func_spawnzone_monsters` with `INACTIVE`, used during play with `hw_debug_spawnpoints 1`, spawns id1's
   `debug_marker` without an owner, which made itself static. id1's `debug_marker` now stays an entity when placed
   during play (asked, decided by the developer 2026-12-21: static only while loading). Tests:
   `test/physics/server-edict.test.ts` and `test/common/server-engine-api.test.ts` (refused while the map runs, with
   nothing written: both fail without the fix, run in a separate worktree; the ambient sound while loading still goes
   into the signon); id1's `test/entity/misc.test.ts` (`debug_marker` static while loading, an entity during play).
   Docs: `docs/game-module-contract.md`, `docs/client-entities.md`. Not checked in a browser.*

**Mechanical cleanup, one plan ([engine-structure-cleanup.md](engine-structure-cleanup.md), written 2026-12-19 with every place listed), a phase per item** (a seventh, the dead id1 leftovers, added 2026-12-19 from game-entity-contract.md decision 7):

1. `Con.PrintWarning` and `Con.PrintError` also go to `console.warn` and `console.error`
   ([Console.ts:167](../source/engine/common/Console.ts#L167), [:177](../source/engine/common/Console.ts#L177)).
2. Errors: the 38 bare `throw new Error` in engine and shared (`GL.ts` 8, `ShaderPreprocessor.ts` 4,
   `GameModule.ts` 3, `Tools.ts` 3, the rest one or two per file) get a class from `Errors.ts` or a
   new one where the class says something; the two legacy `Host.Error` calls
   ([Host.ts:273](../source/engine/common/Host.ts#L273), [createBrowserClient.ts:147](../source/engine/bootstrap/createBrowserClient.ts#L147)) go.
3. Magic numbers: `charCodeAt` compared to bare numbers (`=== 125`, `!== 32`, `=== 10`), a named
   `K.BACKQUOTE` for the `96` at [MenuItem.ts:889](../source/engine/client/menu/MenuItem.ts#L889),
   the placeholder keycode comments in `Keys.ts`.
4. `writeEntitiesToClient`: a `Set` for `visedicts`, the warning text (F4).
5. A sweep of the 53 TODO/FIXME (50 after the bug fixes) left in engine and shared: delete the stale ones (for example
   `FIXME: turn it into yield`, [ServerEngineAPI.ts:400](../source/engine/server/ServerEngineAPI.ts#L400)),
   move the rest into a plan.
6. The 29 `// CR:` port comments: keep what still explains a deviation from Quake, drop the rest.

**Design and boundaries, a plan each (every one has decisions to make).** The game entity contract
comes first; the order of the rest is open.

1. **Game entity contract** ([game-entity-contract.md](game-entity-contract.md)): the id1 type the
   engine imports (F8), the `FL_ITEM` nudge in [ServerArea.ts:234](../source/engine/server/physics/ServerArea.ts#L234),
   the ricochet sounds the engine plays but id1 precaches (`Weapons.ts:93`). *Plan written
   2026-12-19; Q1 to Q5 and Q7 answered the same day, Q6 open. The ricochet item was described
   wrong: the client preloads the sounds and plays none of them; the plan has the details and the
   other game knowledge its search found in the engine.*
2. **Client API names:** the `CL`, `SV`, `VID`, `SCR` namespaces in `ClientEngineAPI`, `ModForName`,
   `ModById`, `AllocDlight`, `CL.time` to `localtime`, `CL.intermission` next to
   `CL.intermissionState`, and a naming rule for generators (`*GetEntities`,
   `*FindAllByFieldAndValue`). This changes the game contract, so both games move with it.
   *Plan written 2026-12-20, [engine-api-names.md](engine-api-names.md): one naming rule for both engine APIs
   (PascalCase methods, camelCase properties, `Iterate` for generators), `CL`/`SV`/`VID`/`SCR` replaced by `View`,
   `Screen`, `Time` and `Session`, `ServerEngineAPI extends CommonEngineAPI`, the engine's own generators renamed too;
   three phases, Q1 to Q4 decided. Done 2026-12-20.*
3. **Collision out of `server/physics/`:** `ServerCollision`, `ServerCollisionSupport` and the
   legacy hull code are used by the client as well ([ClientCollision.ts:9-13](../source/engine/client/ClientCollision.ts#L9-L13));
   they belong in `common/collision/`. *Plan written 2026-12-20, [collision-to-common.md](collision-to-common.md):
   the shared files move, `ServerCollision` splits into a shared `EntityCollision` (narrow phase and static world,
   which also replaces the client's duplicate of it) and a server broad phase, and a `CollisionEdict` contract
   removes the client's cast to `ServerEdict`. Three phases, Q1 and Q2 decided.* *Done 2026-12-20, all four phases
   (Phase 4 was decision 6 of that plan: tests no longer reach into `_` members of the collision classes).*
4. **Cvar system:** change hooks, `DEFERRED` (prints "applied on the next map" but applies at
   once), min/max clamping ([Cvar.ts:32](../source/engine/common/Cvar.ts#L32), [:121](../source/engine/common/Cvar.ts#L121), [:220](../source/engine/common/Cvar.ts#L220); triage Tier 4).
   *Plan written 2026-12-20, [cvar-system.md](cvar-system.md): ranges declared on the variable and clamped by every
   `set()`, `DEFERRED` renamed `LATCH` and kept as a latch for the next map, an `onChange` callback for the owner;
   four phases, the last moves both games.* *Done 2026-12-20, all four phases.*
5. **Timers bound to scopes:** 16 raw `setTimeout`/`setInterval` in the engine (7 in
   `NetworkDrivers.ts`); find which must die with a connection or map and give them a `Scope`.
   *Plan written 2026-12-20, [timer-owners.md](timer-owners.md): no timer needs a `Scope` (the two bound to a map or
   a connection already end with it); the leaks (the WebRTC signaling reconnect after a joined client leaves, the
   `net_delay_*` timers, which also reorder messages under jitter, `PeerRelay` after `quit`, GL's profiling interval)
   are fixed by their owners. Two phases, Q1 decided.* *Done 2026-12-20, both phases: no `Scope` was needed, since
   the leaks belonged to a socket, the WebRTC driver and the page; the rule (a raw timer needs an owner that clears
   it) is in the code style guide.*
6. **Model precache during play** (F2): a protocol message like `svc.loadsound`, client loading,
   what an entity shows until the model arrives. *Plan written 2026-12-21, [model-precache-in-play.md](model-precache-in-play.md):
   one `svc.precache` (FTE/DarkPlaces shape) for models and sounds, sent reliably when a precache happens while the
   map runs; the client loads the model without blocking and fills it in on the entities that already have its
   index; sounds precached during play, broken today, are fixed in its Phase 1. Three phases, Q1 to Q7 decided.*
   *Done 2026-12-21, all three phases.*
7. **Entity index** (triage Tier 2a): finish `EntityIndexWIP` and back the server lookups with it,
   or remove the stub. *Checked 2026-12-21: the stub and `EntityIndexWIP` are id1's own now
   (id1 `helper/EntityIndex.ts`, moved by game-entity-contract.md), so this is mostly a game-side cleanup;
   whether an index pays is a measurement for the "More than 1k NPCs" target (G2).*
   *Done 2026-12-21, one commit in id1, no plan (decision 19): deleted. Gone: `helper/EntityIndex.ts` (`EntityIndex`
   and `EntityIndexWIP`), the `@indexed` decorator (it replaced `target` and `targetname` with a getter and setter on
   every entity, each write calling the no-op), `ServerGameAPI.entityIndex` and its calls in `spawnPreparedEntity`,
   `shutdown` and `BaseEntity.free`, and the line in id1's `README.md`. `free()` no longer spares `game` and `engine`
   in its loop (only the decorator's setter needed them) and nulls every field in one pass. The engine's TODO on
   indexing the lookups (`ServerEngineAPI.IterateByFieldAndValue`) stays. Test: id1 `test/entity/base-entity.test.ts`,
   "BaseEntity.free" (no field left set, the game and the engine included). Not checked in a browser.*
8. **`writeEntitiesToClient` on overflow:** what is written first when the packet is full. *Plan written and done
   2026-12-21, [entity-update-overflow.md](entity-update-overflow.md), two phases: an update that does not fit waits
   (the entity stays on the client as it was) instead of being freed, nothing throws on a full datagram, the frame's
   sounds and events keep their room, the datagram fits the 16-bit framing; then DarkPlaces-style priority buckets.*
9. **Dead ends, implement or delete:** the `#emitProjectiles` stub and the unused `svc.nails`
   ([ClientEntities.ts:1611](../source/engine/client/ClientEntities.ts#L1611)); the empty
   `WorkerCOM` ([WorkerFramework.ts:69](../source/engine/common/WorkerFramework.ts#L69)).
   *Done 2026-12-21, one commit, engine only, no plan (decision 16): all deleted. `svc.nails` was one of 23 names in
   `Protocol.svc` nothing sent or read (QuakeWorld's `spawnbinary`, `smallkick`, `bigkick`, `chokecount`, `modellist`,
   `packetentities`, `maxspeed`, `setinfo`, `serverinfo` and the rest, the engine's own `null`, `obituary`,
   `pmovevars`, `gamestateupdate`, `clientstateupdate`); four of them shared their number with a message in use
   (`updateentertime` 7 with `time`, `updatestatlong` 8 with `print`, `updateuserinfo` 0 with `null`, `smallkick` 34
   with `cutscene`). `clc.delta` and `clc.qwmove` went too. Nothing on the wire changed, so protocol 47 stays. The
   client names a message from a table indexed by number (`serverMessageNames` in `ClientServerCommandHandlers.ts`)
   instead of a `find` over `CL.svc_strings` for every message it reads; `CL.svc_strings` is gone. The browser worker
   builds a plain `COM`. Test: `test/common/protocol.test.ts`, every `svc` and `clc` has a number of its own (fails on
   the old table). Also fixed in passing: an enum comparison ESLint refused in `CL.PredictMove`. Not checked in a
   browser.*
10. **Quake's data editions** (added 2026-12-19, game-entity-contract.md decision 7):
    `COM.CheckRegistered` and its `pop.lmp` checksum, `-rogue`/`-hipnotic`, `registered` and
    `gameFlavors` for games, `ShowSellScreen` and the `help` the sell screen runs. Details in
    game-entity-contract.md, "Bigger than this plan". *Plan written 2026-12-21, [quake-data-editions.md](quake-data-editions.md):
    `registered` when `gfx/pop.lmp` exists (FTE's way, no checksum, no boot error), the mission packs and
    `gameFlavors` deleted, the sell screen an id1 client event; two phases, Q1 to Q3 decided.* *Done 2026-12-21, both
    phases.*
11. **`teamplay`** (added 2026-12-19, same source): a game cvar the engine registers for `aim` and
    `say_team` ([Server.ts:298](../source/engine/server/Server.ts#L298)). *Plan written and done 2026-12-21,
    [teamplay-to-game.md](teamplay-to-game.md), one phase: `aim` and `say_team` ask the game's optional
    `areTeammates`, id1 registers `teamplay`, `team` stays in the contract written by `color` (decision 17).*
12. **Temp entities as client events** (added 2026-12-19, same source): the direction after
    game-entity-contract.md Phase 3 (Q5 (c)); `DispatchBeamEvent` is already deprecated for it.
    *Moved into game-entity-contract.md as its Phase 4 (decided 2026-12-19 during Phase 3, Q12 there).*

### G2. The other areas

A proposal to discuss, not decisions.

**Small fixes, no plan needed:**

- Selection, select-all and copy in `LineEditor`.
- The stale plan text (F6).

**New plans:**

- **Runtime fog API:** game code changes global fog and `func_fog` volumes, with transitions.
- **Join passwords:** server cvar, check at connect, a dialog in both games, session list flag.
- **Touch input:** menu navigation and escape, gameplay controls, look input, a virtual keyboard.
- **Area portals, redone** (decision 12): the client's areas are an unfinished prototype (BSP29 areas
  built by a heuristic, `cl_areaportals` off because it is buggy). Redo them properly first, then areas
  on the server (entity sends and sound filtering), then the `cl_areaportals` default.
- **More than 1k NPCs** (a target, decision 13; plan [many-npcs.md](many-npcs.md), decision 20): measure first (CLAUDE.md), starting with what section C
  lists (`Edict.Alloc` scanning every slot, the unused `Def.limits.entities`, the per-entity
  allocations of `writeEntitiesToClient`), and the lookups by field (`FindByFieldAndValue` and
  `IterateByFieldAndValue` scan every edict; an index for `classname`/`target`/`targetname` belongs in the engine if it
  pays, decision 19).
  *Done 2026-12-22 in eight phases on the branch `many-npcs`; an index for the lookups by field was not among what the
  measurements named, so none was built.*
- **Acknowledged entity deltas** (found 2026-12-21 by entity-update-overflow.md): the server takes an entity delta as
  held by the client once written, not once it arrived, so a datagram lost on the WebRTC `unreliable` channel leaves
  that client behind until the field changes again. Needs sequence numbers and acks (FTE's resend bits, Quake 3's
  snapshots), a protocol change. Fits with "More than 1k NPCs" (the overflow order is done).
  *Planned 2026-12-23: [entity-delta-acks.md](entity-delta-acks.md). A late datagram does the same damage as a lost one, and takes only one lost packet.*
  *Done 2026-12-23 in six phases on the branch `entity-delta-acks` (protocol 49), merged as engine#24: sequences and
  acknowledgements, FTE's resend bits, client events with a delivery, redundant moves, `net_fakeloss`. The data channel
  repeats nothing any more, and the driver drops what the browser cannot send in time.*
- **Every client is sent every player** (found 2026-12-23 by entity-delta-acks.md, from reading):
  `ServerMessages.writePlayersToClient` tests whether the receiver's own edict is in its view (`clientEdict.isInPXS(pvs)`) where
  it means the other player's. Before fixing it, look at what the client does with a player state that stops coming.
- **Particles on the sprite path.**
- **Quake 2 assets:** PCX, `colormap.pcx`, MD2 (the `README.md` Roadmap already lists them).

**Features named by TODOs in the code** (collected 2026-12-20 by [engine-structure-cleanup.md](engine-structure-cleanup.md)
Phase 5; the TODO stays in the code where its place matters). Small, a commit or a short plan each:

- **`reconnect`**: the command prints "NOT IMPLEMENTED" ([ClientHost.ts:893](../source/engine/client/ClientHost.ts#L893)).
- **The loading graphic while a level changes**: `CL.Draw` writes "Loading" as text
  ([CL.ts:290](../source/engine/client/CL.ts#L290)); `Draw` already loads `gfx/loading.lmp` for the HTML disc.
- **Printing without a notify line**: the legacy color code `\x03` in the text is the only way, in the engine's center
  print ([ClientServerCommandHandlers.ts:611](../source/engine/client/ClientServerCommandHandlers.ts#L611)) and id1's
  `HUD.ts`. A print option instead changes the console API both games print through.
- **Fog cvars as cheats** ([RendererCvars.ts:181](../source/engine/client/renderer/resources/RendererCvars.ts#L181)):
  blocked by the order of the cvar reset and `Fog.NewMap`; belongs with the runtime fog API above.
- **WAD2 lump types** ([W.ts:256](../source/engine/common/W.ts#L256)): every lump is decoded as a picture, so a miptex or
  palette lump (the `wad` dump tools in `Tools.ts` reach them) decodes to garbage or throws.
- **Boot errors and `Host.HandleCrash`** ([Host.ts:279](../source/engine/common/Host.ts#L279)): only the frame loops
  call it; an error while booting is shown by `index.html`'s launcher instead.
- **Ladders** ([Pmove.ts:991](../source/engine/common/Pmove.ts#L991)): Quake's BSP has no ladder contents; needs a
  `trigger_ladder` or a texture flag.
- **Packet loss in `status`**: done 2026-12-23 on the branch `entity-delta-acks`
  ([entity-delta-acks.md](entity-delta-acks.md), Phase 1).
- **Allocation per entity update with game fields**
  ([ClientServerCommandHandlers.ts:499](../source/engine/client/ClientServerCommandHandlers.ts#L499)): measure first;
  belongs with "More than 1k NPCs" above.
- **A switch for the beam's look** (no TODO left): the engine lights a lightning beam blue and draws it fullbright, not as
  in Quake ([ClientEntities.ts](../source/engine/client/ClientEntities.ts), `#emitBeams`); the old TODO asked for a feature flag.
- **Doors as automatic area portals** (no code left): the BSP29 loader was to give every door a portal, touching halves
  one together, but the line that found the doors was commented out from the start ("funny bugs", 2026-02) and its
  classname list was game knowledge. Deleted 2026-12-20 by [engine-structure-cleanup.md](engine-structure-cleanup.md)
  Phase 6; only a `portal` key makes a portal in a BSP29 or BSP2 map now. A return needs the doors named by the game and
  a test through the BSP tree instead of the old bounding-box touch.
- **Navigation for flying and swimming monsters** (no TODO left): a non-goal of
  [monster-chase-navigation.md](monster-chase-navigation.md); links per hull size have shipped.

**Existing plans to resume:** [monster-chase-navigation.md](monster-chase-navigation.md) Phase 3,
[nav-dynamic-mover-awareness.md](nav-dynamic-mover-awareness.md) (plats and trains),
[profile-and-gamification.md](profile-and-gamification.md) (identity, K/D, accuracy),
[footstep-sounds.md](footstep-sounds.md), [teleport-destination-selection.md](teleport-destination-selection.md),
[bspx-lightmap-lumps.md](bspx-lightmap-lumps.md), [game-entity-contract.md](game-entity-contract.md),
[server-model-memory.md](server-model-memory.md) Phases 0 and 1, [bsp-flat-layout.md](bsp-flat-layout.md)
Phases 3 and 4, [skeletal-models.md](skeletal-models.md) Phases 9 and 10c,
[dlight-shadows.md](dlight-shadows.md), [sprite-shadows.md](sprite-shadows.md) Phase 2,
[animated-brush-materials.md](animated-brush-materials.md),
[reflections-structure.md](reflections-structure.md) (not started).

**Candidates to drop or keep parked:** VitePress, voice chat, physics libraries, Doom WAD loading
(already a non-goal), QuakeC VM, `SharedArrayBuffer`, the reliable/unreliable split (WebRTC uses
it), idle kick, avatars.

## H. Retiring `.plan`

What each part of `.plan` becomes before the file is deleted:

| Part of `.plan` | Its home |
| :-- | :-- |
| Todos | Sections B to E of this file; the open ones move into plans as section G is broken out |
| Ideas | The same, sections D, E and G2 |
| Resources (links to specs, tools, references) | Dropped (decided 2026-12-12) |
| Log (2024-12-23 to 2026-08-02) | Stays in git history (`git show b2a29fb4:.plan`); commits and the phase logs in `plans/` took over |

`deprecated-todo-triage.md`, a second backlog of the same kind, is retired with it (in git history:
`git show 1f5e778a:plans/deprecated-todo-triage.md`):

- Its open items (Tier 2a, the Tier 4 Cvar and keycode items, Tier 5a, 5b, 5c and 5e) are in G1.
- Tier 5d is covered by [client-entity-architecture.md](client-entity-architecture.md) and
  [nav-dynamic-mover-awareness.md](nav-dynamic-mover-awareness.md).
- Tier 5f (low-value notes) stays as the TODO comments in the code, which G1's sweep goes through.
- [gl-bind-render-texture-refactor.md](gl-bind-render-texture-refactor.md) names it as history;
  git keeps the file for that.

Both files are deleted in one commit on the G1 branch. This file stays until G1 is broken out: the
sessions after that commit work from it, and the last of them deletes it.

## Open questions

None. The cleanup's Q1 to Q3 were answered in its Phases 1 to 3 (the character code names live in
`source/shared/CharacterCodes.ts`).

Answered 2026-12-21: F14 (decision 15). Answered 2026-12-19: `cl_areaportals` (decision 12), more than 1k NPCs (13), the contract's Q6 (10),
F12 and F13 (11).

# Parallel sessions: several agent sessions working at the same time

## Status

Written 2026-12-25 from a look at the repository that day. The developer answered the open questions the same day
(see [Decisions](#decisions)), and the worktree setup of section A was tried once
([results](#trial-of-the-worktree-setup-2026-12-25)). Nothing is built yet.

- **Branch:** none yet. This file is on `dev/2.0`. Phase 1 changes only docs, a skill and a script, so it can go on a
  branch `parallel-sessions` from `dev/2.0`.
- **Next:** Phase 1, in a fresh session.
- **Open:** Q5 (a lock for the browser run), which does not block Phase 1.

## Context

All agent sessions for the engine work in one checkout, `engine/`. The `plan-first-workflow` skill gives every plan its
own branch and every phase its own session, but says nothing about two plans being worked on at the same time. With one
checkout, they can't be: the checkout holds one branch, and a second session's edits land in the first one's working
tree.

The state on 2026-12-25:

- One session was working (Hellwave turrets, Phase 3), on the branch `hellwave-turrets`, with uncommitted work in both
  the engine and `source/game/hellwave`.
- One more worktree exists, `../engine-editor` on `feature/editor-engine-reuse`. It has `source/game/id1` and no
  Hellwave.
- `source/game/hellwave` is its own repository that the engine does not track. `git worktree add` on the engine
  therefore creates a checkout without it. `source/game/id1` is a submodule and comes with `git submodule update --init`.
  `data/hellwave` is a third repository (Hellwave's assets).
- `data/` is ignored by the engine's `.gitignore`, but 44 files in it are tracked all the same (test maps, `.nav`
  files, configs). A new worktree therefore has a `data/` directory with those files and nothing else.

What limits parallel work, apart from the checkout:

- **The notebook's GPU.** Browser verification runs one at a time: with several, the desktop environment stops
  responding. (Heat is not the problem, and CPU work such as `npm test` is not limited.)
- **The watch build.** `npm run dev` and `dedicated:dev` rebuild on every edit in their checkout, including another
  session's half-finished edits.
- **The protocol version.** One number in the engine. Two branches that each raise it conflict, and the second has to
  renumber (`many-npcs` took 48).
- **Files many plans touch:** `plans/plan-file-sync.md`, `docs/events.md`, `docs/README.md`, `README.md`,
  `source/shared/GameInterfaces.ts`, and in Hellwave `entity/Player.ts` and `client/HUD.ts`.
- **The server's port.** The dedicated server listens on 3000 unless started with `-port` (`source/engine/server/Sys.ts`).

## Goals

- Any number of sessions can implement different plans at the same time without seeing each other's edits.
- A session knows from its plan file alone which checkout it works in.
- The shared resources above each have a rule that says who may use them and when.

## Non-goals (this pass)

- Running sessions on another machine or in the cloud.
- Sessions that coordinate with each other while they run. The plan files stay the only handoff.

## Design

### A. One worktree per plan

A plan that is implemented while another one is in flight gets its own engine worktree next to the main checkout,
branched from `dev/2.0` (decision 1). `MAIN` is the main checkout, `engine/`:

```bash
git -C "$MAIN" worktree add ../engine-<topic> -b <topic> dev/2.0
cd ../engine-<topic>
```

**The games** are worktrees of their own repositories, placed inside the new engine worktree:

```bash
# id1: at the commit the engine points to, or on the plan's branch if the plan changes id1
git -C "$MAIN/source/game/id1" worktree add --detach "$PWD/source/game/id1" "$(git rev-parse HEAD:source/game/id1)"
# Hellwave: only if the plan touches it or its tests have to run
git -C "$MAIN/source/game/hellwave" worktree add "$PWD/source/game/hellwave" -b <topic> <base>
```

`git submodule update --init` does not work for id1 here: the main checkout's configuration points the submodule at
a local path, and git refuses the `file` transport for submodules.

**`node_modules`** is a symlink to the main checkout's (decision 4): `ln -s "$MAIN/node_modules" node_modules`. A plan
that changes `package.json` or `package-lock.json` is the exception: it runs its own `npm install`, so that it does
not change the modules under every other session.

**`data/`** is filled with symlinks (decision 3). Because part of `data/` is tracked, it cannot be one link: every
entry of the main checkout's `data/` that the worktree lacks is linked, going down into the directories that exist on
both sides (`data/id1`, `data/id1/maps`, ...). The script of Phase 1 does this. The links are ignored by git, like the
files they point to. The data is shared: a plan that changes assets (`data/hellwave` is its own repository) changes
them for every session, so only one such plan is in flight, or it gets a worktree of that repository in place of
the link.

The plan's `## Status` names the worktree path next to the branch, so that the next phase's session starts in the right
place. When the plan's PR is merged, the game worktrees are removed first (`git worktree remove` in each game
repository), then the engine's.

The main checkout `engine/` stays the place for the plan the developer plays and tests by hand.

### B. What may run in parallel

Any two plans can be implemented side by side when all of these hold for the pair:

1. They do not edit the same files. Check each plan's design for the files it names; the list of files many plans touch
   (see "Context") counts.
2. At most one of them changes the protocol version.
3. At most one of them changes a contract shared with the games (`source/shared/GameInterfaces.ts`, the engine APIs).
4. Neither waits for the other's result. A plan with a "Wait for" line in its `## Status` is not started early.

Work that writes nothing, or only a new plan file, needs no worktree and can always run: reviews, writing a plan,
reading for a question, checklists before a merge.

### C. Rules for the shared resources

| Resource | Rule |
|---|---|
| Browser verification | One run at a time. A session that finds the browser in use does not start a second one: it logs "not verified in a browser" in its phase entry and tells the developer, who batches the open runs. |
| Watch builds | One per worktree, each into its own `dist/`. Never a watch build in a checkout another session edits. |
| Dedicated server | A second one is started with `-port`. |
| Protocol version | One protocol-changing plan in flight. |
| Commits | Unchanged: each one confirmed by the developer, in the plan's own worktree. |

### D. Candidates on 2026-12-25

An example of applying B, not a schedule.

| Session | Where | Why it does not collide |
|---|---|---|
| Hellwave turrets, Phase 3 onward | `engine/`, `hellwave-turrets` | Already running there. |
| [reflections-structure.md](reflections-structure.md), Phase 1 | new engine worktree | Moves renderer code only, no game repository. |
| [monster-chase-navigation.md](monster-chase-navigation.md) Phase 3, or planning [nav-dynamic-mover-awareness.md](nav-dynamic-mover-awareness.md) | new engine worktree | Server-side navigation, away from client and renderer. |
| Review of the turrets' Phase 3, the checks before merging `skeletal-models` | none needed | Read-only. |

Not a candidate yet: the Hellwave kill streaks plan (`plans/hellwave-kill-streaks.md`, written 2026-12-23, not
committed anywhere when this was written). Its Phase 1 changes rules and money in `entity/Player.ts`, which the turret
session had modified and uncommitted. It starts after the turrets' Phase 3 is committed.

## Decisions

Made by the developer on 2026-12-25.

1. **Base branch:** `dev/2.0`. Plans started now are part of QuakeShack 2.0. (The `plan-first-workflow` skill still
   says `main`; Phase 1 corrects it.)
2. **No cap** on the number of sessions, and none on `npm test` or `npm run typecheck` runs. The only limit of the
   machine is the browser run on the real GPU, because several make the desktop environment unresponsive.
3. **`data/` by symlinks.**
4. **`node_modules` by symlink**, unless a plan has a reason for its own (changing the dependencies is one).

## Phasing

1. **Write it down where sessions look.** A section "Several plans at once" in the `plan-first-workflow` skill (A to
   C, short), the worktree path in the `## Status` shape it describes, and `docs/parallel-sessions.md` for the commands.
   A script `scripts/new-plan-worktree.sh <topic> [--hellwave]` that does the steps of A, and its counterpart that
   removes a plan's worktrees. The skill's base branch becomes `dev/2.0` (decision 1).
2. **Try it on one real pair of plans** and correct the rules from what went wrong. Log it here.

## Documentation

- `.claude/skills/plan-first-workflow/SKILL.md`: the new section and the `## Status` shape (Phase 1).
- `docs/parallel-sessions.md`, new, and its line in `docs/README.md` (Phase 1).
- `docs/browser-verification.md`: the one-run-at-a-time rule (Phase 1).

## Testing

No engine code changes. The script of Phase 1 is tried by creating and removing a worktree with and without Hellwave;
`npm run typecheck` and `npm test` must pass in the new worktree before any edit.

## Open questions

- **Q5. Who notices that the browser is in use.** Rule C leaves it to the session to look for a running Chromium. A
  lock file that the `browser-ui-verification` skill takes and releases would be firmer. The developer is unsure
  (2026-12-25). Recommendation: decide after Phase 2. With no cap on sessions, two of them reaching their browser pass
  at the same moment is likely, and the trial will show how often it happens and whether looking for a running browser
  is enough.

## Trial of the worktree setup (2026-12-25)

Section A was tried by hand in a temporary worktree of `dev/2.0` at `d6849a52`, with id1 as a worktree, `node_modules`
as a symlink and `data/` filled with 249 links. The worktree was removed afterwards.

- `npm run typecheck`: zero errors.
- `npm run test:common`: 1106 of 1106 pass.
- `npm run build:production` and the development build of the dedicated server: both build.
- Not tried: Hellwave as a worktree, the full `npm test`, the watch builds, a browser run from a worktree.

Found on the way:

- With `data/` as a single symlink, the link ends up inside the existing `data/` directory and does nothing. Hence
  the per-entry links.
- `test/common/bsp29-loader.test.ts` reads `data/id1/maps/test_rotate.bsp`, which is tracked on no branch (`main`,
  `dev/2.0`, `hellwave-turrets`). The test passes only where that file happens to exist, so it fails in a worktree
  without the links, and in any fresh clone. Not fixed here: the map has to be committed (and copied in the Dockerfile,
  see the `dockerfile-fixture-sync` skill) or the test changed.

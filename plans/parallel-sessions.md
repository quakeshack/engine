# Parallel sessions: several agent sessions working at the same time

## Status

Written 2026-12-25 from a look at the repository that day. Nothing is built and nothing is decided: the rules below are
proposals until the developer answers the [open questions](#open-questions).

- **Branch:** none yet. This file is on `dev/2.0`. Phase 1 changes only docs, a skill and a script, so it can go on a
  branch `parallel-sessions` from `dev/2.0`.
- **Next:** the developer answers the open questions, then Phase 1.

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

What limits parallel work, apart from the checkout:

- **The notebook's GPU.** Browser verification runs one at a time; several overheat the machine.
- **The notebook's CPU.** Several full `npm test` or `npm run typecheck` runs at once are the same problem.
- **The watch build.** `npm run dev` and `dedicated:dev` rebuild on every edit in their checkout, including another
  session's half-finished edits.
- **The protocol version.** One number in the engine. Two branches that each raise it conflict, and the second has to
  renumber (`many-npcs` took 48).
- **Files many plans touch:** `plans/plan-file-sync.md`, `docs/events.md`, `docs/README.md`, `README.md`,
  `source/shared/GameInterfaces.ts`, and in Hellwave `entity/Player.ts` and `client/HUD.ts`.
- **The server's port.** The dedicated server listens on 3000 unless started with `-port` (`source/engine/server/Sys.ts`).

## Goals

- Two sessions can implement two plans at the same time without seeing each other's edits.
- A session knows from its plan file alone which checkout it works in.
- The shared resources above each have a rule that says who may use them and when.

## Non-goals (this pass)

- Running sessions on another machine or in the cloud.
- More than two implementing sessions at a time. The browser queue and the notebook's heat are the limit, not git.
- Sessions that coordinate with each other while they run. The plan files stay the only handoff.

## Design

### A. One worktree per plan

A plan that is implemented while another one is in flight gets its own engine worktree next to the main checkout:

```bash
git worktree add ../engine-<topic> -b <topic> dev/2.0
cd ../engine-<topic>
git submodule update --init          # source/game/id1
npm install
```

A plan that touches Hellwave adds a worktree of the Hellwave repository inside it:

```bash
git -C ../engine/source/game/hellwave worktree add "$PWD/source/game/hellwave" -b <topic> <base>
```

`data/` is not tracked either. A worktree whose plan only reads game data can link to the main checkout's `data/`; a
plan that changes `data/hellwave` (new sounds, for example) needs a worktree of that repository as well. How `data/`
gets into a worktree is an open question (Q3).

The plan's `## Status` names the worktree path next to the branch, so that the next phase's session starts in the right
place. The worktree is removed when the plan's PR is merged.

The main checkout `engine/` stays the place for the plan the developer plays and tests by hand, since it has the data
and the running watch build.

### B. What may run in parallel

Two plans can be implemented side by side when all of these hold:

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
| `npm test`, `npm run typecheck` | The narrow script (`test:renderer`, `test:game`, ...) during a phase, the full run once at its end. |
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

## Phasing

1. **Write it down where sessions look.** A section "Several plans at once" in the `plan-first-workflow` skill (A to
   C, short), the worktree path in the `## Status` shape it describes, and `docs/parallel-sessions.md` for the commands.
   A script `scripts/new-plan-worktree.sh <topic> [--hellwave]` that does the steps of A.
2. **Try it on one real pair of plans** and correct the rules from what went wrong. Log it here.

## Documentation

- `.claude/skills/plan-first-workflow/SKILL.md`: the new section and the `## Status` shape (Phase 1).
- `docs/parallel-sessions.md`, new, and its line in `docs/README.md` (Phase 1).
- `docs/browser-verification.md`: the one-run-at-a-time rule (Phase 1).

## Testing

No engine code changes. The script of Phase 1 is tried by creating and removing a worktree with and without Hellwave;
`npm run typecheck` and `npm test` must pass in the new worktree before any edit.

## Open questions

- **Q1. Base branch.** The skill says a plan's branch is created from `main`, but the last pull requests went into
  `dev/2.0`. This plan assumes `dev/2.0` until 2.0.0 is released. Correct?
- **Q2. How many at once.** Proposed: two implementing sessions and any number of read-only ones. More, or fewer?
- **Q3. `data/` in a worktree.** A symlink to the main checkout's `data/` (cheap, but shared, so a plan that changes
  assets edits them for everyone), or a worktree of the data repositories per plan that needs one?
- **Q4. `node_modules`.** An `npm install` per worktree (clean, costs disk and a few minutes), or a symlink to the main
  checkout's? Not checked whether the build and `tsx` follow such a link correctly.
- **Q5. Who notices that the browser is in use.** Rule C leaves it to the session to look for a running Chromium. A
  lock file the `browser-ui-verification` skill takes and releases would be firmer. Worth building?

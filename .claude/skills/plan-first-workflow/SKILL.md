---
name: plan-first-workflow
description: Use when starting a substantial change: an architecture change, cross-cutting refactor, new subsystem, or anything that moves ownership between engine and game or reshapes a public API, and when continuing the next phase of a plan in plans/. Not for bug fixes or single-file edits. Plan in plans/<topic>.md first, ask on real forks, implement on its own branch, one phase per fresh session, logged in the plan for the next session, PR when ready.
---

# Plan-first, phased, browser-verified workflow

Large changes here follow the same loop every time: plan, resolve the forks, implement in
checkpointed phases, verify for real. Reviewing a plan is cheap; unwinding a half-built
architecture change is not. `plans/menu-rework.md` is the reference example of a plan carried
through this loop.

## Fast path

1. **Look for an existing plan.** `ls plans/` and grep for the topic. If one exists, continue
   it (see "One phase per session") instead of starting a second one.
2. **Write `plans/<topic>.md` before touching code.** The existing plans share a shape, so
   follow it:
   - `# Title` — the change in one line.
   - `## Status` — the branch, which phases are done, which is next, and anything left open
     (see "One phase per session"). Kept current at the top, so it is the first thing a
     session reads.
   - `## Context` — the current state and why it's a problem, researched from the code rather
     than assumed. Record decisions already made with the developer here.
   - `## Goals` and `## Non-goals (this pass)` — the scope boundary.
   - `## Design` — lettered subsections (`### A.`, `### B.`, ...), one per moving part, naming
     the files and APIs involved.
   - `## Phasing` — ordered phases, each independently shippable and testable.
   - `## Documentation` — every doc the change touches, by path: new or updated `docs/` pages
     (and the table of contents in `docs/README.md`), the feature list in `README.md` for
     anything a user or modder would notice, a game's `docs/` for game-facing behavior,
     `docs/events.md` for events, and JSDoc on changed public APIs. Say which phase updates
     each. "No docs affected" is a valid answer, but write it down.
   - `## Testing` — which tests are added or extended, and what needs a real browser pass.
   - `## Open questions` (or `## Decisions needed from you`) — every fork not yet settled.
3. **Resolve forks by asking.** A fork is a choice with real architectural consequences:
   composition vs. subclassing, where an event-bus boundary sits, the shape of a public API,
   how much scope to take on. Put the options and a recommendation to the developer (use
   `AskUserQuestion` where available), then record the answer in the plan. Don't ask about
   implementation details you can decide yourself.
4. **Implement on the plan's own branch** (see "One branch per plan"), never on `main`.
5. **Implement one phase per session.** Writing the plan is a session of its own; each phase
   after it starts in a fresh session and ends at its phase boundary. Don't start the next
   phase, even when asked to "keep going": log the phase, then tell the developer to start a
   new session for the next one. Leave the tests and `npx eslint` green at the end of every
   phase. **Docs ship with the phase** that ships the behavior: a phase isn't done until the
   docs its `## Documentation` entry lists are updated, and no doc or README claims a feature
   before it works.
6. **Verify for real before calling a phase done.** Run the relevant tests (`npm test` or the
   narrower script). For any UI-facing or rendering change, also do a real browser pass with
   the `browser-ui-verification` skill (recipe in `docs/browser-verification.md`): unit tests
   passing is not proof that a menu renders or a shader draws. If a real pass isn't possible
   in the current environment, say so explicitly in your report and in the phase log instead
   of presenting test results as equivalent proof.
7. **Log the phase in the plan before ending the session.** The plan file is the only thing
   the next session gets: anything not written there is lost. See "One phase per session".
8. **Open a PR when the branch is ready**: after the final phase, or earlier when the developer
   says it's ready for production. See "One branch per plan".

## One branch per plan

All of a plan's implementation lives on one branch, so it reaches `main` as a single reviewed
PR instead of phase by phase.

- **Name**: the plan's topic, `plans/<topic>.md` → branch `<topic>` (as `skeletal-models` and
  `menu-rework` did). Record it in `## Status`.
- **Create it** from an up-to-date `main` when implementation starts (the first phase at the
  latest); the plan file goes on it with the code. A game repo the plan touches gets a branch
  of the same name (`source/game/id1` is a submodule, `source/game/hellwave` its own repo:
  `submodule-aware-commit`).
- **Commits are always confirmed.** Never commit on your own: at the end of a phase, after the
  phase log is written, ask the developer whether to commit, and only on a yes commit code,
  docs and the updated plan together on the branch. Every commit gets its own confirmation; a
  yes for one phase, or a "keep going", doesn't cover the next. Without one, the work stays
  uncommitted and the phase log says so. Never commit plan work to `main`.
- **Bringing `main` in** (merge or rebase) only when the developer asks, or when a phase needs
  something that landed there; note it in the phase log.
- **The PR** goes from the branch to `main` after the final phase, or earlier when the
  developer deems it ready for production. Pushing and opening it (`gh pr create`) need the
  developer's go-ahead. Write the description from the plan: what shipped per phase, the
  deviations, what was verified in a browser and what wasn't, what's still open, and a link
  to `plans/<topic>.md`. A game repo's branch gets its own PR in that repo; cross-link them.
  Record the PR in `## Status`.

## One phase per session

A fresh session per phase keeps each phase's context clean and forces the plan file to be a
complete handoff. The `## Status` section of `plans/skeletal-models.md` and the phase entries
of `plans/session-ping-latency.md` are the reference shape.

**Starting a phase** (always in a fresh session):

1. Read the whole plan, `## Status` first, then the earlier phases' results and the decisions.
   Don't rely on a summary of an earlier conversation or on recalled context.
2. Check out the branch `## Status` names (and the same branch in any game repo the plan
   touches). Check the plan against the tree: `git status`, `git log` on that branch, and a
   look at the files the last phase says it changed. If the code and the plan disagree,
   stop and ask the developer which is right before writing code.
3. Work only on the phase `## Status` names as next. A fork the phase hits that the plan
   doesn't settle goes to the developer and into the plan's decisions.

**Ending a phase** (before the session ends, also when it stops early):

1. Add `### What actually shipped in Phase N (YYYY-MM-DD)` to the plan (a plan that already
   names its phase entries differently keeps its own heading), newest last, with:
   - **Shipped**: what was built, by file and API, and whether it is committed (and on which
     branch) or left uncommitted in the working tree.
   - **Deviations** from the design, and why; a decision taken along the way goes into the
     decisions as well.
   - **Tests**: which tests were added or changed, and the result of the last `npm test`,
     `npm run typecheck` and ESLint run.
   - **Verification**: what was checked in a browser and what was not (no real GPU, needs a
     second player, the pointer-lock trap), so the next session doesn't take it as done.
   - **Docs** updated, per the `## Documentation` entry.
   - **Left open**: known bugs, TODOs, half-finished work, and anything the next phase must
     do first.
2. Rewrite `## Status`: phases done, the next phase by name, the branch, and anything blocking
   it. A phase that stopped partway says so here and in its results, with exactly where it
   stopped.
3. Update `## Phasing` if the phase changed what comes after it, and move settled
   `## Open questions` into the decisions.
4. Ask the developer whether to commit the phase on the plan's branch; commit only on a yes
   (see "One branch per plan").
5. Report to the developer: what shipped, what's open, and that the next phase should start
   in a new session from `plans/<topic>.md`. After the final phase, offer the PR instead.

## The pointer-lock trap

Headless Chromium in this setup never grants real Pointer Lock. Bugs in the pointer-lock,
mouse-look, click-to-relock, or hover-highlight pipeline therefore look fine in an automated
pass purely because the code path never engages. For that class of bug, reason through the
event interaction directly, cover it with a unit test where possible, and tell the developer
it needs a live test. See `docs/browser-verification.md` for the details.

## What this skill does NOT do

- Does not apply to bug fixes, single-file edits, or changes small enough that the plan would
  be longer than the diff. Use judgment; when in doubt, ask.
- Does not commit, push or open a PR without the developer's go-ahead, and never commits plan
  work to `main`. For changes under a game repo (`source/game/id1/`, `source/game/hellwave/`),
  see the `submodule-aware-commit` skill before committing.
- Does not replace tests or lint; it sits on top of them.

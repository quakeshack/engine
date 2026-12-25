# Hellwave kill streaks: kills in quick succession pay more

## Status

**Both phases are done and committed** ([Phase 1](#what-actually-shipped-in-phase-1-2026-12-25), [Phase 2](#what-actually-shipped-in-phase-2-2026-12-25)).
The PRs are open since 2026-12-25: [hellwave-data#1](https://github.com/quakeshack/hellwave-data/pull/1),
[hellwave-game#5](https://github.com/quakeshack/hellwave-game/pull/5), and one in the engine for this file.

- **Next:** merge, the data first, then the game. The developer tried it on 2026-12-25 and liked it; what is still unchecked is under "Left open" of Phase 2.
- **Branch:** `hellwave-kill-streaks`, from `dev/2.0` in the engine (only this file) and in `source/game/hellwave`, and from `main` in `data/hellwave`
  (which has no `dev/2.0`). The turrets are merged in. The PRs go to `dev/2.0`, and to `main` for the data.
- **Worktree:** `/home/cr/Work/quakeshack/engine-hellwave-kill-streaks`, next to the main checkout, set up as in section A of
  [parallel-sessions.md](parallel-sessions.md). `source/game/hellwave` and `data/hellwave` are worktrees of their repos, `source/game/id1` is one of id1 (detached, at
  the engine's pointer), `node_modules` and the untracked parts of `data/` are symlinks to the main checkout.

## Context

A kill pays a flat Q100 to whoever landed the last hit (`GameManager.subscribeToEvents()`, on `game.monster.killed`). How fast or how
well a player kills makes no difference.

What the feature can build on:

- `game.monster.killed` is published once per monster, with the attacker. Projectiles name their owner, so rockets and grenades
  count for the player. A blast that kills five monsters publishes five events in one frame.
- Monsters that die from lava, or from each other, have no player as attacker: no money today, and no streak.
- `HellwavePlayer.updateMoney()` changes the balance and tells the client.
- Phase end times already go to the client as absolute game time, and the HUD compares them with `Time.game`. A streak's timer can work the
  same way.
- Opcodes up to 204 are taken, 205 is free.

Two things to know:

- **The HUD shows the balance only in the quiet phase** (`#drawAccountBalance`). During a wave a player sees no money at all, so the
  streak display has to show the bonus itself.
- **`HellwaveHUD.draw()` goes on after `super.draw()` returned early** for an intermission. The streak display has to check that itself.

### How fast monsters come

From `spawnEnemies()`: one every 3 seconds in the normal phase (the first 90 seconds of a wave), two per second in the action phase, at
most 20 alive per player. Round 1 alone has 20 monsters, the last round 200, and 740 with four players.

So the time window decides what a streak is. Longer than 3 seconds, and a player who shoots each monster as it spawns has an endless
streak without trying. At 3 seconds or less, a streak in the normal phase needs a group, and the action phase is where long ones happen.

## Goals

- Kills in quick succession form a streak. The longer it is, the more each further kill pays.
- Every step has a name, and an announcer calls it: Double Kill, Triple Kill and so on.
- The player sees the streak, the bonus and the time left without looking away from the fight.
- The flat Q100 stays, so nobody earns less than today.

## Non-goals (this pass)

- Prices, the base reward, and rewards by monster type.
- Assists and shared team streaks. The last hit counts, as it does for the money today.
- Best streak on the scoreboard, in profiles or as achievements ([profile-and-gamification.md](profile-and-gamification.md) can use it later).
- Bonuses for headshots, weapons or kills without taking damage.

## Design

### A. The rules (`helper/KillStreaks.ts`, new)

A streak is the number of kills with at most 3 seconds between one and the next. Every kill starts the 3 seconds again.

Each kill of a streak pays Q10 more than the one before, up to twice the base at 11 kills. The names follow the announcer pack (F), which has one
clip for each count from 2 to 10 and one for everything above.

| Kills | Name | A kill pays |
| - | - | - |
| 1 | | Q100 |
| 2 | Double Kill | Q110 |
| 3 | Triple Kill | Q120 |
| 4 | Quadra Kill | Q130 |
| 5 | Pentamerous | Q140 |
| 6 | Semestral | Q150 |
| 7 | Septenary | Q160 |
| 8 | Octarchy | Q170 |
| 9 | Novenary | Q180 |
| 10 | Decennial | Q190 |
| 11 and more | Massacre | Q200 |

- The bonus is `min(kills - 1, 10) * 10`. The step and the cap are constants next to the list of names. The file has no engine or entity
  imports, because server and client both use it.
- The window is a server cvar, `hw_streak_time`, default 3, 0 to 10. 0 turns streaks off.

What that pays, calculated from the rule and the round sizes, not played:

| Streak | Base | Bonus |
| - | - | - |
| 3 | Q300 | Q30 |
| 5 | Q500 | Q100 |
| 8 | Q800 | Q280 |
| 12 | Q1200 | Q650 |
| 20 | Q2000 | Q1450 |

**The cap matters more than the steps.** A kill never pays more than twice the base. A solo player already earns Q110,000 over ten rounds,
and all weapons together cost about Q23,000, so money is short only in the first rounds. The most round 1 can add is Q1450, for all 20 monsters in one
streak; a Super Nailgun costs Q3000.

### B. The streak of a player (`entity/Player.ts`, `GameManager.ts`)

- `HellwavePlayer` gets three serializable fields: `streak_kills`, `streak_bonus` (what the current streak has brought so far) and
  `streak_ending_time`.
- A new method `rewardMonsterKill()` replaces `updateMoney(100)` in the `game.monster.killed` listener. It continues or restarts the
  streak and pays base and bonus in one `updateMoney()`. It announces nothing itself.
- **Kills are collected per server frame** (decision 4). A quad grenade that takes a streak from 2 to 7 kills pays all five kills, each at its own
  step, but is announced once, as 7. `GameManager.startFrame()` does that: for every player whose streak grew since the last frame it sends one event
  (C) and at most one line to the teammates (E). That is one server frame after the kills, 50 ms by default.
- Whether something is announced depends on the steps passed since the last announcement, not on hitting a number exactly: from 9 to 13
  is Massacre, and from 19 to 23 plays it again for 21.
- A dead or spectating player whose grenade still kills something gets the Q100 as today, but no streak.
- Killing a teammate ends the streak, on top of the Q500 it costs today.
- The end of a wave needs no code: the quiet phase is longer than the window. With `hw_quiet_time 0` a streak may run on into the next
  wave, which is fine.

The bonus is paid with each kill (decision 1).

### C. The event (`Defs.ts`, `Events.ts`)

`KILL_STREAK: 205`, arguments: kills, bonus of the whole streak so far, ending time (game time). Sent reliably to that player only, at most once per server frame, from the second kill on. There is no
event for the end: the client sees the time run out.

### D. The display (`client/KillStreakDisplay.ts`, new, used by `client/HUD.ts`)

```text
                      +                     (crosshair)


                QUADRA KILL
                 x4  +Q60
                 ========----               (time left)
```

- Centered at about 60% of the screen's height: below the crosshair, above the messages and the status bar. Center prints sit at
  35%.
- The name is drawn larger and pops for a moment when a new step is reached. The color goes from white at 2 kills to red at 11.
- The bar shrinks with `streak_ending_time - Time.game`. When it is empty, the text gets dark and disappears within half a second.
- Not drawn while dead, spectating, or in an intermission.
- A class of its own, so that `HUD.ts` only creates, feeds and draws it.
- **One call per blast.** The server sends one event for all kills of a frame (B). If several events still arrive within one client frame, for example
  after a network hiccup, the display plays only the clip of the highest one. The clips are in F.

### E. Teammates hear about big ones

At 8 kills and at Massacre (11), the other players get a line in their message area: `<name>: Massacre!`. It uses id1's `HUD_MESSAGE`, sent to every
client but the player. So at most two lines per streak, and only the higher one if a blast passes both. (Decision 3.) They do not hear the announcer.

### F. The announcer

[Multikill Voice SFX](https://cmesias.itch.io/multikill-sfx) by cmesias, CC0 according to its page and its `README.txt`, no credit required. Downloaded
and checked on 2026-12-23: ten WAV files, 16 bit, 44.1 kHz, mono, 1.2 to 2.6 seconds, similar loudness.

A speech recognizer (Whisper, two small models) heard the words below, and the developer confirmed on 2026-12-24 that they match the clips. The recognizer
spelled some of them by sound. The names on the screen for 5, 6, 7 and 9 are the number words closest to that, chosen for this plan; they are only
text in the list of names and easy to change:

| File | Heard | Name on the screen |
| - | - | - |
| `snd_kill_2.wav` | Double kill | Double Kill |
| `snd_kill_3.wav` | Triple kill | Triple Kill |
| `snd_kill_4.wav` | Quadra kill | Quadra Kill |
| `snd_kill_5.wav` | "Pentamorous" | Pentamerous |
| `snd_kill_6.wav` | "Symmestral" | Semestral |
| `snd_kill_7.wav` | "Seven here" | Septenary |
| `snd_kill_8.wav` | "Octarchy" | Octarchy |
| `snd_kill_9.wav` | "Nominary" | Novenary |
| `snd_kill_10.wav` | "Decennial" | Decennial |
| `snd_kill_11.wav` | Massacre | Massacre |

- They go into `data/hellwave/sound/streak/` as `kill-2.mp3` to `kill-11.mp3`. MP3 like the phase sounds, because the WAVs are 1.4 MB that every
  player would download. The `hellwave-data` repo gets a branch and a commit of its own, with a line in the credits of its `README.md`.
- They are loaded in `ClientAPI.init()` next to the phase sounds.
- **A new call cuts off the one before it.** `S.LocalSound` puts all local sounds on one channel, so this needs no code. The phase sounds use the
  same channel, so the sound of the next phase can cut off the call for the last kill of a wave.
- Massacre plays at 11 kills and then whenever a streak reaches or passes 21, 31 and so on, not with each kill.

## Phasing

1. **Rules and money:** A, B, C and E, with tests. Playable without a display: the money arrives, and the balance shows it in the quiet
   phase.
2. **Display and sound:** D, with a browser check.

## Documentation

- Phase 1: Hellwave's `docs/events.md` (event 205); JSDoc on `KillStreaks` and `rewardMonsterKill()`; the description of `hw_streak_time` at its
  registration.
- Phase 2: a paragraph on streaks with the table in Hellwave's `README.md`; the announcer pack in the credits of `data/hellwave/README.md`.
- No engine docs are affected.

## Testing

- Phase 1, new `test/hellwave-kill-streaks.test.ts`:
  - the bonus at 1, 2, 10, 11 and 12 kills;
  - a kill exactly at the end of the window continues the streak, one just after it starts over at Q100;
  - every kill renews the window;
  - a blast that takes a streak from 2 to 7 sends one event, for 7, and pays every kill at its own step; one from 5 to 12 sends the teammates one line, for
    Massacre; two players who kill in the same frame each get their own event;
  - five kills in the same frame pay Q600;
  - a dead attacker gets Q100 and no event; killing a teammate ends the streak; `hw_streak_time 0` always pays Q100;
  - two players have separate streaks.
- Phase 1, existing tests: `hellwave-player.test.ts` lists the serializable fields, and the events test compares `docs/events.md`.
- Phase 2, client tests: the highest step of several events in one frame plays one clip; Massacre plays at 11 and 21 kills but not at 12; nothing is drawn after the time ran out, while
  dead, or in an intermission.
- Phase 2, browser (`browser-ui-verification`): play round 1 with a rocket launcher (impulse 101 gives money) and `hw_normal_time 0`, because
  its 20 monsters are otherwise all spawned before the action phase starts; check size and
  position at 1280x720 and 1920x1080, and that neither crosshair nor messages are covered.
- The browser check cannot hear. How the calls sound when they cut each other off in the action phase needs the developer's ears.
- Whether 3 seconds and the bonuses feel right needs the developer to play it, solo and in co-op.

## Decisions

Developer, 2026-12-23:

1. **The bonus is paid with each kill.** Not collected until the streak ends, and not lost on death.
2. **An announcer voice**, the CC0 pack in F. This replaced the first choice of the same day, short rising sounds.
3. **Teammates see big streaks**, from 8 kills on.
4. **Kills of one frame are announced together**, as the highest count reached. A grenade with quad damage into a group must not run through 3, 4, 5.

The first draft had five steps (Double, Multi, Mega, Ultra, Monster Kill). One step per kill replaced them to fit the pack.

Developer, 2026-12-25:

5. **Kill streaks are built in a worktree of their own, at the same time as the turrets.** parallel-sessions.md wanted them to start after
   the turrets' Phase 3 is committed.

The window of 3 seconds and the bonuses are a proposal. They are meant to be tuned after playing.

## What actually shipped in Phase 1 (2026-12-25)

**Shipped**, in `source/game/hellwave`, committed on `hellwave-kill-streaks`:

- `helper/KillStreaks.ts`, new: the flat reward, the bonus of a kill, the names, and which steps the teammates hear of.
- `entity/Player.ts`: `streak_kills`, `streak_bonus` and `streak_ending_time` (saved), `rewardMonsterKill()`, `endStreak()` and `announceStreak()`.
- `GameManager.ts`: the kill listener pays through `rewardMonsterKill()`, killing a teammate ends the streak, and `startFrame()` announces what grew since the
  last frame, before it looks at the phases.
- `Defs.ts` and `Events.ts`: `KILL_STREAK` (205). `GameAPI.ts`: `hw_streak_time`, a server variable from 0 to 10.

**Deviations** from the design, all small:

- The line to the teammates names the streak as it is, not the step it passed: a blast from 5 to 9 kills reads "Novenary!", not "Octarchy!".
- What has been announced is in a fourth field that is not saved. A game saved in the frame between a kill and its announcement loses the
  announcement, not the money.
- A new connection starts without a streak (`connected()`), as it starts with fresh money.

**Tests:** new `test/hellwave-kill-streaks.test.ts` (12 tests, real manager and players); the field list in `hellwave-player.test.ts` and the variables in
`hellwave-game-api.test.ts` follow. Engine 3758 of 3758, games 583 of 583, `npm run typecheck` at zero, ESLint clean on the changed files.

**Verification:** a dedicated server built from the worktree starts `hw_test` and runs; `hw_streak_time` is 3 and takes 0 to 10. No kill was made in a
running game: that the money arrives is only covered by the tests. No browser run, there is nothing to see yet.

**Docs:** event 205 in Hellwave's `docs/events.md`, JSDoc, the description of `hw_streak_time`.

**Left open:**

- The developer should play it, solo and in co-op: whether 3 seconds and the bonuses feel right. Until Phase 2, the money shows only in the quiet phase, and
  `hw_streak_time 0` is the comparison.
- Phase 2 takes "Nothing listens to it yet" out of the row of event 205.
- Merging with the turrets: a trial merge of the changed files with the turrets' working tree of 2026-12-25 had no conflict. The turrets' own kills go through
  another branch of the kill listener, so they start no streak, as that plan wants. After the merge `hellwave-game-api.test.ts` has to list both new
  variables.

## What actually shipped in Phase 2 (2026-12-25)

Made in the same session as Phase 1, on the word of the developer, after the turrets had been merged into `dev/2.0`.

**Shipped:**

- `client/KillStreakDisplay.ts`, new: the name, `x4  +Q60` and the bar, and which step the announcer has to call. `client/HUD.ts` feeds it with event 205, draws it,
  and plays the clip.
- `helper/KillStreaks.ts`: `getCall()`, the rule for the announcer (every step to 11, then at 21, 31 and so on).
- `client/ClientAPI.ts`: loads the ten clips into `sfx.streak`.
- `data/hellwave/sound/streak/kill-2.mp3` to `kill-11.mp3`, 216 KB together (mono, 96 kbit/s).

**Deviations** from the design:

- The text gets dark instead of fading: the engine cannot draw see-through text.
- The second line is white and does not take the color of the step. Small and red it was hard to read against red light.
- The text has a black shadow.
- It is hidden behind the scoreboard and any menu, too.

**Tests:** new `test/client/kill-streak-display.test.ts`; `hellwave-kill-streaks.test.ts` also says that a turret's kill is not part of a streak. Engine 3768
of 3768, games 724 of 724, `npm run typecheck` at zero, ESLint clean on Hellwave, all on the tree with the turrets merged in.

**Verification**, in Chromium with software GL, on `hw_test`, at 1280x720 and 1920x1080: real kills on the server showed the right names, counts, bonuses and money;
five kills at once were one step; the bar, the pop and the end work; no overlap with the caption of the turret key, 10 pixels at 720p (computed: about 2 while the name pops);
nothing is drawn behind the scoreboard or a menu; the clips load.
The white second line was seen in one more run at 1280x720.

**Not verified:** anything that has to be heard, a second player (the line to the teammates), being dead, spectating or in an intermission (unit tests only),
and message lines at the lower left while a streak is shown.

**Docs:** Hellwave's `README.md` (a section with the table) and `docs/events.md`, the credits in `data/hellwave/README.md`.

**Added afterwards** (2026-12-25, the developer asked for it): "Streak Seconds" on the New Game page (`client/menu/NewGameSettingsMenu.ts`), 0 to 10, which sets
`hw_streak_time` for the game it starts. Tests in `test/client/menu/new-game-settings-menu.test.ts`; seen in Chromium with the server in a worker and in the page. The
value is not saved between sessions, like Rounds and unlike Quiet Seconds.

**Left open:**

- The developer tried it and it "looks quite good" (2026-12-25). Not said, so still open: how the calls sound when they cut each other off, whether 3 seconds
  and the bonuses feel right, and everything under "Not verified", above all a co-op game.
- **A crash seen once is not of this plan:** `CL.ParseServerMessage: Bad server message`, on `hw_test` with `?serverthread`, before any kill had been made. A command that is
  typed while the map loads triggers it on `dev/2.0` too (3 of 3). [engine#28](https://github.com/quakeshack/engine/pull/28) fixes it. That the first crash was this one is
  very likely, but its log was not kept.

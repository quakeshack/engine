# Hellwave turrets: hold a key to see where it goes, let go to build a nail turret for Q5000

## Status

**All phases are done, and squash merged into `dev/2.0` on the word of the developer (2026-12-25).** In `data/hellwave`, which has no `dev/2.0`, the work is committed on the branch `hellwave-turrets` and still has to go to `main`.
The developer played Phase 1: price, health, damage and sounds feel right. They tried the preview of Phase 2 too: the turret did not stand where the ghost was, above all at walls. That is fixed ([The exact place](#the-exact-place)), and they find it pretty good. On their word turrets may stand where players arrive now (decision 19).

- **Phases done:** 1, the turret plays ([results](#what-actually-shipped-in-phase-1-2026-12-24)); 2, the preview ([results](#what-actually-shipped-in-phase-2-2026-12-24));
  3, the turret looks right ([results](#what-actually-shipped-in-phase-3-2026-12-24));
  4, repairs, smoke and the label ([results](#what-actually-shipped-in-phase-4-2026-12-24)), made in the same session as Phase 3 on the word of the developer.
- **Polish after a test run (2026-12-25):** players damage turrets, the gun turns smoothly, and `prop_smoke` for maps ([results](#polish-after-the-test-run-2026-12-25)).
- **Next:** `data/hellwave` to `main`, then pushing. The developer played Phases 3 and 4 and read the code ("looks nice, works", "lgtm").
- The developer wants to be asked before each commit, in each of the four repositories.
- **Branch:** `hellwave-turrets`, created from `dev/2.0` in the engine, `source/game/hellwave` and `source/game/id1` (the buy menu grid and `release-checks` were merged there), and from `main` in `data/hellwave`.
  Nothing is pushed, there are no PRs.
- [hellwave-kill-streaks.md](hellwave-kill-streaks.md) changes the same `game.monster.killed` listener. Either can go first, see F. That file is untracked in the engine and not part of this work.

## Context

Money is short in the first rounds and then piles up: a solo player earns about Q110,000 in ten rounds, and all weapons together cost about Q23,000
(numbers from the kill streaks plan). There is nothing to spend it on later, and no way to hold a place while fighting elsewhere.

What the feature can build on (read from the code on 2026-12-24, nothing run in the game):

- `HellwavePlayer._dropMoney()` is the pattern: an impulse (20) that places an entity in front of the player and takes money.
- id1's `Spike` can be fired by any entity: it flies along `owner.movedir`, and the shooter moves it to its muzzle after the spawn. The enforcer does this with
  its laser. An entity's own projectiles pass through it.
- Monsters attack whatever their `enemy` is. Bites, claws, shots and grenades read only its position, size and health, not its class.
- Muzzle flash sprites, `tag_flash` and the light at the muzzle work on any entity whose model has the tag.
- LibreQuake's models are BSD-3 licensed, and `data/hellwave/progs/src/build-models.sh` already turns them into `.iqm`, the Super Nailgun with its
  separate barrel included (`v_nail2`).

What gets in the way:

- **Monsters can only be after players and monsters.** `QuakeEntityAI` checks for these two in `reactToDamage()`, `foundTarget()` and `run()`, and `run()` drops
  any other enemy. This is the one change outside Hellwave.
- **A turret must not be a `BaseMonster`.** It would count as a monster of the wave, pay money when it dies, show up as the "last enemy" and be removed at the
  end of the round.
- **A monster whose enemy disappears may stand still for good.** `run()` returns to the player a monster was after before only when the enemy is
  dead, not when its entity is gone. Outside of co-op it does not look for a new one either, and a wave ends only when every monster is dead.
- **Walking monsters have no velocity**, the movement code sets their position. A turret that wants to aim ahead has to watch how they move.
- **A solid thing within 96 units of a monster spawn point switches that point off** (`spawnEnemies()`). Turrets there would stop the wave.

## Goals

- Holding a key shows a see-through turret where it would stand, and letting go builds it there for Q5000, at any time of the round.
- The preview never lies: the turret stands exactly where the ghost was, or the player is told beforehand why it cannot.
- It shoots nails at monsters it can see, and monsters fight back and can destroy it.
- It helps a player hold a place, but does not win the wave alone.
- It never traps a player for good, stops a wave from spawning, or leaves monsters standing around.
- Anyone can see from a distance how badly it is damaged, up close exactly how much health is left and whose it is, and repair it for money.
- It looks like it belongs in the game, built from LibreQuake parts by a script like the other models.

## Non-goals (this pass)

- Upgrading, other turret types, ammo for turrets, repairs beyond the health it was built with.
- Carrying a turret around, turning it by hand before it is built, and showing the ghost to other players.
- Turrets in the buy menu: all nine cards are taken, and the shop is not where a turret is needed.
- Monsters that seek out turrets on their own.

## Design

### A. The turret (`entity/Turret.ts`, new)

Two entities, because the gun turns and the base does not:

- `TurretEntity` (`hellwave_turret`): the base. Solid, does the thinking, has the health. It has the size of a player (`hull[0]`, 32x32x56, origin 24
  above the floor), so that the melee range checks of the monsters, which measure from origin to origin, work as for a player.
- `TurretGunEntity` (`hellwave_turret_gun`): not solid, fixed above the base. Its `angles` are where the gun points, so the client already smooths the turning,
  and its model has the `tag_flash`.

| Value | Proposal | For comparison |
| - | - | - |
| Price | Q5000 | 50 kills |
| Health | 500 | a player has 100, up to 200 armor on top |
| Damage | nails of 9, five a second: 45 per second | the player's Nailgun does 90 |
| Range | 1000 units, needs a clear line | monsters notice players up to 1000 |
| Turning | 180 degrees a second, all around, pitch limited to 45 up and down | |
| Set-up time | 3 seconds before the first shot | |

At 45 damage per second and with every nail hitting, a soldier (30 health) falls in under a second, an ogre (200) in about 4.5, a shambler (600) in about 13.
All values are constants in one place, meant to be tuned after playing.

- **Finding a target:** four times a second, the nearest living, solid monster in range with a clear line from the gun (a zombie on the
  floor is not solid and is left alone). It keeps its target until that is dead, out of range or out of sight.
- **Aiming:** ten times a second. It aims ahead by the flight time of the nail and the movement it saw since the last look.
- **Shooting:** only when the gun points at the target and no player or turret is in the line. The nail is `TurretSpike`, a subclass of id1's `Spike` that starts at the gun
  and does no damage to players and turrets.
- **Not hurt by players:** a `DamageHandler` of its own ignores damage from players and turrets. Everything else counts.
- **No auto-aim at it:** `takedamage` is `DAMAGE_YES`, not `DAMAGE_AIM`, so a player's shots are not pulled toward it.

### B. Monsters fight back (`source/game/id1`: `entity/BaseEntity.ts`, `helper/AI.ts`)

- New method `BaseEntity.isCombatTarget()`: false, true for players and monsters. The three checks in `QuakeEntityAI` ask it instead of listing the two classes. For
  id1 itself nothing changes. `TurretEntity` answers true.
- What follows from the existing rules: a monster hit by a nail turns on the turret, as it does on a monster that hit it, and remembers the player it was after. When
  the player hits it, it turns back. So a turret **draws attention away from the players**, which is a good part of its use. Monsters it has not hit leave it
  alone.
- **A monster that is held up by a turret attacks it.** Twice a second the turret provokes every living monster within 80 units that does not
  see its enemy. Without this, a turret in a corridor would be a perfect wall: the navigation mesh does not know about it.

### C. Building and selling (`entity/Player.ts`, `entity/Turret.ts`)

Impulse 21 does both, in one step and without knowing about a preview. Handled like a purchase, before the wait for `attack_finished`. The key is held down for the preview and sends the
impulse when it is let go, see G.

Aimed at one of your own turrets within 96 units it **sells**, otherwise it **builds**:

1. The player is alive, not spectating, has Q5000 and fewer than `hw_turrets` turrets (new server cvar, default 2, 0 to 8, 0 turns turrets off).
2. **The place** is 64 units ahead in the direction the player looks, ignoring up and down. Lines go down from its center and its four corners, 48 units at most, and the highest floor they
   find is where it stands. If they differ by more than 18 units (a step), or one finds nothing, the ground is too uneven. This is a function of its own, `helper/TurretPlacement.ts`, without
   engine or entity imports: it gets the trace function passed in, because server and client both use it. The lines only see the map itself, which is the same on both sides.
3. **What only the server checks**, with box traces: the turret's box is free, nothing is between it and the player, and the ground is the world itself, not a door, lift or monster. No water,
   slime or lava.
4. Not within 128 units of a monster spawn point, not on a player's spawn point, and not in a shop or its shutters.
5. Then the money is taken and the turret starts its set-up.

- Every refusal says why and costs nothing. The messages use id1's `HUD_MESSAGE`, **never `BUY_MESSAGE`**: the purchase queue counts those.
- **Selling pays half the price times the health left**, Q2500 at most. While the turret is still setting up it pays everything back, so a misplaced one can be
  undone. For one second after building it sells nothing, so that a double press does not take away what was just built.
- The turret remembers its builder in a field of its own, not in `owner`: players walk through what they own.

### D. The end of a turret

Destroyed and sold turrets end the same way: health 0, not solid, no more thinking, an explosion or a teleport effect. A wreck stays for **ten seconds** before the entity is
removed. That is what lets every monster notice that its enemy is dead and go back to its player (see Context); removing the entity at once is not an option.

The explosion is only an effect and hurts nobody.

- Turrets stay across rounds, with the health they have left, and when their builder dies.
- When the builder leaves the game, the turret stays, belongs to nobody, and pays nobody.
- Turrets are in savegames like every other entity.

### E. The model (`data/hellwave/progs/src/`)

LibreQuake has no turret or tripod, so it becomes **a Super Nailgun on a tripod** (decision 5):

- **Gun, `progs/turret_gun.iqm`:** made from LibreQuake's Super Nailgun. `v_nail2` has the spinning barrel and our script already exports it, but it is a
  first-person model and may be open at the back, which nobody has looked at yet. If it is, the closed world model `g_nail2` (307 triangles) is used and its barrel does not spin.
  Without the hand grip if that comes off cleanly. Frame 0 is idle, the others are the spinning barrel.
- **Base, `progs/turret_base.iqm`:** three legs, a pivot and an ammo box, simple shapes built by a new script `build-turret.py` in Blender, about 200 triangles.
  Its texture is made from a LibreQuake metal texture, in the colors of the gun.
- Both are lines in `build-models.sh`, so the model can be rebuilt with one command.
- Together about 48 units high, inside the collision box.
- **The look comes first in Phase 3:** pictures of the finished model from three sides and next to a player go to the developer before it is wired in.

Until then, Phases 1 and 2 use the world model of the Super Nailgun, floating at the height of the gun. It is precached already.

What the player sees and hears, all from existing assets: the Super Nailgun's shot sound, the flash sprite of the nailgun at the muzzle, a mechanical sound when set up
(`weapons/lock4.wav`), and sparks instead of blood when hit (smoke: H). Its builder gets one line when it falls below half
its health and one when it is destroyed.

### F. Money for its damage (`entity/Turret.ts`, `GameManager.ts`)

A turret pays its builder for the damage it deals, not for kills (decision 4): **a quarter of the damage, so Q1 for 4 points of health**. The quarter is a proposal, a constant next
to the values in A.

| Monster | Health | A turret that does all the damage earns | A player's own kill |
| - | - | - | - |
| Soldier | 30 | Q7.50 | Q100 |
| Enforcer | 80 | Q20 | Q100 |
| Ogre | 200 | Q50 | Q100 |
| Vore | 400 | Q100 | Q100 |
| Shambler | 600 | Q150 | Q100 |

- **A turret rarely earns its price back.** Q5000 are 20,000 points of damage, more than seven minutes of firing without a miss. It is bought to hold a place, not as an investment.
- **The last hit pays nothing extra.** A monster the turret finishes brings no Q100 to anyone, so a turret that shoots small monsters costs the team income. If a player
  finishes it, that player gets the Q100 as today, and the builder keeps the share for the turret's damage.
- `TurretSpike` counts the damage when it hits a living monster, at most the health the monster has left. The turret adds it up and pays whole amounts once a second, and
  the rest when it ends. One `updateMoney()` for every nail would be up to ten reliable messages a second for two turrets.
- The listener for `game.monster.killed` looks up the builder for the rest of a kill: the frag, and the drop (`dropGoodie()`) if the builder is alive.
- **No kill streaks.** A turret's kill neither starts nor continues one, and has no bonus.

### G. The preview (`client/TurretPreview.ts`, new; `entity/Player.ts`)

The key, proposed on `x` in `data/hellwave/client.cfg` next to `n` for dropping money, is bound to `+hw_turret`. The engine runs `-hw_turret` when it is let go.

| While the key is held | What is shown | Letting go |
| - | - | - |
| The place is good | green ghost, `Q5000` | builds |
| The place is not | red ghost and the reason: `too close to a wall`, `you need Q1200 more`, `you have 2 turrets already` | does nothing |
| Aimed at your own turret | no ghost, `sell for Q1850` | sells |
| Looking up by more than 45 degrees | nothing | does nothing: this is how to change your mind |

A quick tap builds at once, for players who know where it goes.

Two points below were replaced after the developer had tried it (decisions 15 and 16): letting go sends a command with the pose of the ghost instead of an impulse, and at a wall the turret comes closer before the place turns red.

- **Where the ghost stands is worked out by the client**, every frame, with the function from C. So it follows the mouse without delay. Client and server use the same function on the same map, and
  that is what makes the turret land where the ghost was.
- **Whether it may stand there is said by the server.** The client does not know spawn points, shops or what other players just built, and can trace single lines only. While the key is held, the
  server runs its checks ten times a second and sends the answer in two fields of the player's own data (`clientdataFields`): `turret_preview` (free, sell, or the reason) and `turret_refund`. On a slow
  connection the color can be a moment late; the place is not.
- **The server checks again when the key is let go** and has the last word. A ghost that was green a moment ago can still be refused, with the reason and at no cost.
- Impulse 22 starts the checks, 23 ends them. If 22 gets lost (there is room for one impulse at a time), the client gets no answer: the ghost stays green but fainter,
  and letting go still builds if the server agrees, because impulse 21 needs neither.
- **The ghost** is an entity on this client only, not solid, half transparent, without a shadow, and not saved. Drawing see-through models works today. Coloring them does not, so there are two
  models with the same shape and different textures, `progs/turret_ghost.iqm` and `progs/turret_ghost_blocked.iqm`, both made by `build-turret.py` (E).
- **It ends without building** when a menu opens, the player dies or spectates, an intermission starts, or the map ends.
- **Traps in the engine's key handling:** a key that is let go while a menu is open still runs its `-` command, and one key can run it twice (`x` and `X`). So `-hw_turret` builds only if a preview is
  running, and `menu.opened` ends the preview.

### H. Repairs, smoke and the label (`entity/Turret.ts`, `client/entity/Turret.ts`, `client/TurretLabel.ts`)

**Hit it with the axe to repair it.** Every player always has the axe, so this needs no new key and no menu, and whoever repairs has no gun in hand meanwhile.

| | Proposal |
| - | - |
| One hit | 25 health for Q125, so Q5 for each point |
| From almost destroyed to full | 20 hits, about 10 seconds, Q2500 |

- **Any player can repair any turret** and pays for it. The builder keeps the turret and its income.
- **Q5 a point is the lowest safe price.** Selling pays Q5 a point too (half of Q5000 for 500 health). If repairs were cheaper, repairing and then selling would make money. A test holds the two together.
- The last hit repairs and costs only what is missing. With less than Q125, the hit repairs what the money is enough for. A turret with full health, or a player without money, costs nothing and
  says so, at most once a second.
- Repairing works at any time, also under attack. 50 health a second probably outpaces a single monster (not measured), but it costs Q250 a second and leaves the player without a weapon.
- **How:** an axe hit reaches the `DamageHandler` of the turret (A) like any damage. If the player hit it directly and has the axe out, the handler repairs instead of ignoring it. A rocket that explodes
  while the axe is already out does not count. A metallic sound (`weapons/tink1.wav`) and a few sparks answer each hit.
- A wreck cannot be repaired.

**Smoke tells how it is doing,** and gets thicker all the way down, without steps:

| Health left | What is seen |
| - | - |
| above 75% | nothing |
| 75% to 20% | gray smoke rising from the gun, from one puff now and then to a dense plume |
| below 20% | the thickest smoke, and small flames on the base |

- The turret sends its health to the clients (`clientEntityFields`), and a client handler for `hellwave_turret` makes the smoke from it. So repairs thin it out at once.
- All from what is there: the smoke of the grenade trail (`RocketTrail`, type 1), which rises, and `gfx/fire-small.gif` for the flames.
- The amount follows the time, not the number of frames drawn, and there is none for turrets that are not visible. Particles come from one shared pool, so eight burning turrets in a big fight are something to
  look at in the browser check.

**Up close, a label shows the health and the owner:**

```text
      Christian's turret
      [==========------]
```

- It floats above the turret and gets smaller with distance, like the names of teammates (`HellwaveHUD.#drawPlayerNames()` is the pattern). It appears within 256 units and fades in over the last 64.
  Names of players are drawn up to 512.
- The bar goes from green to red with the health and moves with every hit and every repair, so while swinging the axe you see what you get.
- Your own turret says `Your turret`. One whose builder has left says `Turret`.
- **Not through walls:** names of players are, but a label belongs to something you can walk up to. A line trace from the eye to the turret decides.
- Every player sees it, spectators too. Not while the buy menu is open or in an intermission, and not for wrecks. While the build key is held and aimed at your own turret, the text of the preview
  (`sell for Q1850`) stands below the bar.
- The turret sends one more field, `builder_slot`: the player number of the builder, 0 for nobody. The client looks the name up in the scoreboard, so a changed name is right at once. It has to be set to 0 when the
  builder leaves, or the next player in that slot would appear as the owner.
- A class of its own, so that `HUD.ts` only creates and draws it.

## Phasing

1. **The turret plays** (done, 2026-12-24): A to D and F, and the change in id1, with tests. Floating stand-in model, sounds, messages. `x` is bound to `impulse 21` and builds at once. This is the version to find out
   whether turrets are fun, before any time goes into the preview and the model.
2. **The preview** (done, 2026-12-24): G, with the stand-in model as the ghost: half transparent when the place is good, barely visible when not. The key becomes `+hw_turret`.
3. **The turret looks right** (done, 2026-12-24): E, after the developer has seen pictures of the model. The colored ghosts, the client handler for the flash, browser check.
4. **Repairs, smoke and the label** (done, 2026-12-24): H. Needs only Phase 1 from the others, so it can move forward if turrets turn out to die too fast.

## Documentation

- Phase 1: a section "Turrets" in Hellwave's `README.md` (key, price, limit, selling, where building is refused); a page `docs/turrets.md` in Hellwave with the rules that
  are easy to break (the ten seconds of a wreck, no `BUY_MESSAGE`, the builder is not the `owner`); JSDoc on `isCombatTarget()`; the description of `hw_turrets` at its registration.
- Phase 2: the preview in `README.md` and `docs/turrets.md`, with the rule that client and server share the placement function; `x` in `data/hellwave/client.cfg`.
- Phase 3: the model in `docs/turrets.md`; the LibreQuake parts in the credits of `data/hellwave/README.md`.
- Phase 4: repairs with their price, what the smoke means and the label, in `README.md`; the link between the price of a repair and of a sale in `docs/turrets.md`.
- No new events, no engine docs.

## Testing

- Phase 1, id1: a monster hurt by a combat target that is neither player nor monster turns on it and goes back to its player when it is dead; an entity that is none is
  ignored as before.
- Phase 1, new `test/hellwave-turret.test.ts`:
  - building takes Q5000; every refusal of C (money, limit, wall, ledge, lift, liquid, spawn point, shop, dead player) takes nothing and says why;
  - selling at full and at half health, during set-up, right after building; another player's turret cannot be sold;
  - it picks the nearest visible monster, and not a dead one, a zombie on the floor or one behind a wall; it holds fire with a player in the line;
  - aiming ahead hits a monster that walks sideways at constant speed;
  - players do not hurt it and its nails do not hurt players; a monster's bite does;
  - destroyed and sold turrets stay as wrecks for ten seconds, and a monster that was after one hunts its player again;
  - 40 points of damage pay the builder Q10; damage beyond the monster's last health pays nothing; a kill by the turret pays no Q100 but counts as a frag; a monster the turret hurt and
    a player finished pays both; what has not been paid yet arrives when the turret is destroyed or sold;
  - the turret does not count as a monster of the round, and a new round leaves it standing;
  - the builder leaves: no crash, no money.
- Phase 1, played on `hw_doom` (browser check): build in a corridor the monsters have to come through. Do they attack it, and does the wave end?
- Phase 2, `test/hellwave-turret.test.ts` and a new client test:
  - the placement function gives server and client the same place on flat ground, a slope and a step, and none at a ledge;
  - press and let go builds once; the second `-hw_turret` of the same key does nothing; a tap within one server tick builds;
  - let go in a menu, dead, looking up, or over a bad place: nothing is built or paid;
  - every reason the server can send has a text; the ghost is gone after building, selling and the end of the map.
- Phase 2, browser: does the turret stand exactly where the ghost was, also on stairs, on a slope and while walking? With 150 ms of delay too, if that can be simulated.
- Phase 3, browser: green and red ghost in dark and bright places; the model at 1280x720 and 1920x1080, flash at the muzzle, the turning of the gun.
- Phase 4, `test/hellwave-turret.test.ts` and a client test:
  - an axe hit adds 25 health and takes Q125; the last one only what is missing; full health and no money take nothing; a teammate can repair;
  - a rocket or a shot does not repair, also when the player has the axe out by the time it hits; a wreck stays a wreck;
  - repairing and then selling never brings more than selling at once;
  - no smoke above 75%, more the lower the health, the same amount at 30 and at 144 frames a second, flames below 20%;
  - the label: own, a teammate's and nobody's turret; none beyond 256 units, behind a wall, for a wreck or with the buy menu open; the builder leaves and another player takes the slot: nobody's turret.
- Phase 4, browser: a turret at 70, 40 and 10 percent, near and far, bright and dark; does the smoke hide the gun, the label or the monsters behind it? The label at 1280x720 and 1920x1080, and with two
  turrets side by side.
- **Needs the developer:** whether price, health and damage feel right, solo and in co-op, and the sounds.
- Eight turrets firing add up to 40 nails a second. If a wave gets slow, measure first (`sv_speeds`, `scripts/measure-horde.mts`).

## Decisions

Developer, 2026-12-24:

1. **Build at any time, with its own key.** A set-up time of about 3 seconds keeps it from being a panic button.
2. **Two turrets per player**, as a server setting.
3. **The builder can sell a turret**, for half the price scaled by its health.
4. **The builder earns a fraction of the damage** a turret deals. This replaced the first proposal, the full Q100 for each of its kills. The size of the fraction was left open.
5. **A Super Nailgun on a tripod** is the look.
6. **A preview:** holding the key shows a ghost of the turret, letting go builds it. This replaced building on the press of the key.
7. **Turrets can be repaired, and smoke more and more** the closer they are to the end. In a later phase, after the turret itself.
8. **Repairs are done with the axe**, as in Team Fortress Classic.
9. **A bar with the remaining health and the name of the owner** appears when a player gets close. In the same later phase.

The fraction and all other numbers in A, C and H are proposals, to be tuned after playing.

Taken while implementing Phase 1, 2026-12-24:

10. **A monster is held back from changing its enemy.** A nail does not draw it away from a turret it can see, nor from an enemy it has had for less than three seconds. Without this, two turrets, or a turret and
    a player, took turns as its enemy, and each change starts its run animation over: a shambler between two attackers never attacked at all. Hence `BaseEntity.provokes()` and `EntityAI.enemySince` in id1.
    A player's hit still turns a monster at once, as before.
11. **The stand-in is `progs/p_nail2.iqm`**, not `g_nail2.mdl`, which the client spins like every pickup.
12. **A destroyed turret leaves its gun on the floor** for the ten seconds of the wreck. A sold one is gone at once, with a teleport effect.

Taken while implementing Phase 2, 2026-12-24 (not yet seen by the developer):

13. **The server sends the line for the player, not a code for the reason.** It has every text already, with the amounts in them. The two fields are `turret_preview` (what letting go would do) and `turret_preview_text`.
14. **Lost impulses are sent again,** every half second as long as the server's answer does not fit the key. *Gone with decision 15: a command does not get lost.*

Developer, 2026-12-24, after trying the preview of Phase 2 ("not really what is getting placed in the world, especially when the player is approaching a wall"):

15. **The game's client can send commands to its server code**, like `ClientCommand` in Quake 2 and GoldSrc: `ClientEngineAPI.SendCommand` and the optional `ServerGameInterface.ClientCommand`. The order to build says where the player stood and looked,
    the server checks that and builds exactly there. It replaces the impulses 22 and 23. The other choice was to run the impulse with the movement it came with, inside of the engine.
16. **At a wall the turret comes closer**, down to the distance at which it just does not touch the player. Only when that does not fit either, the place is "Too close to a wall".

Taken while implementing these:

17. **A turret is not solid as long as somebody stands in it.** With decision 15 the player can have run into the place by the time the turret is built, and would be stuck.
18. **An order believes a pose up to 128 units from the player**, with no wall in between. That is 0.4 seconds at full speed, so a player with a delay longer than that is refused while running ("You are too far away"), at no cost.

Developer, 2026-12-24, after trying the exact place ("looks pretty good"):

19. **Turrets may stand where players arrive.** Players arrive there only in the quiet phase, and when the shop closes with them inside. A turret from an earlier round can stand there then, so it lets a player out who appears inside of it.

Developer, 2026-12-24, on the pictures of the model: "looks pretty solid, go ahead".

Taken while implementing Phase 3:

20. **The gun is `g_nail2`, and its barrels spin all the same.** `v_nail2` lacks a strip below the barrels. `g_nail2` has the same shape, is closed, and its barrels are a separate piece, so they got a bone. Hand grip and rail are cut off.
21. **The base wears the skin of the gun**, in pieces, instead of a texture made from a LibreQuake metal texture. The colors match, and there is one file less.
22. **The gun of a wreck hangs on its tripod, nose down**, instead of lying on the floor, where the legs are now. This changes decision 12.
23. **The ghosts are drawn at full brightness.** Both are easy to see in the dark that way.

Taken in Phase 4, by Claude while the developer was away:

24. **The smoke is made of sprites, not of the particles of a grenade's trail** (changes H). With 60 particles in the air it was a few specks from 90 units away and nothing from 400. A puff is an entity of the client with a picture that grows and thins out.
25. **The flames have a picture of their own**, `fire-small.gif` cut out and made smaller (changes H). The original is 45 units high and swallowed the turret.
26. **A label that a nearer one covers is left out.** With several turrets behind each other, names and bars piled up and none could be read.
27. **The name on a label does not fade, it comes when the bar has faded in**, and has whole sizes only. `DrawString` has no alpha, and letters at sizes in between lose lines. The engine stays unchanged this way.

Developer, 2026-12-25, while playing Phases 3 and 4:

28. **Players can damage turrets**, "that should make it a bit more dynamic". This replaces "Not hurt by players" in A. Taken with it by Claude: it goes for every player and every turret, at full damage; the axe still repairs; turrets still do each other and players no harm,
    and do not shoot back at players.
29. **The gun should turn smoothly.**
30. **The smoke is an entity for maps too**, `prop_smoke`.

## What actually shipped in Phase 1 (2026-12-24)

### Shipped

- **id1:** `BaseEntity.isCombatTarget()` and `provokes(monster)`, overridden in `Player` and `BaseMonster`; `QuakeEntityAI` asks them instead of listing classes; `EntityAI.enemySince`, saved in savegames.
- **Hellwave:** `entity/Turret.ts` (`TurretEntity`, `TurretGunEntity`, `TurretSpike`, all numbers in `turretRules`), `helper/TurretConstruction.ts` (build, sell, every refusal), `helper/TurretPlacement.ts`
  (the place, for server and client), `impulse 21` and `showMessage()` in `entity/Player.ts`, the cvar `hw_turrets`, the frag and drop for the builder in `GameManager.ts`.
- **data/hellwave:** `bind x "impulse 21"` in `client.cfg`.

**Committed** on `hellwave-turrets`, one commit in each repository, in this order:

1. `source/game/id1`: everything that is changed there (4 source files, `test/helper/ai.test.ts`).
2. `source/game/hellwave`: everything that is changed there, including the new `docs/turrets.md` and `test/hellwave-turret.test.ts`.
3. `data/hellwave`: **only `client.cfg`**. `maps/hw_aitest.map`, `maps/hw_test.map`, `maps/hw_village.map`, `server.cfg` and all untracked files are the developer's and stay out.
4. Engine: this plan and the pointer of `source/game/id1`. The pointer was already behind before this work (at `72a22bd0`, id1's `dev/2.0` is at `3a893b8`), so the bump brings the merge of `release-checks` along.

### To try it

The watch build that was running has it in `dist/browser`, so reloading `http://localhost:3000` is enough for a game in the browser (that server was started before this work: restart it, after
`npm run dedicated:build`, only to play on the dedicated server itself). In the console: `map hw_doom`, `sv_cheats 1`, `impulse 101` for Q10000. Then `x` builds, and `x` while looking at the turret sells. If `x` does nothing, an old saved
configuration may have won: `bind x "impulse 21"`.

### Deviations

- Building and selling are in `helper/TurretConstruction.ts`, not in `entity/Player.ts` and `entity/Turret.ts`.
- The change in id1 is larger than planned (decision 10).
- A held-up monster also needs a clear line to the turret, or one in the next room would attack through the wall.
- The impulse is taken first in `playerPostThink`, ahead of the weapons, because the dead and spectators have to get an answer too.
- The refusal says "Too close to a wall" or "The ground is too uneven here"; the plan had one text for both. A line that is in a wall all the way can come back from the engine as if it had hit nothing, so
  `findTurretPlace` draws one more line to tell a wall from a hole.
- The search runs with the thinks, ten a second, so it is about every 0.3 seconds instead of 0.25.
- What is left of the income below Q1 when a turret ends is lost.

### Tests

- New `test/hellwave-turret.test.ts` (37 tests, real entities in a small test map), 4 new tests in id1's `test/helper/ai.test.ts`. 18 breaks put in on purpose were tried: 17 are caught (one of them,
  firing with a player in the line, only after its test was tightened), and one does no harm (`_isReady` lost in a savegame corrects itself).
- Last run: `npm run test:game` 612 passed, `npm run test:engine` 3761 passed, `npm run typecheck` zero errors, ESLint clean on both games.

### Verification

On the real server code with `hw_doom` and a scripted player (throwaway scripts, not kept):

- 588 single fights (soldier, dog, enforcer) from many places: 532 killed in 15 seconds, half of them within 1.6 seconds. The rest fell through a hole in the map, were out of sight, or had the player in the line of fire.
- One turret against a shambler: killed in 14 seconds, 396 health lost. Two turrets and a player: 12 seconds, nothing lost.
- A turret in a corridor (three runs, two places): 7 to 10 of 12 monsters turned on it and died there. **Some monsters stayed stuck elsewhere on the map, so those runs did not end the round. That happens without a turret too**
  (5, 5 and at least 8 left over in the same three runs, against 4, 2 and 4 with one).
- After it is destroyed the monsters go back to the player. The wreck is gone after ten seconds. Turrets stay when the round changes.
- Of about 950 places tried on `hw_doom`, 394 can take a turret.

In headless Chromium with software GL, game in the browser: `x` as a real key press, money, all messages, selling, the way the gun points and that it does not spin, the light of the shot, walking into it, damage, wreck, two waves
that ended with the turrets standing, no asserts or console errors of the turret. The wall text was wrong there and is fixed; the fix was checked on the server only, not again in the browser.

**Not checked:** sounds; aiming with the mouse to sell; a real GPU; a second player over the network (co-op, delay); a savegame in the running game (only in a test); eight turrets at once.

### Docs

`README.md` (section "Turrets") and `docs/turrets.md` in Hellwave, JSDoc on `isCombatTarget()` and `provokes()`, the description of `hw_turrets`.

### Left open

- While a player stands in the line to its target, a turret waits, though it could shoot at another monster. Worth changing if it is noticed in play.
- Whoever arrives through a teleporter destroys a turret at its destination. Documented, not prevented.
- `func_spawnzone_monsters` that are not active yet do not keep a turret away, and one there would block the spawn point later. Whether any map has them was not looked at.
- The base is invisible until Phase 3, so the player bumps into nothing below the floating gun.
- Phase 2 can use `findTurretPlace` as it is. The key in `client.cfg` changes to `+hw_turret` then.
- The copy of `hw_doom.nav` in `data/hellwave/maps` (ignored by git, from October) is an old version, which the server rebuilds when it loads the map. It was left alone.

## What actually shipped in Phase 2 (2026-12-24)

### Shipped

- **`client/TurretPreview.ts`** (new): `+hw_turret` and `-hw_turret`, the ghost (a client-only entity, not saved), the line below the crosshair. Owned by Hellwave's `ClientGameAPI`, which calls `update()` from
  `updateRefDef` and `draw()` after the HUD.
- **Server:** `TurretConstruction.foresee()`, the clientdata fields `turret_preview` and `turret_preview_text` on `HellwavePlayer`, worked out ten times a second while the key is held.
- **`TurretGunEntity.originFor()` and `anglesFor()`:** the pose of the gun, used by the turret and by the ghost.
- **data/hellwave:** `bind x "+hw_turret"` in `client.cfg`. id1 is unchanged.

### The exact place

Added on the same day, after the developer had tried the preview (decisions 15 to 18).

- **Engine:** `ClientEngineAPI.SendCommand(name, ...args)` writes a `clc.stringcmd`; `Server` offers every command that is not its own to `ServerGameInterface.ClientCommand?(edict, name, args)`, for players on the map only.
  No change of the protocol. The engine's own commands are now matched by their whole name. Before, anything that began like one (`givex`) passed the list. New `ServerEngineAPI.TraceStaticWorldLine`: the map without doors and lifts, which is what a client traces.
- **Hellwave:** the command `turret` with `preview`, `stop`, or `build`, `sell`, `use` and a pose (`turretOrder` in `Defs.ts`, `HellwavePlayer.receiveTurretOrder`, `TurretConstruction.carryOut`). `findTurretPlace` takes a `PlayerPose` and searches for room between 64 units and
  the closest distance. It also sees thin walls between the player and the turret now, and edges that stick out into it. `TurretEntity._becomeSolid`.
- **Found by a scan of real maps** (4000 random places with something ahead, `hw_doom` and `hw_e1m2`, the engine's collision code without a browser): the search ended on the very surface of a wall, where a line to the floor hits nothing, and two of five good places
  in front of a wall were refused as uneven ground. Fixed. What is left: 2 to 3 % of the places look free to the client and are refused by the server's box, because something thin or low is between the lines. They show red with a reason.

**Committed** on `hellwave-turrets`: `source/game/hellwave` `b4f19f6`, `data/hellwave` `698ac08` (only `client.cfg`), and the engine commit that brings this text. The one in Hellwave needs the engine commit (`SendCommand`, `ClientCommand`, `TraceStaticWorldLine`).

To try it, reload `http://localhost:3000`. A saved configuration may still have the old key, which builds at once: `bind x "+hw_turret"`.

### Deviations

- Decisions 13 to 19.
- A fifth answer, "You have just built this turret", for the first second in which the player's own turret cannot be sold.
- Where the map has no room there is no ghost at all, only the reason: there is no place to show it at. A place that only the server refuses has the faint ghost.
- `menu.opened` is not needed: the preview asks whether a menu is open, in every frame and when the key is let go.

### Tests

- New `test/client/turret-preview.test.ts` (17 tests) and 8 more in `test/hellwave-turret.test.ts`. Four of those hold client and server to the same place, on flat ground, a slope, a step and at a ledge.
  17 breaks put in on purpose were tried in a scratch copy, all are caught.
- With "The exact place": 10 more in Hellwave and 7 in the engine (`test/client/game-command.test.ts` sends commands from the client API through the real message reader of the server). 25 more breaks tried, all are caught.
- With decision 19: one more test, a player who appears inside of a turret.
- Last run: 648 game tests and 3768 engine tests passed, `npm run typecheck` zero errors, ESLint clean on Hellwave.

### Verification

Headless Chromium with software GL, `hw_doom`, the server in the page's worker, `x` as a real key press:

- The ghost is really drawn see-through, with the green price; the red reasons; selling; looking up; Escape while holding; a map change while holding; a tap builds exactly one (4 of 4). No page errors or failed asserts, no new warnings.
- Standing still, the gun was 0.01 to 0.12 units from the ghost, on flat ground, a slope and stairs. While turning and walking the ghost kept its 64 units ahead of the player, with nothing left behind.
- **After "The exact place", about 5 frames a second:** running, walking backward, strafing and diagonally, in 9 trials, the gun was 0.03 to 0.12 units from the last ghost. Before, it was 24 to 32. What is left is the rounding of coordinates on the way to the client.
- At three walls the ghost stopped 17 units in front of them and moved by at most 0.11 units while the player walked on. Built while it was sliding: 0.13 units. The player could walk away after every build. A tap builds one, selling and looking up work, no "tried to" lines in the console.

- Decision 19: a turret can be built at the start of `hw_doom`, and a player who walks against it is stopped.

**Not checked:** a player who appears inside of a turret (only in a unit test); how smooth it looks at a real frame rate and on a real GPU; a connection with delay; a second player.

### Docs

`README.md` (section "Turrets") and `docs/turrets.md` (section "The preview") in Hellwave, `docs/game-module-contract.md` (`ClientCommand`) and `docs/traceline.md` (`TraceStaticWorldLine`) in the engine.

### Left open

- A player who faces a wall squarely needs 51 units to it: 34 between the middles, 17 from the turret to the wall. Closer than that nothing fits in between.
- Near the end of the set-up the line can still say "Sell for Q5000" for a tenth of a second when a sale already pays Q2500. Seen once in the browser.
- Turning from a red place to a good one and letting go within about 0.1 seconds (plus the delay of the connection) builds nothing: the place still shows red then.
- Against a dark background the ghost is hard to see. The colored ghosts of Phase 3 should take care of that.
- Uphill, a place more than 24 units above the player's feet is refused as "Too close to a wall" (Phase 1), so on steep stairs one can only build downward.

## What actually shipped in Phase 3 (2026-12-24)

The developer saw pictures of the model before it was wired in ("looks pretty solid, go ahead").

### Shipped

- **`data/hellwave/progs/src/build-turret.py`** (new), called by `build-models.sh`: `turret_base.iqm` (236 triangles), `turret_gun.iqm` (289, the sequences `idle` and `fire`, `tag_flash` at the muzzle), `turret_ghost.iqm` and
  `turret_ghost_blocked.iqm` (525 each, with a texture of their own). Only the lines of the turret were run, the other models are as they were.
- **Hellwave:** `TurretEntity` shows the base, `TurretGunEntity` the gun, with `spin()` for the barrels. `client/entity/TurretGun.ts` (new) makes the flash and the light. `TurretPreview` shows the green or the red ghost, and a dark plate behind the line, which has the color of the ghost.
- **id1:** `client/entity/MuzzleFlashes.ts` (new): the counting of shots and the light at the muzzle, moved out of `PlayerClientEdictHandler`, which uses it too. No change in what it does.
- The engine is unchanged.

Committed on 2026-12-25 together with Phase 4 and the polish.

### Deviations

- Decisions 20 to 23.
- The red ghost is as easy to see as the green one, no longer "barely visible": the color says it now.

### Tests

- 4 new tests in `test/hellwave-turret.test.ts` (barrels, direction of the gun, wreck and sale, precache), 4 in `test/client/turret-preview.test.ts`, 2 in `test/client/entity/muzzle-flash.test.ts`. The ones that hold the ghost and the turret to the same place now include the gun.
  14 breaks put in on purpose were tried in a scratch copy, all are caught.
- Last run: 658 game tests and 3768 engine tests passed, `npm run typecheck` zero errors, ESLint clean.

### Verification

Headless Chromium with software GL, `hw_doom`, 1280x720. Monsters, places and money were staged from the page:

- Ghosts, green and red, in a bright and a dark place: complete, see-through, easy to see, no white glare. The turret stands exactly where the ghost was, with its feet on the floor, at 80 and at 400 units.
- The gun turns to the monster, up is up (32 to 37 degrees), the flash is at the end of the barrels, `fire` plays while it shoots and `idle` after that. A sold turret is gone at once, a destroyed one lets its gun hang and goes later.
- The nailgun of the player still flashes. No page errors or failed asserts. The only missing files are the optional companions of the ghost textures (`_glow`, `_shirt`, `_pants`).

**Not checked:** a real GPU, how the spinning looks in motion, the red ghost for a reason other than money, the plate behind the line (added after the pass). At 3 frames a second there are no flash sprites, because a shot is too old by the time it is drawn; the same is true for players.

### Docs

`README.md` ("Turrets") and `docs/turrets.md` ("The model") in Hellwave, the credits in `data/hellwave/README.md`.

### Left open

- At 45 degrees down the barrels cut into the rim they turn on. The gun rarely points that steeply.

## What actually shipped in Phase 4 (2026-12-24)

### Shipped

- **Repairs** (`source/game/hellwave/entity/Turret.ts`): `TurretDamageHandler` turns a hit with the axe into `TurretEntity.repair()`, with `repairPoints` and `repairPrice` in `turretRules`. `HellwavePlayer.showHint()` (new) shows at most one line a second.
  Sound `weapons/tink1.wav` and orange sparks. The warning that a turret is badly damaged comes again after a repair to half of its health.
- **Smoke and flames** (`client/entity/Turret.ts`, new): 1 to 9 puffs a second between 75% and 20% health, three flames below 20%. A wreck goes on burning until it is gone, a sold turret stops at once.
- **The label** (`client/TurretLabel.ts`, new), with the line about a sale below the bar. `client/drawPlatedText.ts` (new) is the text on a dark plate that the preview had.
- `TurretEntity` sends `health` and `builder_slot` to the clients.
- **`data/hellwave/gfx/turret/`** (new): `smoke.png` (APNG), `fire.gif`, their settings, and `make_effects.py`, which makes both.
- id1 and the engine are unchanged.

Committed on 2026-12-25. The order of the commits: id1 (Phase 3 only), Hellwave, `data/hellwave`, engine (this plan and the pointer of id1).
In `data/hellwave` only these belong to this work: `README.md`, `progs/src/build-models.sh`, `progs/src/build-turret.py`, `progs/turret_*` and `gfx/turret/`. The maps, `server.cfg` and the other untracked files are the developer's.

### Deviations

- Decisions 24 to 27.
- `builder_slot` is a getter that asks `builder`, so nothing has to be set to 0 when the builder leaves.
- `ClientAPI` draws the label next to the preview instead of `HUD.ts`, because the two share the line about a sale.

### Tests

- New `test/client/entity/turret.test.ts` (smoke, flames) and `test/client/turret-label.test.ts`; in `test/hellwave-turret.test.ts` the suites "repairing a turret" and "what the clients are told about a turret".
- 33 breaks put in on purpose were tried in a scratch copy. Two got through: one changes nothing that can be seen (a second check covers it), the other was the hand-over of the line about a sale in `ClientAPI`, which is a single condition now.
  No test covers that line in `ClientAPI` itself, only what `TurretLabel.draw()` answers.
- Last run: `npm test` 4458 passed, `npm run typecheck` zero errors, ESLint clean on Hellwave and id1's client.

### Verification

Headless Chromium with software GL, `hw_doom`, up to 1920x1080, health and places staged from the page. The first pass found the faint smoke, the huge flames, and a label that was gone as soon as the player looked down at the turret;
all three are changed and were looked at again.

- Smoke: none at 100 and 80%, a little at 70%, plain to see at 40 and 10%, from 90 and from 340 units. Behind it the gun, the label and a monster can still be seen (the monster was checked with the darker picture before the last change).
- Flames sit on the base, the gun stays visible. They are gone after a repair, a sale and the end of a wreck, nothing is left floating.
- Label: green to red, fading and smaller with distance, none beyond 256 units, behind a wall, for a wreck or with a menu open; on the screen down to 60 degrees; two turrets side by side; `Turret` without a builder. The line about a sale is below the bar.
- A hit with the axe: 25 health for Q125, sparks, no blood. "This turret needs no repair" does not repeat with every hit.
- Eight burning turrets: 9.4 frames a second against 10.1 for sound ones, 72 puffs that do not get more, no errors. This was with the puffs a sixth smaller than now.

**Not checked:** a real GPU, how smoke and flames look in motion at a normal frame rate, the name of a real teammate on a label, the sound of a repair.

### Docs

Hellwave's `README.md` ("Turrets": repairs, how it is doing) and `docs/turrets.md` ("Repairs, smoke and the label"), the credits in `data/hellwave/README.md`.

### Left open

- **In a very dark place the smoke cannot be seen**, because the map lights it. The flames and the label can.
- The size of a label is in pixels, like the names of players: small at 1920x1080, large in a small window.
- For the developer to judge by playing: whether 25 health for Q125 a hit feels right, and whether the smoke is thick enough at 70%.

## Polish after the test run (2026-12-25)

### Shipped

The first and the last in `source/game/hellwave/entity/Turret.ts`. Committed together with Phases 3 and 4. id1, the engine and `data/hellwave` are unchanged by this.

- **Players damage turrets** (decision 28): `TurretDamageHandler` holds back only the hits of other turrets and of the axe.
- **`prop_smoke`** (decision 30): `SmokeEntity` in `entity/Props.ts` and the new `client/entity/Smoke.ts`, which has the smoke that was in `client/entity/Turret.ts`. A turret uses it as before. Keys `rate`, `alpha`, `speed`, the flag `START_OFF`, and a trigger switches it. The entity has the picture of a puff as its model, with `EF_NODRAW`: the engine sends no entity without a model (`ServerArea.linkEdict` finds no leaves for it), which only the browser check showed.
- **The gun turns smoothly** (decision 29). It jumped by up to 18 degrees ten times a second: a client moves an entity evenly only until its next think, and the gun had none, because its base does the thinking. `TurretGunEntity.point()` schedules one that does nothing.

### Tests

- New `test/client/entity/smoke.test.ts` (7 tests). 3 new tests in `test/hellwave-turret.test.ts`, 2 changed. For the turret, 6 breaks put in on purpose were tried in a scratch copy, five are caught and one (the axe repairs and hurts) sends an existing test into an endless loop.
- Last run: 700 game tests and 3768 engine tests passed, `npm run typecheck` zero errors, ESLint clean on Hellwave and id1's client.

### Verification

Headless Chromium with software GL, `hw_doom`, the server in the page:

- The gun: `lerpEndTime` is set 0.098 seconds ahead at each step of 18 degrees. With game time slowed down to what 60 and 144 frames a second would be, 82 of 85 and 187 of 205 frames show an angle in between, with 3 and 1.3 degrees a frame at the most and no jump.
- Four shells of the shotgun take a turret from 500 to 404, more destroy it, with both messages and the wreck. The axe still repairs for Q125 a hit. No page errors or failed asserts.
- `prop_smoke`, written into the entity text of `hw_doom` as a map would have it: it is on the client by itself, rises 42 units at a speed of 24 and 104 at 60, `START_OFF` and switching work, the hidden model is not seen.

**Not checked:** how dense `prop_smoke` looks at a normal frame rate (the default was faint in front of a bright wall at 4 frames a second, where there are fewer puffs); how the turning looks on a real GPU, with the server in its worker or over a network, where the updates come unevenly; pitch.

### Docs

`README.md` ("Turrets" and the new "For mappers") and `docs/turrets.md` in Hellwave.

### Left open

- What is seen of the gun is up to 0.1 seconds behind where it is on the server, as for every entity. So the first nail after a turn can leave while the gun is still on its last step.
- For the developer to judge by playing: whether a stray rocket of the builder does too much to a turret of 500 health.

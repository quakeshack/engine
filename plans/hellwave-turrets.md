# Hellwave turrets: hold a key to see where it goes, let go to build a nail turret for Q5000

## Status

Plan written 2026-12-24, preview (G), repairs, smoke and the label (H) added the same day. Nothing is implemented.

- **Next:** Phase 1 (the turret plays, with a stand-in model), in a fresh session. No open questions.
- **Branch:** `hellwave-turrets`, in `source/game/hellwave`, in `source/game/id1` (one small change, B) and, for the key and the model, in `data/hellwave`.
  The engine needs no change; this file is the only thing in its repo
  (committed on `hellwave-buy-menu-grid`, the branch that was checked out). The `hellwave-turrets` branches are not created yet.
- **Start from** the branches [hellwave-buy-menu-grid.md](hellwave-buy-menu-grid.md) was merged into. It is done and committed, but not merged (2026-12-24), and changed
  `entity/Player.ts` and `client/HUD.ts` too. If it is still not merged, start from its branch `hellwave-buy-menu-grid` (engine and Hellwave), and for id1 from `release-checks`, which goes with it.
  `data/hellwave` starts from `main`; it has uncommitted changes of the developer's (maps, `server.cfg`) that stay out of the commits.
- [hellwave-kill-streaks.md](hellwave-kill-streaks.md) changes the same `game.monster.killed` listener. Either can go first, see F.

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

1. **The turret plays:** A to D and F, and the change in id1, with tests. Floating stand-in model, sounds, messages. `x` is bound to `impulse 21` and builds at once. This is the version to find out
   whether turrets are fun, before any time goes into the preview and the model.
2. **The preview:** G, with the stand-in model as the ghost: half transparent when the place is good, barely visible when not. The key becomes `+hw_turret`.
3. **The turret looks right:** E, after the developer has seen pictures of the model. The colored ghosts, the client handler for the flash, browser check.
4. **Repairs, smoke and the label:** H. Needs only Phase 1 from the others, so it can move forward if turrets turn out to die too fast.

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

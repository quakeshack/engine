# Hellwave's buy menu becomes a 3x3 grid of item cards

## Status

All three phases are done: the engine (models in menus, arrow keys in grids, 2026-12-23), the purchase rules and the queue (2026-12-24) and the
grid (2026-12-24). See "What actually shipped" for each.

- **Next:** the pull requests, one per repo, once the developer says so. Before that a live test with a real mouse and a real GPU (see "Left
  open" of Phase 3).
- **Branch:** `hellwave-buy-menu-grid`, in the engine and in `source/game/hellwave` (from `dev/2.0`). In the engine it
  starts from `release-checks` (79c7b38c), not from `dev/2.0`: the developer had the pending fixes of the browser checks committed there
  first. `release-checks` was three commits ahead of `dev/2.0`, so it has to land there before this branch, or with it.
- All phases are committed, not pushed: Phase 1 on the engine's branch, Phases 2 and 3 on Hellwave's (this plan on the engine's).
- **Open:** everything under "Left open" of Phase 3, which repeats what is still open from the earlier phases.

## Context

The buy menu ([BuyMenu.ts](../source/game/hellwave/client/menu/BuyMenu.ts)) is a list of nine text rows, `[5] Q3000 - Super
Nailgun`, over the blurred game. It works (mouse, keys 1 to 9, arrows, feedback line), but every item looks the same, and it
does not say how much ammo a purchase brings or whether the player already has the weapon.

What is already there and stays:

- The page `hellwave_buy` on the menu stack, opened by `hw_buymenu`, closed by the server's `buyzone` field, purchases as
  impulses 111 to 119. History: [hellwave-buy-menu-mouse.md](hellwave-buy-menu-mouse.md).
- The menu space of 640x360 (`MenuCommon.getViewport()`), `MenuCommon.drawHoverBorder()`, and the pattern for cards with a
  layout of their own (`draw` and `hitTest`) in [NewGameMenu.ts](../source/game/hellwave/client/menu/NewGameMenu.ts).
- `LoadSprite` and `DrawSprite` with a named `region`, `scale`, `tint` and `alpha`: one icon sheet covers the normal and the
  dimmed cards. There is no way to draw a 3D model in a menu yet, see A.

`M.Draw()` puts 80% black over the scene and the HUD before the page is drawn, so the HUD below hardly shows. The page has to
show the balance itself, as it does today.

### Purchase rules that do not hold

Found while reading `buyMenuItems` and `_buyMenuPurchase()` in [Player.ts](../source/game/hellwave/entity/Player.ts). Read from
the code, not reproduced in the game:

- The Super Shotgun is refused when the player has 500 shells, also if they do not own it.
- Nailguns, launchers, the Thunderbolt and the Megahealth have no `available()`. A player with full ammo or 250 health pays and
  gets nothing.

The grid needs a correct "full" state, so it needs these rules right.

### Fast keys can lose a purchase

A player who knows the menu types `B 1 2 2 5 9`. Also read from the code, not reproduced:

- A purchase is an impulse, and there is room for one. The client keeps one per frame (`ClientInput.impulse`), the server one per
  player (`Server.#takeClientCommand` overwrites `entity.impulse`).
- The game reads it in `_weaponFrame()`, which does nothing while `attack_finished` is ahead: up to 0.8 seconds after a shot.
- So two keys within one server tick (50 ms by default), after a network hiccup, or right after shooting can turn into one
  purchase, without a message.

The server answers every purchase it handles, accepted or refused, with one `BUY_MESSAGE`.

## Draft

![Mid game: two weapons owned, armor full, launchers too expensive](hellwave-buy-menu-grid/mockup-mid-game.jpg)

- Second state: [mockup-late-game.jpg](hellwave-buy-menu-grid/mockup-late-game.jpg).
- Interactive version (private to the developer): https://claude.ai/artifact/7UAmb3VtjHfeo17dXvucCD
- The draft uses only what the engine can draw: filled rectangles, the console font at scale 1 and 2 with a color, the header
  font, and the icon sheet. It uses LibreQuake's console font; with other base data the letters look different.

## Goals

- Nine cards in a 3x3 grid, in the order of the keys 1 to 9: picture, name, price.
- A card shows at a glance whether the item can be bought, is too expensive, is full, or is owned already.
- One line below the grid says what the selected item brings.
- Mouse, 1 to 9, Enter and all four arrow keys work.
- `B 1 2 2 5 9 B`, typed as fast as anyone can, buys exactly those five things and closes the menu.
- The cards show the real item models, and the selected one turns.
- Any game can draw a model in a menu or HUD, and any grid gets arrow keys in two dimensions.
- The menu and the server agree on what can be bought, and nobody pays for nothing.

## Non-goals (this pass)

- Prices, ammo amounts and the choice of items. One observation for a balance pass: rockets can only be bought with a
  launcher, five for Q5000.
- More than nine items, categories, pages, selling, buying for others.
- Scenes of several models, animation controls or a player preview for the profile page. `DrawModel` makes that possible later.

## Design

### A. Models on the screen (engine)

`ClientEngineAPI.DrawModel(x, y, width, height, model, options)` draws a model into a rectangle of the screen, in screen pixels like
`DrawPic`. Options: `skin`, `frame`, `angles`, `brightness`. Quake 2 does the same for the player in its setup menu
(`RDF_NOWORLDMODEL`, `client/menu.c`): a small view of its own, without a world.

What shipped differs in a few points, see "What actually shipped in Phase 1".

- A new class `ModelPreview` in `renderer/scene/`. It owns one `ClientEdict` that is in no entity list, sets the rectangle as viewport and
  scissor, clears the depth there and calls the model's own renderer. It draws straight to the screen, which has depth and
  antialiasing already, so there is no render target and no copy.
- The camera is set from the model's bounds, so that the whole model fits at every angle.
- The world must not leak in. `EnvProbeBaker` is the precedent for a pass with a view of its own (`#save`, `#restore`, `FrameUniformOverrides`):
  fog, shadows and point lights off through `FrameUniforms.Upload`; a fixed light instead of the map's in
  `EntityLighting.CalculateLightValues`; no reflection probes in `EnvProbes.bindEntity`.
- **One upload per frame.** `FrameUniforms.Upload` writes to every shader program, so it must not run per model. All previews of a frame
  share one camera and one aspect ratio, and the first one uploads.
- The 2D drawing before a model is flushed first, and the camera and GL state are put back after the last.
- Nothing has to be loaded: Hellwave already precaches all nine models for every client (`_precacheResources()`), and
  `engine.FindModel(name)` finds them.

Cost at runtime, counted and not measured: nine draws and about 2,400 triangles for the eight alias models of LibreQuake, plus the
Megahealth box, on about 18% of the pixels at 1920x1080, only while the menu is open. Phase 1 measures it with `r_speeds`.

**Main risk:** the Megahealth is a brush model (`maps/b_bh100.bsp`), and that renderer leans on lightmaps and the world more than the
others. If it does not come out right, that one card uses a picture.

**Fallback for everything:** [render-icons.py](hellwave-buy-menu-grid/render-icons.py) renders an icon sheet from the same models (it made the
draft's pictures), to be drawn with `LoadSprite` and `DrawSprite`. The cards stay the same.

### B. The catalog and the rules (`entity/Player.ts`)

What shipped does more than this, see "What actually shipped in Phase 2".

- `BuyMenuItem` gets `model` and `skin` for the card (the heavy armor is skin 2) and `grants` (the text of the detail line, such as `230 nails`).
  "Shotgun / 20 shells" becomes "Shotgun"; the shells move to `grants`.
- What a purchase brings in total, the picked up weapon plus the backpack: 200 armor, 20 shells, 55 shells, 130 nails, 230 nails,
  5 rockets, 5 rockets, 315 cells, 100 health.
- One rule for `available()`: a weapon can be bought if it is not owned or its ammo is below the limit; armor below 200; the
  Megahealth below 250 health. `BuyMenuAvailabilityContext` grows by `items`, `health` and the other three ammo counts. All of
  them are in `clientdata` already, so nothing changes on the wire.
- The server's refusal says `you can't carry more <item>` instead of `you already have <item>`.

### C. Purchases in order (`client/menu/PurchaseQueue.ts`)

- Keys, Enter and clicks put the purchase into a queue. The first is sent at once, the next when the `BUY_MESSAGE` of the one before
  has arrived, or after one second without an answer. No purchase can overwrite another, and neither the engine nor the
  network protocol changes.
- The queue goes on when the menu is closed, so `B` right after the last key loses nothing. Leaving the buy zone, a new map and
  `dispose()` empty it.
- A key is ignored only if the card is already full or too expensive. Whether the money still suffices after the purchases ahead of it
  is up to the server.
- `B` closes the menu: the page compares the key with `GetKeyForBinding('hw_buymenu')`, so a rebound key works too.

### D. The page (`client/menu/BuyMenu.ts`)

- `page.items` holds only the nine `Action`s. Balance, time, detail line and cards are drawn by the page's own layout, with
  `hitTest` for the cards. The gaps between cards hit nothing.
- The card's state is worked out in one place, in this order: full, too expensive, can be bought. "Owned" is separate, from
  `clientdata.items`.
- Positions in the 640x360 space, taken from the draft:

| Part | Position |
| - | - |
| Cards | 148x88, gap 8, first one at 90, 38 |
| Title `BUY` (header font), time left (centered), balance (right edge of the grid) | y 14, text scale 2 |
| Key number, `OWNED` | 5 from the card's top left and top right corner |
| Model | 105.6x44, centered, y + 14 |
| Name (scale 1), price or `FULL` (scale 2) | centered, y + 60 and y + 70 |
| Detail line, replaced by purchase feedback for 3 seconds | centered, y 328 |

| State | Look |
| - | - |
| Can be bought | full colors |
| Too expensive | model at 45% brightness, gray name, red price; the detail line says how much is missing |
| Full | model at 45% brightness, gray name, gray `FULL` instead of the price |
| Selected | lighter card, the hover border, and the model turns slowly |

- The time left is `stats.phase_ending_time`, which the HUD draws during the quiet phase. `HellwaveHUD` gets a method for it.
- The page refreshes while open when `items`, `health`, `armorvalue`, an ammo count or the money changes, not only the money.
- All other models stand still at the angle of the draft. The draft's yaw and pitch are `angles: [pitch, 90 + yaw, 0]` for `DrawModel`: armor
  (yaw 70, pitch 14), grenade launcher (28, 18), Thunderbolt (35, 24), Megahealth (45, 24), the other weapons (33, 20). A model that is not loaded leaves its place empty; name and price are there.

### E. Arrow keys in two dimensions (engine, `client/menu/MenuPage.ts`)

`MenuPage` only knows up and down, one item at a time. `MenuLayout` gets an optional method
`navigate(items, focusedIndex, key): number | null`. `MenuPage` asks it first for the four arrow keys, moves the cursor and
plays the usual sound; a layout without the method behaves as today. `GridLayout` implements it (wrapping within the row or
column, skipping what cannot be focused), and the buy menu's layout uses it too.

## Phasing

1. **Engine (done):** A and E, with tests. The riskiest part comes first; if A fails, the plan goes on with the icon sheet.
2. **Hellwave, rules and keys (done):** B and C. The old list keeps working, with correct rules and a queue.
3. **Hellwave, the grid (done):** D, on top of both.

## Documentation

- Phase 1: [docs/menu-system.md](../docs/menu-system.md), `DrawModel` and `navigate`. Its section "Non-modal panels" still describes the buy
  menu as a HUD overlay of `HUD.ts`, which it has not been since July: replace the example. The feature list in `README.md`. JSDoc on
  `DrawModel`, `ModelPreview` and `MenuLayout.navigate`.
- Phase 2: JSDoc on `BuyMenuItem` and `BuyMenuAvailabilityContext`; Hellwave's `docs/events.md`: every purchase is answered with exactly one
  `BUY_MESSAGE`, which the queue now relies on.
- Phase 3: the buy menu in Hellwave's `README.md`.

## Testing

- Phase 1, `test/renderer` and `test/client/menu-page.test.ts`: the camera fits a model at every angle; two previews in a frame upload the frame's
  uniforms once; the camera is as before afterwards; `navigate` on `GridLayout` (wrap, last row not full, items that cannot be
  focused) and a layout without it.
- Phase 1, browser: a test page with all nine models at 1280x720 and 1920x1080, next to a scene with fog, shadows and probes, to see that
  the world looks the same with the page open and after it. `r_speeds` with and without the page. One short run at a time.
- Phase 2, `hellwave-player.test.ts`: the Super Shotgun can be bought with 500 shells when it is not owned; every item is refused, with the
  money untouched, when the player is full; `grants` matches what a purchase really adds, for all nine items; every purchase gets
  exactly one `BUY_MESSAGE`.
- Phase 2, `buy-menu.test.ts`: keys `1 2 2 5 9` in one frame send five impulses in order, each after the answer to the one before; closing the
  menu keeps the queue; a missing answer does not block it; leaving the zone empties it; the bound key closes the menu.
- Phase 3, `buy-menu.test.ts`: replace the tests of row labels and row positions with card states (full before too expensive), hit tests on
  cards and gaps, and a refresh when ammo changes while the page is open.
- Phase 3, browser (`browser-ui-verification`): `hw_doom`, open the menu in the buy zone, compare with the draft at both sizes and in a window that
  is not 16:9 (console text snaps to whole pixel sizes: do the names stay inside the cards?), buy by key and by click, type
  `1 2 2 5 9` with 20 ms between keys and right after a shot.
- Hover and click with real pointer lock need a live test by the developer.

## Decisions

Developer, 2026-12-23, after seeing the draft:

1. **The look** is approved as drafted. The keys stay, and a practiced player must be able to type `B 1 2 2 5 9` and be done.
2. **Models instead of pictures.** The developer asked what live 3D would cost: 2.0.0 has no fixed scope, and features may be added as long
   as they are not insanely complicated. The reading above says it is one phase, so the plan includes it, with the pictures as
   fallback.
3. **The purchase rules are fixed** in this plan.
4. **Arrow keys go into the engine**, for all future games.
5. **The branch starts from `release-checks`**, after its pending fixes were committed there (asked when Phase 1 started).

## Results

### What actually shipped in Phase 1 (2026-12-23)

**Shipped** (committed on the engine's branch; nothing changed in Hellwave):

- `ClientEngineAPI.DrawModel(x, y, width, height, model, { skin, frame, angles, brightness })` and `ModelPreview`
  (`source/engine/client/renderer/scene/ModelPreview.ts`). `DrawModelOptions` is re-exported from `GameInterfaces.ts`.
- `ModelPreview.drawing` keeps the map out: a fixed light in `EntityLighting.CalculateLightValues`, no probes in `EnvProbes.bind` and `bindEntity`, no
  dynamic lights in `BrushModelRenderer`. Fog, shadows and point lights are off through `FrameUniforms.Upload`.
- `BaseModel.getVisualBounds()`, for `AliasModel` the box around the vertices of all poses.
- `MenuLayout.navigate` (optional), asked by `MenuPage` for the arrow keys, implemented by `GridLayout`.

**Deviations** from A:

- **One upload for any shape.** The viewport is a square around the rectangle and the scissor cuts the rectangle out, so all previews share the
  camera and the aspect ratio even if their rectangles differ. A model is moved to the distance at which it fits.
- **An entity per preview of a frame**, not one for all: the pose of a skeletal model is kept per entity, so a second figure would have shown the
  pose of the first.
- **`brightness` scales the finished colors** (blending), not the light: what glows (the crosses of the Megahealth) would have stayed bright on a
  dimmed card.
- **`angles` are those of a turntable**: yaw first, then the pitch tips the model toward the viewer. The size does not depend on the yaw, so
  the selected card's model does not pulse while it turns.
- **`getVisualBounds()` was not planned.** The `.mdl` files of LibreQuake's weapons and armor claim a box down to z 0, with the geometry from 10 to 27 up:
  fitted to `mins`/`maxs` the weapons came out half as large and off center. `mins`/`maxs` stay as they are, collision uses them.
- `SkeletalPoses.beginFrame()` moved from `R.RenderView` to `ScreenFrame`, so that poses do not pile up in a menu without a 3D view.

**Tests:** new `test/renderer/model-preview.test.ts`; additions to `menu-page`, `screen-frame`, `env-probes` and `alias-model`. `npm test` 4309 of 4309,
`npm run typecheck` 0 errors, ESLint clean on the changed files.

**Verification** (headless Chromium, software GL, `hw_doom`):

- All nine models and a skeletal one in two poses, at 1280x720 and 1920x1080: whole, centered, in their rectangles, the dimmed ones evenly darker.
- The world after the page differs from before no more than two pictures without a page do (lights and items animate). In thick
  orange fog the models stay clear and the world is as before. No violations of `Frame`, no new console errors.
- In a real menu page with a `GridLayout`, by key presses: wrapping, an incomplete last row, an item that cannot be focused; afterwards the game view, the
  main menu and a slider of the options are normal.
- The browser found a bug the unit tests had not: a map draws a scoped view of a model, which has no `#private` members. Fixed, tested, and noted in
  the JSDoc of `BaseModel.createScopedView`.

**Docs:** `docs/menu-system.md` ("Models in a page", `navigate`, a neutral example for non-modal panels), `docs/game-module-contract.md`, `README.md`, JSDoc.

**Left open:**

- **Time on a real GPU.** `r_speeds` was not measured: software GL says nothing about it, and runs on the real GPU need the developer's go-ahead. What
  is known: nine models took 0.3 to 0.5 ms of JavaScript per frame. In the game `r_speeds 2` shows them as `model previews`; Phase 3 has the
  real menu to look at.
- Hover and click with a real mouse, as for every menu, need a live test (Phase 3).
- Not from this work: the sky in the ceiling opening at the start of `hw_doom` is garbled (stripes and a black wedge) on software GL. A build of
  79c7b38c shows the same. Not checked on a real GPU.

### What actually shipped in Phase 2 (2026-12-24)

**Shipped** (all in `source/game/hellwave`, committed on its branch; nothing changed in the engine or in id1):

- `buyMenuItems` (`entity/Player.ts`): every item has `grants`, `model` and `available()`, the heavy armor `skin: 2`. One rule for the weapons
  (`weaponAvailability()`). `BuyMenuAvailabilityContext` has `items`, `health`, `armorvalue` and the four ammo counts; the HUD hands out its `clientdata`.
- The refusal says `you can't carry more <item>`.
- `PurchaseQueue` (`client/menu/PurchaseQueue.ts`), used by keys, Enter and clicks. `HellwaveBuyMenu.handleAnswer()` (was `showFeedback()`) sends the
  next purchase, `leaveBuyzone()` closes the menu and empties the queue, `dispose()` empties it.
- The key bound to `hw_buymenu` closes the menu, also with Shift held.

**Deviations** from B and C:

- **A bought item is handed over on the spot** (`entity.touch(this)` right after `SpawnEntity`, before the backpack). It used to lie on the floor until the
  next tick. Read from the code: another player next to the buyer could take an armor or a Megahealth somebody else had paid for, and a weapon
  stayed on the floor for good when the backpack had already filled the ammo (nailgun with 480 nails). The `owner` check in `applyBackpack()` was there for
  these items only and did not prevent it (it came after the ammo was added), so it is gone.
- **A purchase no longer waits for `attack_finished`.** `_weaponFrame()` handles it first. With the queue alone, holding the fire button of a nailgun would have
  held up the answer for as long as it fires, and after the second's wait the next purchase would have overwritten it. Other impulses wait as before.
- **The second without an answer counts in the server's time** (`Time.game`), which stands still while nothing arrives.
- **`hw_buymenu` closes an open menu too.** Keys that are no text (F1) run their command in a menu instead of reaching the page.
- **The list refreshes on `items`, `health`, armor and ammo already**, planned for Phase 3: with the new rules, rows would have been wrong without it.
- The rows show `grants` in parentheses, so that the "20 shells" which left the shotgun's name are still to be seen.

**Tests:** `hellwave-player.test.ts` buys with the game's real item entities: `grants` against what a purchase adds for all nine items, a full player pays nothing,
unowned weapons with full ammo, the nailgun at 480 nails, exactly one message per purchase, a purchase during a shot. `buy-menu.test.ts`: order, clicks, closing,
missing answer, leaving the zone, end of the map, the closing key. `npm test` 4325 of 4325, `npm run typecheck` 0 errors, ESLint clean on Hellwave.

**Verification** (headless Chromium, software GL at about 2 frames per second, `hw_doom`, real key events, server in the page with `?serverthread`):

- `b 1 2 2 5 9 b` with everything after the first `b` in one frame: menu closed, armor 200, 40 shells, 230 nails, 200 health, exactly Q4500 spent, nothing on the
  floor. The same right after a shot, and `1 2 2 9` while firing the Super Nailgun.
- Full items are dimmed, their keys do nothing, and what was queued before is refused without taking money. The row of the Megahealth lights up again below 250 health
  (set on the server by hand). The Nailgun at 460 nails ends at 500 with nothing on the floor.
- Escape, `b` and Shift+B close the menu; weapon keys work with it closed. No console errors from the purchases.
- Not checked: the mouse (clicks, hover), the server in its worker, normal frame rates, a real network, a second player next to the buyer, and the wait for a
  missing answer (unit test only).

**Docs:** `BUY_MESSAGE` in Hellwave's `docs/events.md`, JSDoc on `BuyMenuItem`, `BuyMenuAvailabilityContext`, `_buyMenuPurchase()` and `PurchaseQueue`.

**Left open:**

- **A weapon key can still overwrite a purchase.** Weapon selection is an impulse too. After `B 5 B`, a weapon key that reaches the server in the same tick as a
  purchase on its way replaces it: nothing is bought or paid, there is no message, and the queue goes on after a second. Read from the code
  (`Server.#takeClientCommand`), not reproduced. The queue cannot resend, because a late answer would then mean buying twice. A fix belongs in the
  engine: keep the impulses of a tick in order instead of the last one only.
- If an answer takes longer than a second (a very slow connection), the queue goes on and takes it for the answer to the next purchase.

**For Phase 3:**

- Already there: `grants`, `model` and `skin` for the cards, and the refresh. `available()` and the price are the card's states.
- `#refreshActions()` puts "full" and "too expensive" into one `enabled`; the cards have to tell them apart. A disabled `Action` can still be selected
  (`focusable` is separate) and ignores Enter and clicks, so the detail line can say what is missing.
- The rows' `(grants)` go away with the list.
- In `buy-menu.test.ts`, `createBuyMenuHud()` has a `Key` stand-in (`bindings`), and `createShopping()` types keys and answers.

### What actually shipped in Phase 3 (2026-12-24)

**Shipped** (all in `source/game/hellwave`, committed on its branch; nothing changed in the engine or in id1):

- `BuyMenuCard` (`client/menu/BuyMenuCard.ts`): the state of an item (full, too expensive, buyable, decided in this order), owned, and the text of the detail line.
- `BuyMenuLayout` (`client/menu/BuyMenuLayout.ts`): draws the nine cards, `hitTest` without the gaps, arrow keys through the engine's `GridLayout`. The selected
  model turns 45 degrees per second, from its resting angle.
- `BuyMenu.ts`: the page's items are the nine `Action`s only. Title, time left, balance and the detail line (or the answer to a purchase, for 3 seconds) are drawn
  around the layout.
- **The card of a bought item flashes green** and fades out within 0.6 seconds (asked for by the developer after seeing the grid). `BUY_MESSAGE` carries the
  id of the bought item as its second argument, null for a refusal, so the client does not have to read it out of the message.
- `MenuCommon`: `drawText`, `drawCenteredText`, `measureText`, `drawTitle`. `HellwaveHUD.getQuietTimeLeft()`. `BuyMenuItem.weapon`, which "owned" needs, set
  together with `available` by `weaponRules()` (was `weaponAvailability()`).

**Deviations** from D:

- **The HUD leaves out its bottom line and its clock while the menu is open.** They shone through right behind the detail line.
- **The title is an `Action` that is on no page**: games get the header font only through one, `DrawBitmapString` is not part of their API.

**Tests:** `buy-menu.test.ts`: the tests of rows are replaced by card states and detail lines, refresh on ammo and money, dimmed and missing models, the turning model,
hit tests on cards and gaps, arrow keys, time left, the answer in place of the detail line, the HUD's lines, the flash. All tests pass (engine 3761, games 571, run as
`test:engine` and `test:game`), `npm run typecheck` 0 errors, ESLint clean on Hellwave.

**Verification** (headless Chromium, software GL at about 1 frame per second, `hw_doom`, server in the page with `?serverthread`):

- 1280x720, 1920x1080, 1024x768 and 900x1000: names inside their cards, all nine models whole and recognizable, texts centered within 3 pixels (1024x768 measured
  after a fix, 900x1000 not measured).
- All states, by selecting, buying and setting values on the server. Arrow keys wrap. Every item was bought by its key, the Heavy Armor also with Enter, the Shotgun also with a click.
- `1 2 2 5 9` with 20 ms between keys: five purchases in order, Q20000 to Q15500, also right after a shot. The answer goes away after 3 seconds.
- The flash, with the client's clock held (software GL is too slow to see it in motion): only on the bought card, on two at once, again for a second purchase, not
  for a refusal. It was checked at a peak of 0.75, where `OWNED` got lost, and then set to 0.5, close to a strength seen in the same run (0.52).
- The game view and HUD are normal after closing with `b` and Escape. No WebGL errors. `r_speeds 2` shows `model previews` with 9 calls.

**Docs:** "Buy menu" in Hellwave's `README.md`, `BUY_MESSAGE` in its `docs/events.md`, JSDoc.

**Left open:**

- **Time on a real GPU** (`r_speeds 2`, `model previews`): needs the developer's go-ahead.
- **Live test with a real mouse:** hover, and clicks with pointer lock. Also whether the 0.6 seconds of the flash feel right at a normal frame rate.
- **Keys typed before the menu has opened are lost.** `hw_buymenu` runs with the next frame, so a digit in the same frame as `b` still goes to the game and selects a
  weapon. Seen at 1 frame per second (`b 1 2 2 5 9` without a pause lost the first two); at 60 it takes less than 17 ms between `b` and the first digit.
- **Letters stand close together at some window sizes** (1024x768: 16 pixels wide, 12 apart) or are small and far apart (900x1000). `Draw.Char` rounds the size of a
  character to whole multiples, `Draw.String` does not round the distance. This is the engine's, and the same in every menu.
- **Pickup messages and chat** still show faintly behind the open menu, at 1024x768 behind the detail line.
- Dimmed weapons, the Thunderbolt most of all, are hard to make out on the dark cards at the drafted 45 %.
- From Phase 2: a weapon key can overwrite a purchase on its way (`Server.#takeClientCommand`), and an answer slower than a second is taken for the next one's.
- From Phase 1, not from this work: the garbled sky at the start of `hw_doom` on software GL.

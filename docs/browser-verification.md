# Browser Verification Technique

Testing a UI/frontend change end-to-end requires a real browser driving the live WebGL
client. No `chromium-cli` and no `playwright`/`puppeteer` project dependency exist in this
repo — this doc is the recipe for doing it anyway in a sandboxed dev environment, without
adding either as a permanent dependency.

## 1. Find a cached Chromium + Playwright

A real Chromium build is frequently already cached from a previous `npx playwright` install,
even with no project dependency:

```bash
ls ~/.cache/ms-playwright/ 2>/dev/null            # look for chromium-*
find ~/.npm/_npx -maxdepth 3 -iname playwright 2>/dev/null
```

If both exist, symlink the npx-cached package into a scratch `node_modules/` — Node's ESM
resolver ignores `NODE_PATH`, so a plain `import` only works via a real `node_modules/`
entry:

```bash
mkdir -p node_modules
ln -sfn ~/.npm/_npx/<hash>/node_modules/playwright node_modules/playwright
ln -sfn ~/.npm/_npx/<hash>/node_modules/playwright-core node_modules/playwright-core
```

Then a normal script works for both ESM and CJS:

```js
import { chromium } from 'playwright';

const browser = await chromium.launch({
  args: ['--no-sandbox', '--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'],
});
```

Without the GL args the canvas renders blank — `swiftshader` gives software WebGL that
actually rasterizes, so screenshots show real content.

If neither Chromium nor Playwright is cached, this technique doesn't apply in that
environment; say so explicitly rather than skipping verification silently.

## 2. Boot a scratch server without touching an already-running one

Check for an already-running dev server first — this repo's workflow often already has a
dedicated server and/or `vite build --watch` running from a previous session:

```bash
ps aux | grep -E 'dedicated|vite'
ss -ltnp
```

**Don't kill an existing process.** Instead build fresh output and launch a second instance
on a spare port:

```bash
npm run dedicated:build                          # one-shot, doesn't disturb a running node process
npm run build:production                         # fresh dist/browser/
node ./dist/dedicated/dedicated.mjs -game <mod> -port 3001 +exec server.cfg   # e.g. -game hellwave
```

A plain `+exec server.cfg` with no `-game` flag defaults to `id1` (`Def.ts`'s
`defaultGame`/`defaultBasedir`), not whichever mod you're testing — pass `-game <mod>`
explicitly. A mod that sits on another base game needs `-basedir` as well (`-basedir librequake -game hellwave`
for the Hellwave maps; with the default base `id1` the server cannot find the assets and the client fails with
`Couldn't load progs/...`), and the browser build has to be made with the matching
`VITE_GAME_DIR`/`VITE_BASE_DIR` (section 8). The dedicated server serves both the game socket and the static browser client
(`/qfs/*` via `Sys.ts`'s Express route) on that one port, so one process is enough.

The dedicated build writes its worker bundles to `dist/dedicated/workers/` whatever `--outDir` says, so a
scratch build with another `--outDir` still overwrites those (same sources, harmless), and its own server then
cannot find its navigation worker. For a client-only check you do not need a new server at all: the watch
build's `dist/browser/` is served by the dedicated server that is already running, and a server that runs in
the browser's own worker (the default, `?serverthread` opts out, see [server-worker.md](server-worker.md)) needs nothing from it.

A dedicated build from a scratch copy of the tree leaves `dist/` alone. Give that copy a real copy of the game directory the
server gets a configuration file in: through a symlinked `data/`, writing or deleting a file there does it in the repository.

If a `vite build --watch` process was already running, don't assume it picked up your
latest edit — check before trusting it:

```bash
find <source dir> -newer dist/browser/index.html
```

## 3. Point the client at the right mod

`?game=<mod>` in the URL maps to `-game <mod>` in the boot argv (`Sys.ts`'s query-string
parser, `decodedKey === 'game'` special case): e.g. `http://localhost:3001/?game=hellwave`.

## 4. Convert virtual menu-space coordinates to real click coordinates

Menu draw calls (`Menu.Print`, `#toScreenPosition`, etc.) live in a virtual 320×200 space,
transformed to real screen pixels via:

```
screenX = 2 * virtualX + VID.width  / 2 - 320
screenY = 2 * virtualY + VID.height / 2 - 200
```

With a Playwright viewport of 960×600 (`VID.width = 960`), that simplifies to
`screenX = 2*virtualX + 160`, `screenY = 2*virtualY + 100`. Use a page's known virtual-space
layout constants (row Y positions, button X/Y) to compute click coordinates instead of
guessing from a screenshot.

## 5. Reach a gated menu/HUD page without its full physical trigger

The page's composition root (`bootstrap/createBrowserClient.ts`) exposes `window.engine` in the browser (`Frame`, whose `records` and `violations` are the passes of the last frame in a development build, `CL`, `COM`, `Con`,
`ConsoleOverlay`, `Host`, `M`, `Key`, `Draw`, `SpriteAssets` (its `Load()` makes the playbacks `Draw.Sprite()` draws), `EnvProbes` and `EnvProbeAtlas` (the probes and the texture array that holds them: `EnvProbeAtlas.array.texture` can be attached with `framebufferTextureLayer` and read back with `readPixels`), etc.; `SV` is `null` unless the page runs with `?serverthread`, by default the server is in a worker and `CL.cls.serverController.state` is what the page knows of it). From a Playwright `page.evaluate()`:

```js
const { M, Key } = window.engine;
Key.destination = 3; // KeyDestination.menu — required, or the page becomes "active"
                      // (onEnter fires) but M.Draw() never renders it, since only
                      // ClientEngineAPI.Menu.Open() sets this before push()
M.menuStack.push('hellwave_buy'); // a menu page of the hellwave game, as an example;
                                  // M.menuStack.isShowing('hellwave_buy') to check
```

This opens/verifies any registered page's rendering, hover, click, and keyboard handling
live, and still exercises the real server round-trip for anything the page's actions send
(e.g. a buy-menu row click sends a real `impulse N` to the same-process listen-server game,
which validates it server-side) — without needing to physically navigate to the trigger.

`Cmd`/`Cvar` are not on `window.engine`, so `window.engine.Cmd.ExecuteString(...)` throws.
Drive console commands through real keyboard input instead — `` ` ``/`~` opens the
drop-down console by default:

```js
await page.keyboard.press('Backquote');
await page.keyboard.type('map dm6rmx', { delay: 15 });
await page.keyboard.press('Enter');
await page.keyboard.press('Backquote');
```

This round-trips through the real `Key`/`Con`/`Cbuf`/`Cmd` pipeline, so it works for map
loads and any cvar/console command (e.g. toggling `r_shadows`/`r_bloom`/`gl_msaa` live).
Two traps when scripting this: the console closes itself after commands like `map`/`load`, so a
fixed "press Backquote, type, press Enter, press Backquote" sequence drifts out of sync (the second
Backquote then opens it again and the next command's first Backquote closes it, so the text lands in
the game); check whether the drawer is open before and after each command instead (read `window.engine.ConsoleOverlay.isOpen`, or take a screenshot, or look at whether `window.engine.Con.text` grew). And the first
character typed right after the console opens can be swallowed, so wait about 700 ms after the
opening Backquote (`harness.mjs`' `createConsole` waits, checks the echo and retries with a leading space; it looks
for the echo only among the lines printed since it typed, so an earlier copy of the same command cannot pass for it).
A cvar the scripts set (`setCvar`, `applySetting` for the settings of a path, views or bench file) is read back
(`readCvar`: the command prints `"name" is "value"` with the next frame, not at once) and the run fails when it did
not take: a swallowed `r_envprobe_debug 0` once left the next "plain" view in a debug view. To start a single-player game without typing `map`, press Enter twice on the main
menu (Single Player, New Game). `window.engine.Con.text` holds the console lines, which is how to
read the output of a command such as `status`.

Screenshots plus zero console errors/warnings across a `page.on('console', ...)` capture is
a strong signal a rendering-pipeline change (texture binding, FBO attachment points, etc.)
didn't break anything a mocked-`gl` unit test wouldn't catch.

## 6. Known limitations

- Headless Chromium here never grants real Pointer Lock —
  `document.pointerLockElement` stays `null` even after a synthetic `page.mouse.click()`.
  Mouse-look/turning doesn't work; use the classic arrow-key `+left`/`+right` turn
  bindings instead when exploring movement.
- **This is a false-confidence trap, not just a missing feature.** Any bug tied to the
  pointer-lock/mousemove/hover pipeline (mouselook capture, cursor-follows-mouse,
  click-to-relock races, hover-highlight rendering) cannot be reproduced *or ruled out*
  with this harness — it will look like it "works" in an automated pass purely because the
  relevant code path never actually engages. Confirmed bitten twice: a pointer-lock/Escape
  race that only manifests with a genuinely engaged lock (root-caused by reading the async
  event interaction directly, confirmed via a unit test instead), and a hover-highlight fix
  that unit-tested correctly but didn't render live per user report, uncheckable further in
  this sandbox. For this whole class of bug, say explicitly that Playwright verification
  isn't possible here rather than reporting confidence from a passing automated pass — a
  live user test is the only real confirmation.
- Clicking the game canvas *during* active gameplay (not on a menu) can trigger a
  pointer-lock-related error path that cascades into a full `Sys.Quit()`/engine shutdown.
  Only click the canvas during menu screens, where clicks are expected.

## 7. Verifying master-server-backed realtime features without a real WebRTC peer

For session discovery (`/browser` WebSocket) or similar realtime push features, check for
an already-running `wrangler dev` (master-server repo, defaults to `localhost:8787`)
alongside the engine's dedicated server. Rather than driving two full clients through
WebRTC/ICE (slow, flaky in a sandbox), write a small synthetic Node script that connects
directly to `ws://localhost:8787/signaling` and sends:

```js
{ type: 'create-session', isPublic: true, serverInfo: { mod, map, hostname, currentPlayers, maxPlayers, settings } }
```

The master server registers a real public session from that alone — no peer connection
needed. `curl -s http://localhost:8787/list-servers` confirms registration. `serverInfo.mod`
must match the browser client's active `COM.game` (`id1` vs `hellwave`) or the client's own
mod-filtering will correctly hide it. Send `{ type: 'leave-session' }` (or let the process
die) to simulate the host leaving. With a Playwright page already sitting on the
session-list menu, toggling this synthetic host on/off and asserting the list updates with
no navigation/click in between is a fast, real end-to-end proof of a realtime push feature.

When two real clients are needed (what is sent over the data channels, a second player), two contexts of one headless
Chromium do connect over WebRTC, with software GL at 6 to 7 frames per second each. The host runs `sv_cheats 1`, `coop 1`,
`maxplayers 2` and `map <name>`; `window.engine.NET.GetListenAddress()` is what the guest passes to `connect`.
Chromium needs `--disable-features=WebRtcHideLocalIpsWithMdns`, and `--disable-renderer-backgrounding` with
`--disable-background-timer-throttling` keeps both pages running. A connection that loses packets:
[webrtc.md](webrtc.md#trying-out-a-bad-connection).

## 8. Comparing two builds (before/after screenshots)

A refactor that must not change a pixel (shader chunks are the example) is proven by rendering the same scene with
the build from `HEAD` and the build from the working tree.

- **Do not build into `dist/`.** A `vite build --watch` is usually running and rewrites it, so a scratch build there
  is clobbered half way through a capture. Build each side into its own folder:
  `VITE_GAME_DIR=<game> VITE_BASE_DIR=<base> npx vite build --mode production --outDir <scratch>/dist-after --emptyOutDir`,
  and for `HEAD` do the same from a copy of the tree with the changed files restored from `git show HEAD:<path>`.
- **Set `VITE_GAME_DIR` and `VITE_BASE_DIR` yourself.** The shell that runs the watch build may export them (it
  baked `hellwave`/`librequake` into the page and the dedicated server it started), and a build without them defaults
  to `id1`. A page built for one game against a server that serves the other reports `Could not spawn server`.
- **Serve each folder with a throwaway static server** that proxies `/qfs/*` to the running dedicated server, one
  port per side, and leave that server alone.
- **Freeze the scene:** `map <name>`, `god`, `impulse 9`, `pause`, then put dlights into
  `CL.state.clientEntities.dlights` (`radius`, `origin`, `color`, `die` far in the future) relative to the player's
  origin. `chase_active 1` (with `chase_back`, `chase_up`) shows the player model.
- **Expect noise and measure it.** The sky, turbulent (water, lava) surfaces and the HUD clock animate even while
  paused, and the idle pose of a model is whichever frame the pause hit. Capture the baseline twice, build a mask from
  where those captures differ (dilated by a few pixels), and compare before/after outside it. Report the masked
  pixel count next to the result. A model whose pose varies cannot be compared pixel by pixel across builds.
- Two captures of the same build 1.5 s apart differ only in the noise; if they differ elsewhere, the scene is not
  frozen yet.

### The capture scripts

`scripts/renderer-capture/` automates the recipe above for renderer work:

```bash
# one production build per side, never into dist/
npx vite build --mode production --outDir <scratch>/dist-before --emptyOutDir
# ... change or check out the other side, then
npx vite build --mode production --outDir <scratch>/dist-after --emptyOutDir

# capture each build at least twice (a dedicated server must be running, see section 2)
node scripts/renderer-capture/capture.mjs <scratch>/dist-before <scratch>/before-a 3101
node scripts/renderer-capture/capture.mjs <scratch>/dist-before <scratch>/before-b 3102
node scripts/renderer-capture/capture.mjs <scratch>/dist-after  <scratch>/after-a  3103
node scripts/renderer-capture/capture.mjs <scratch>/dist-after  <scratch>/after-b  3104

node scripts/renderer-capture/compare.mjs \
  --before <scratch>/before-a,<scratch>/before-b --after <scratch>/after-a,<scratch>/after-b
```

- `capture.mjs` loads the map the new-game menu path starts (`start`), pauses, pins the client clock and seeds the particle generator, and writes nine
  views: the spawn view, two dynamic lights with particles and a decal, the player model in chase view, bloom, fog,
  a camera under the largest sky face, above the largest liquid surface and inside it, and the spawn view again.
  It records the `r_speeds` lines of each view in `views.json`. A capture takes about 80 seconds; the page runs on
  software GL at 3 to 5 FPS, so it says nothing about frame time (section 9 does). With `CAPTURE_VIEWS` and
  `CAPTURE_DEBUG` (29 pictures with the hellwave game's `views/hw_doom-reflections.json`, as an example) that is half
  an hour; `CAPTURE_GPU=1` renders on the real GPU (`--use-angle=vulkan`) in about five minutes. The two kinds differ a
  little, so compare only captures of one kind (`views.json` names the renderer under `setup`), and run one GPU capture
  at a time (section 9). Measured on 2026-10-22 (the 80 seconds and the frame rate, on `id1`'s `start`) and on
  2026-12-15 (the half hour and the five minutes, on hellwave's `hw_doom`), hardware not recorded.
- `compare.mjs` needs at least two captures on one side. It measures how far two captures of one build are apart
  and flags a view only when even the closest before/after pair is further apart than that. A view that is
  flagged by a small margin is worth a third capture before it is worth a look. A broken sky or particle pass is
  flagged by a wide margin (tested by disabling both).
- **`r_speeds` is not a rendering check.** It counts brush and alias draws, not sky, particles, decals, coronas or
  post-processing. A build with sky and particles disabled has identical counts. The pixel comparison is what
  sees those.
- `CAPTURE_VIEWS=<file>` captures the views of a `views/*.json` file (`origin`, `angles`) after the fixed ones, as
  `10-<name>.png`, through the client-side camera override (brush entities near a far view may be missing, the same on
  both sides); `CAPTURE_DEBUG=1,5` captures each of them again with `r_envprobe_debug` at every value (and sets
  `sv_cheats 1`). `views/hw_doom-reflections.json`, an example for the hellwave game's map `hw_doom`, has floors,
  walls, metal, glass and a ceiling for the reflections; `capture.mjs` reads only its `views`, not its `settings`.
- Four environment variables of `capture.mjs` change the setup: `CAPTURE_MAP=<map>` loads that map with the `map`
  command (the default is the new-game menu path, which loads `start`), `CAPTURE_GAME=<mod>` makes the page run that
  mod (the build, the dedicated server and its `-basedir` have to match, see section 2; `motion.mjs` and
  `gpu-bench.mjs` read it too), `CAPTURE_MSAA=<samples>` sets `gl_msaa` and nudges the viewport by a pixel and back,
  and `CAPTURE_COMMANDS=<command>;<command>` enters console commands, separated by `;`, once the map is loaded and
  before any view is taken, after `sv_cheats 1` (a layer switched off for the whole capture, `r_planar_reflections 0`,
  to compare a build with one that lacks it). Every command is entered as it is, not read back. A build from before
  2026-10-13 takes a new sample count only when the size of the scene target changes; later builds take it up at the next frame, and the nudge does no harm there.
  `DEDICATED_PORT` points the file proxy at the right server. `views.json` records the map, `gl_msaa`, the sample
  count in effect and the number of fog volumes under `setup`, and for each view the passes of the frame and its
  violations (`frame`, `null` in a production build, which does not record: build with `--mode development` to
  check the frame as well, and a failing check also lands in `log`).
- The scripts reach into the engine through `window.engine` (see section 5). `installAdapter()` in
  `capture.mjs` names every member it uses, once. A change that moves a member updates that function and exposes
  the new home in `bootstrap/createBrowserClient.ts`; to capture the build from before such a move with the same
  script, give that one lookup a fallback to the old home (`engine.Camera ?? engine.R`) while the refactor lasts.
- What they do not cover: input and pointer lock (section 6), anything that needs another map, and a second
  renderer state such as a changed resolution. Underwater fog is only covered with `CAPTURE_WATERFOG=1` in the
  environment of `capture.mjs`: `start` has no `_qs_waterfog` volume, so the key is set on the worldspawn before the
  liquid views and the "inside the lava" view then shows the underwater fog effect.

### Camera paths and the flicker metric (`motion.mjs`)

A frozen view cannot show a reflection that pops or crawls while the camera moves. `motion.mjs` replays a camera
path and measures how much the picture flickers:

```bash
# the paths of paths/ are examples for the hellwave game's map hw_doom
CAPTURE_GAME=hellwave node scripts/renderer-capture/motion.mjs \
  <scratch>/dist-before <scratch>/motion-before scripts/renderer-capture/paths/ssr-walk.json
# MOTION_GPU=1 for the real GPU (one run at a time, see section 9), MOTION_MODES=paused, MOTION_SCALE=1,
# MOTION_UNITS=0.25 (overrides the path's unitsPerFrame), MOTION_VIEWPORT=1920x1080
```

- **Environment variables.** `CAPTURE_GAME` and `DEDICATED_PORT` as for `capture.mjs`. `MOTION_GPU=1` renders on the
  real GPU. `MOTION_MODES` is a comma-separated list of `paused` and `running` (both when left out).
  `MOTION_VIEWPORT=<width>x<height>` is the size of the page (default `960x600`); the frames are read back at that
  size divided by `MOTION_SCALE` (default 4), so a larger viewport costs readback time and memory as its area grows.
  `MOTION_UNITS` overrides the path's `unitsPerFrame`.
- **A path** (`paths/*.json`; `lamp-turn.json` and `ssr-walk.json` are examples for the hellwave game) names the map, a
  polyline of eye positions and angles (the numbers of the player's position in the game, as in the bench views), `unitsPerFrame` and `degreesPerFrame` (the fixed step per frame: a
  segment takes as many frames as its length or its turn needs, so a pure turn works too) and `warmupFrames` held at
  the first point and not measured, so the history of the effects settles. The path decides nothing about speed in
  real time: it is stepped per frame, however long a frame takes.
- **What runs.** Like `gpu-bench.mjs` the page runs its server in-thread and the player stands at the first point
  (noclip, god), so the server sends the entities around it. The camera is then set per frame inside
  `ScreenFrame.Prepare` (the probe baker moves the camera through the same call and has to keep its own), and the view
  model is carried rigidly with it, at the offset it had at the start, because a paused game does not recalculate it.
  The picture is read when the scene has been resolved to the screen, before the HUD, the pause plaque and the console,
  and tagged with the step it was prepared for, so a late frame can not be counted for the wrong step.
- **The matrix:** `r_ssr` on and off times `r_envprobe` on and off, each **paused** (client clock pinned, nothing moves
  but the camera) and **running** (lightstyles, probe re-bakes, sky and liquids move as well). The same layers switch
  in every run, so the difference between two runs says which layer flickers. `r_ssr` does nothing without
  `r_envprobe`, so "ssr on/off, probes off" are one picture twice: their difference (about 0.00 to 0.01) is the noise
  of the measurement itself.
- **The metric:** every frame is read back at quarter size (a 4 x 4 box filter; `MOTION_SCALE=1` reads full size) and
  turned into brightness (0 to 255). Per cell of an 8 x 6 grid the metric is the mean over the path, and over the
  cell's pixels, of |f(t+1) - 2 f(t) + f(t-1)|. A steady slide adds little to a second difference, a value that jumps
  for a frame adds a lot (`flicker.mjs`: a steady ramp scores 0, a pop of one frame scores in its own cell alone).
- **Where it looks: the grid mean, the lower half and two masks.** Beside the mean over the grid every run reports the
  mean over the lower half of the rows (where floors are) and the mean over two masks, made per frame from two runs of
  the same mode at the same step: the **probe mask** (pixels whose brightness `r_envprobe` on and off changes by more
  than 2 levels: since probes are the specular of every lightmapped surface, it covers most floors and walls, about 64%
  of `ssr-walk`) and the **SSR mask** (pixels `r_ssr` on and off changes, about 26%). Every run is measured in both, so
  `ssr minus no ssr` in the SSR mask is the flicker SSR adds where it acts. The masks of the first frame are written as
  `<mask>-mask-<mode>-first.png`. The frames of a mode are kept (in 16 bits) until its four runs are done.
- **Step size matters.** SSR's flicker is a crawl under sub-texel motion: on `ssr-walk` at full size it adds +0.118 (13%)
  in the SSR mask at `MOTION_UNITS=0.25`, but only +0.03 at 1 and 3 units a frame. Judge SSR
  at 0.25 and full size. When two builds change different pixels, their SSR masks differ and so do the means in them:
  compare the mean of the whole picture then.
- **Full size is slow.** Reading back 80 steps at 960 × 600 takes a bit over two minutes for the four settings of one mode,
  1920 × 1080 more than four (2026-12-28, Radeon 890M). Shorten the path for a larger size; about 30 steps gave the same picture.
- **Read the numbers as a difference.** Detail sliding past the camera (textures, edges) gives every run a floor,
  about 3 on average at quarter size on `ssr-walk`, with no layer involved. What a layer adds is the difference of
  two runs: the report prints it for SSR (`ssr minus no ssr`, per cell, in `motion.json` as `layers`); the probe
  layer is the difference between the "probes on" and "probes off" rows. Compare only runs of one kind (software GL
  and a GPU differ slightly, the same build on the same GPU repeats to about 0.01).
- **Output:** `motion.json` (per run: the cell grid, the peak per cell, the mean, the hottest cell, the worst frames with
  their positions, the score of every frame, how far the first frame is from the first run's) and per run a folder
  with the first frame, and for the worst three frames the frame and the picture of its second difference (8 times
  brightened), so a pop shows where it happened.
- **Limits:** the weapon follows the camera as one rigid body (angles are added, not composed), good for held angles and
  yaw turns; a quarter-size box filter averages away per-pixel crawl, so a layer whose flicker is fine-grained needs
  `MOTION_SCALE=1`; it measures brightness, not color; the HUD is not in the picture; the pointer-lock trap of
  section 6 does not apply (the camera is driven directly, no input is involved).

The numbers of this section were measured on 2026-12-14 with `paths/ssr-walk.json` on the hellwave game's `hw_doom`,
hardware not recorded.

## 9. Measuring GPU time (`gpu-bench.mjs`)

For a performance change: `scripts/renderer-capture/gpu-bench.mjs` runs a production build on the real GPU and
reports the GPU time of the scene (a timer query from the small view of screen-space
reflections, or from `PostProcess.begin` when there is none, to `PostProcess.end`), the copies and the screen-space
reflection passes per frame, at fixed views and under named settings. The mirrored views of planar reflections are
drawn before that; a second timer reports them (`+ … mirrored`). It needs what section 8 needs: `playwright` importable (section 1) and a dedicated
server running the same game.

```bash
npx vite build --mode production --outDir <scratch>/dist-before --emptyOutDir
CAPTURE_GAME=<mod> BENCH_MSAA=4,0 node scripts/renderer-capture/gpu-bench.mjs \
  <scratch>/dist-before scripts/renderer-capture/views/<bench>.json <scratch>/before
```

- The bench file names the map, the settings to compare (console commands) and the views. `views/hw_doom-glass.json`
  (the hellwave game's map `hw_doom`) is an example; a view is an `origin` and `angles`, the same numbers as the
  player's position in the game. Setting `sv_cheats 1`, `god`, `notarget` and `noclip` is the script's part.
- Every setting is measured `BENCH_ROUNDS` times (default 2) at every view. The table shows the range, which is the
  noise of that row: on an integrated GPU about 0.1 to 0.2 ms at MSAA 4, more at MSAA 0 (measured on 2026-10-31 on
  `views/hw_doom-glass.json`, the GPU's model not recorded). A smaller difference between two builds is not a result.
- `BENCH_VIEWPORT=3840x2160` measures at another size than 1920 × 1080 (with the samples `BENCH_MSAA` says:
  `gl_msaa_highres`, which lowers them for players above 2560 × 1440, is set to 0), `BENCH_FRAMES=60` takes fewer frames per sample
  (a frame at 4K is several times as long), and `BENCH_PROFILE=1` adds the table of `r_profile` for every setting and
  view to `results.json`, which says what pass a difference comes from. At 4K on an integrated GPU the answers of its
  timer queries come too late for that table: rows of 0 and a total of `gpu -` mean nothing was measured, and a total far
  from the scene time says the same (measured on 2026-12-27, Radeon 890M). Take the passes from a 1080p run there.
  The first setting of a view can come out far too low as well: list one twice and ignore the first, and compare each
  table's total with the scene time before trusting its rows.
- The timer answers dozens of frames late, so every frame carries the sample it was drawn for. The `s` count next to a
  time (screen-space reflection passes) tells whether a row shows the setting it is labeled with.
- **It runs the GPU flat out, so one run at a time.** A notebook heats up within minutes: `BENCH_MSAA=4` and the default
  rounds take about two (measured on 2026-10-31, hardware not recorded). Do not run two builds at once, and do not
  script screenshot sweeps on the real GPU (a sweep of 90 angles per view at 1080p with two builds running made a notebook unresponsive). A pixel comparison of a few
  fixed views does not need the GPU at all: leave out `--use-angle=vulkan`, as `capture.mjs` does unless
  `CAPTURE_GPU=1` (worth it for many views: a few minutes instead of half an hour, one capture at a time).
- It needs a real GPU and warns on software GL. `--use-angle=vulkan` is what gives headless Chromium the GPU here, and
  `EXT_disjoint_timer_query_webgl2` has to be available.
- The game is paused at every view, because a running game changes the scene being measured. Its screenshots are not
  frozen beyond that (pickups spin, lights flicker, sky and liquids animate), so comparing two runs pixel by pixel
  shows those too: read where the pixels differ, not only how many.
- It reports scene GPU time, not FPS: the page is capped near 60, and shadow maps and post-processing are outside the
  query. For the time of every pass in the running game, `r_speeds` and `r_bench` (`frame-profiling.md`); leave
  `r_speeds` off while this runs, two timer queries cannot run at once.
- **The player has to stand at the view.** A camera moved on the client alone (`camera_override` in `capture.mjs`)
  shows the map, but the server keeps sending the entities around the player, so brush entities near the view are
  missing without any error, and what they cost is not measured. The script therefore runs the server in the page
  (`?serverthread`) and moves the player's edict. It warns when no setting made a color copy or ran the screen-space
  reflection pass at a view.

## Reporting results

State plainly whether verification actually happened. If Chromium/Playwright aren't
available in the current environment, or the sandbox has no display/GL path that works,
say so explicitly rather than claiming the UI was verified when only unit tests ran.

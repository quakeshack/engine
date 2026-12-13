# Reflections rework: probes blended per pixel, SSR as a screen pass

## Status

Branch `reflections` (engine; id1 is not touched). Plan written 2026-12-14.
**Done: Phase R0 (measure first, committed f4e08b32), Phase R1 (cleanup, 2026-12-14, committed on `reflections`).**
**Next: Phase R2 (the probe atlas).** Before R3 and R5 lean on the numbers: the `ssr-walk` metric does not isolate SSR
(R0 "Left open" 1, unchanged by R1): R2 should start by giving `motion.mjs` a measure that sees the reflecting floor
(see R1 "Left open"). Supersedes `plans/reflections.md` from its Phase 15 on (its S, T, U and W);
that file stays as the history of Phases 0 to 14b and the source of the atlas design (its section S), which R2
carries over.
**Committed with this plan (2026-12-14):** `ssrWeightFade` in `include/ssr.glsl` (the hit's confidence fades in from
the march threshold instead of switching on at it; the developer confirmed it fixed the pop on the view model's
blade), its callers, `docs/reflections.md`, `docs/shader-chunks.md`, and its log in `plans/reflections.md` (Phase 14b).
**Hellwave materials:** `data/hellwave` is its own repository with the developer's uncommitted tuning keys in
`materials/doom.qsmat.json` and `test.qsmat.json`: never commit there, never revert them, change a value only with the
developer's go.
**GPU runs** (headless Chromium on the real GPU) heat the developer's notebook: approved for this plan without asking
each time (2026-12-14), but one at a time, no build, watch or test run next to one, and every browser process checked
gone by exact PID afterwards (never `pkill -f`).

## Context

### Where reflections stand

Phases 0 to 14b of `plans/reflections.md` built: material keys (`roughness`, `reflectivity`, `reflectmask`), probe
placement (`env_cubemap` or automatic, `EnvProbePlacement`), runtime baking into HDR cubes with distances in alpha
(`EnvProbeBaker`), GGX prefiltering, re-bakes on lightstyle changes with kept variants, distance-based parallax
correction, specular occlusion, the ambient cube, glints (parked, `r_envprobe_glints 0`), and SSR marched per fragment
through a half-resolution history of the last frame (`ReflectionHistory`, `include/ssr.glsl`), blended over frames
(`r_ssr_temporal`). The cube map is the specular of lightmapped surfaces (Phase 14). `docs/reflections.md` describes
all of it.

### Why a rework (2026-12-14)

The developer: the reflections pop and flicker while moving, on the floor, the walls and the view model; a week of
fixes treated one symptom at a time and the result felt worse. Two causes were found in the design, not in a bug:

1. **Probes are chosen per leaf.** Every leaf has a pair (primary, secondary) and a draw binds the pair of the leaf
   being walked. Quake lists a face in every leaf it borders, so a face is drawn once per listing leaf, at the same
   depth; `LESS` keeps the first copy, and the leafs are walked front to back from the camera. Measured offline on
   `hw_doom.bsp` (a scratch script that places and assigns probes as `EnvProbes.NewMap` does): 1910 of 11979 faces are
   listed by two or more leafs, 914 of them by leafs whose pairs differ (677 a different primary), 105 of them
   `FLAT_FLAT5_4`, the floor where a lamp's streak came and went. Giving each face one leaf's pair (the lowest that
   lists it) stopped the switching but picked arbitrary pairs; the developer found it worse, and it was reverted.
   Any choice per leaf or per face is a precomputed guess; a probe's influence belongs to a place, per pixel.
2. **SSR is a per-fragment swap between the probe and the last frame.** Each reflecting fragment decides on its own
   whether to march (a weight threshold), whether it hit (binary), how much to trust it (five factors, the roughness
   fade capping it at 0.26 on the Doom pack's floors), and reads a half-resolution picture of the last frame that
   itself crawls under sub-texel moves. A hard threshold caused the blade's pop (fixed with `ssrWeightFade`); the
   flicker of the history's read is not solved (Phase 14b's log: the confidence, the landing point and the mip level
   hold still, the color read flickers). The developer: "SSR definitely causes the flickers we can observe now,
   probably it should be more prominent."

### What holds up and stays

Baking and its schedule (`EnvProbeBaker`, `EnvProbeSchedule`, `EnvProbeVariantCache`), the GGX prefilter, placement
(`EnvProbePlacement.Automatic`, `FromEntities`, `ProjectionBox`, `GrowBoxes`), the distance-based parallax, specular
occlusion, the ambient cube, the material keys, Phase 14's "the cube map is the specular", glints (parked, kept).

### Constraints found in the code (2026-12-14)

- Every program that draws into the scene writes two outputs (`layout(location = 0/1)`: color, emissive);
  `PostProcess` attaches two color renderbuffers (MSAA) or textures and resolves both (`resolveMSAA`). WebGL2
  guarantees 4 draw buffers (`MAX_DRAW_BUFFERS` ≥ 4). A draw buffer enabled but not written by the shader is undefined.
- Texture units of the reflecting programs: 15 `tEnvProbe`, 16 `tEnvProbeB`, 17 `tReflectionHistory`
  (`ShaderPrograms.ts`); `brush` uses 16 material and shadow units before them.
- WebGL2 has no cube map arrays: blending more than two probes in one shader needs the probes in one 2D array (the
  atlas, `plans/reflections.md` section S).
- The view model is drawn with its own projection (`fov × 0.82`) and depth range 0 to 0.3 (`R.#beginViewModelPass`).
- `scripts/renderer-capture/` captures frozen views (`capture.mjs`, `compare.mjs`) and GPU time (`gpu-bench.mjs`); it
  has no camera paths and no measure of flicker. Phase 14b's flicker scripts were scratch and are gone.

### Decisions made with the developer (2026-12-14)

- **Rework, not patches:** keep baking, prefilter, parallax and re-bakes; replace how probes are selected and rebuild
  SSR. A fresh plan (this file); the old one is history.
- **Selection: per pixel, by influence boxes.** Each probe influences a box with a soft edge; a draw gets a short list
  of candidate probes and the shader weights them per pixel (the model of Unreal's reflection captures, Source 2).
- **SSR: prominent, as a screen pass on this frame.** The opaque pass writes its probe reflection and what the pass
  needs (normal, roughness, weight); after the opaque pass a march on this frame's depth, a temporal resolve of the
  reflection itself, and one composite. Liquids and glass keep a forward march.
- **Removed in the cleanup:** the leaf probe pairs and `r_envprobe_blend`; the SSR debug views `r_envprobe_debug` 6 to
  9; the global tuning cvars `r_envprobe_reflectivity` and `r_envprobe_roughness`. **Kept:** glints (parked).
- **Measure before fixing:** every phase that changes pixels is judged by the same camera paths and numbers (R0).

## Goals

- No reflection on any surface changes with where the camera is, except as the physics of a mirror says: no pops
  while moving, on world surfaces, brush entities, models and the view model.
- Probes blend smoothly across space; no seams at leaf borders, no face that switches probes.
- SSR is the main reflection where the screen has the answer, at every roughness a material uses, stable under motion;
  the probe fills what the screen cannot show.
- Every visual claim is backed by a measurement on a camera path or a frozen view, taken with the developer's go.

## Non-goals (this pass)

- Ray tracing, planar reflections, real-time probe re-rendering of moving things (monsters stay out of probes).
- A full G-buffer or a deferred renderer: the new targets carry only what the SSR pass needs.
- Changing the bake, the prefilter or the material format beyond what the phases name.
- Tuning materials before Phase R7.

## Design

### A. Measuring flicker (R0)

- **`scripts/renderer-capture/motion.mjs`** (new, beside `capture.mjs`, its harness and adapter): replays a **camera
  path** (a list of origins and angles, interpolated at a fixed step per frame) on a map, with the game paused and the
  client clock pinned, and with it not paused (lightstyles, probe swaps). Per frame it reads back the picture at
  quarter size.
- **Metric:** per region of the picture (a grid of 8 × 6 cells), the mean absolute second difference over time,
  |f(t+1) − 2f(t) + f(t−1)| (steady motion adds little, a pop adds a lot), with SSR on and off, probes on and off, so
  a number says which layer flickers. Output: a JSON of the numbers and the worst frames as PNGs.
- **Paths** in `scripts/renderer-capture/paths/` (new), on `hw_doom`:
  - **`ssr-walk` (the developer's, 2026-12-14, "shows quite well that flickery SSR reflection"):** a walk from
    origin (15.3, −144.9, 24.9) to (52.1, −213.4, 24.9), `v_angle` (5.3, 208.4, 0) held. The first path built and
    the main one every phase reports on.
  - The blade walk and the floor under the lamp column (2026-12-14 screenshots) and Phase 14b's turn at
    (−833.4, −1403.3, 24): positions confirmed with the developer; `ssr-walk` may already cover the first two.
- **Baseline:** the paths on the current tree, recorded in this plan's log, against which every later phase reports.

### B. Cleanup (R1)

- **SSR debug views 6 to 9:** `SSR_DEBUG_*`, `ssrDebugColor`, `ssrDebugHitPosition`, `ssrDebugLod` out of `ssr.glsl`;
  the cases out of `brush-shading.glsl` and `turbulent.frag`; `r_envprobe_debug`'s description.
- **Global tuning cvars:** `r_envprobe_reflectivity`, `r_envprobe_roughness` out of `RendererCvars.ts` and
  `MaterialBinder.#bindSurfaceParameters`; a material without the key does not reflect (as with the cvar at 0, its
  default). `renderer-init.test.ts`'s cvar order.
- The leaf pairs go in R3, where their replacement comes.

### C. The probe atlas (R2)

As `plans/reflections.md` section S, unchanged in substance: one `TEXTURE_2D_ARRAY` of octahedral maps (`RGBA16F`,
distance in alpha), one layer per probe, the probe data texture (`RGBA32F`, a row per probe: origin, max lod, box,
light, shown, ambient), `include/octahedral.glsl`, the filter writing a layer, kept bakes as 2D textures. The draws
still bind the pair through the slots (`uProbeSlots`); the picture stays but for the octahedral resampling. The
influence box (D) gets its place in the data row now (mins, maxs, blend margin) so R3 changes no layout.

### D. Influence boxes and per-pixel weights (R3)

- **The influence box** of a probe is its projection box (`GrowBoxes`, already in the data row) with a **blend
  margin** inside its faces (`r_envprobe_blend_distance`, 64 units): the weight is 1 deeper inside than the margin,
  falls to 0 at the faces (`smoothstep` of the distance to the nearest face over the margin, the product over axes).
- **Blending:** probes sorted smallest box first (the inner room's probe wins over the hall's); per pixel each probe
  takes `weight × remaining`, `remaining −= that`, until nothing remains or the list ends (Unreal's ordering). What
  remains goes to the **fallback**, the primary of the leaf (`AssignLeafs`' primary, kept), so no pixel is black where
  a probe is near.
- **Candidate lists** (at most `PROBE_LIST_SIZE` = 8): for every leaf, the probes whose influence box overlaps the leaf's
  bounds **and** that the leaf can see (PVS and the traces `AssignLeafs` already makes), smallest box first, then index;
  computed in `EnvProbes.NewMap`. A face listed by two leafs: both lists hold every probe whose box covers the face (the
  face lies in both leafs' bounds), so the per-pixel result is the same whichever copy is drawn, **as long as neither
  list overflows**: an overflow drops the same probes from both (same sort), counted in the `DPrint` line, and a test
  checks the invariant. Batches (liquids, glass) the union of their leafs; entities the list of their lighting point's
  leaf; brush entities their leaf. Uploaded as `uProbeList` (two `ivec4`), cached per program.
- **Shader** (`envprobe.glsl`): `sampleEnvProbe` loops over the list, skips a probe whose weight is under 0.004, reads
  its data row, parallax and atlas layer; occlusion, ambient and irradiance weighted the same way. Debug 2 shows the
  weights as probe colors.
- **Removed:** the secondary (`AssignLeafs`' second pass, `SECONDARY_MIN_CLEAR`), `bind(primary, secondary)`,
  `envProbeBlendWeight`, `r_envprobe_blend`, the `B` uniforms and `tEnvProbeB`. Glints take the sources of the list.
- **Leak through walls:** an influence box can reach past a wall into the next room; the visibility filter of the lists
  keeps a probe out of leafs that cannot see it. Measured on hw_doom with a script (below) before the shader work.
- **`scripts/measure-probe-influence.mts`** (dev tool, like `measure-bsp-memory.mts`): loads a BSP, places and assigns
  as `NewMap`, prints the list sizes, overflows, the faces whose listing leafs' lists differ in their covering probes
  (must be 0 without overflow), and the share of face area where only the fallback weighs.

### E. Scene targets for the SSR pass (R4)

- **Two more scene outputs** in the opaque pass: `reflection` (`RGBA16F`: the probe reflection already weighted by
  Fresnel × mask × strength × occlusion in RGB, the reflection weight in A) and `surface` (`RGBA8`: the normal
  octahedral-encoded in RG, roughness in B, A 1 where the pass may replace the probe). The opaque color is written
  **without** the reflection; the composite adds it back. Not-reflecting surfaces write zeros.
- **Programs:** the opaque world, brush entities and models write four outputs. The other scene passes (sky,
  transparent, particles, decals, coronas) keep two: the opaque pass enables four draw buffers and the rest two, or
  every scene program declares four (fork, R4).
- **MSAA:** the two targets are multisampled with the scene and resolved with it; a normal is not averaged, so
  `surface` is resolved by taking sample 0 (a `texelFetch` resolve pass) or rendered without MSAA (fork, R4).
- **Composite** (no SSR yet): `color += reflection.rgb` before the effects, so the picture is that of R3. Proven with a
  before/after pair of frozen views (identical but for rounding).

### F. The SSR pass (R5)

- **Hi-Z:** a min-depth mip chain of this frame's resolved linear depth (full resolution at level 0).
- **March** per pixel with `surface.a` > 0: reconstruct the position from depth, the normal from `surface`, march the
  reflected ray through the Hi-Z (screen-space, linear in depth, a thickness), **this frame's** lit color without
  reflections as the source (no feedback through the reflection); the view model's depth range is excluded.
- **Rough surfaces:** sample the reflected direction from the GGX lobe (importance sampled, a few rays at quarter or
  half resolution) instead of one ray and a blurrier mip, so a rough floor shows a blurred reflection of the screen,
  not none: confidence is no longer faded by roughness.
- **Temporal resolve** of the **reflection result**: reprojected by the reflected hit's depth (not the surface's),
  neighborhood-clamped, history weight 0.9; then a small spatial filter weighted by roughness.
- **Composite:** `color += mix(reflection.rgb, ssr × reflection.a, confidence)`; confidence fades at the screen edges,
  for rays toward the camera and on misses; nothing is a hard switch.
- **Debug:** `r_ssr_debug` 1 confidence, 2 the resolved SSR alone, 3 the march's hit points; the pass reads this
  frame's color before the composite, so no debug view reads itself.

### G. Liquids, glass and the old march (R6)

Liquids and glass are drawn after the opaque pass and keep a forward march, now through **this frame's** opaque color
and Hi-Z (both exist by then) instead of `ReflectionHistory`; with `ssrWeightFade` and no roughness cap. `ReflectionHistory`,
`r_ssr_temporal`, the opaque callers of `traceScreenSpaceReflection` and their thresholds go.

### H. Tuning (R7)

As `plans/reflections.md` section U: the developer at the browser, frozen views and the paths, material values set on
purpose, defaults with reasons, `gpu-bench` costs. Then the PR.

## Phasing

Each phase is one session, ends with tests, ESLint and typecheck green, its docs, its log, and a measurement on the
paths where pixels change (with the developer's go for each GPU run).

### Phase R0: measure first (done 2026-12-14)
A. `motion.mjs`, the paths, the baseline on the current tree (SSR on and off, probes on and off, paused and not).
No engine change. Ends with the baseline numbers in the log.

### Phase R1: cleanup (done 2026-12-14)
B. Pixels change only for a material without `reflectivity` while a global cvar was set.

### Phase R2: the probe atlas
C. The picture stays but for the resampling: frozen views before and after, `r_envprobe_debug 1` on a smooth ceiling
(the fold).

### Phase R3: influence boxes
D. The influence script first, then the lists, the shader loop, the removals. Measured: the floor path (the streak
holds), the blade path, debug 2 on a large floor (a gradient).

### Phase R4: scene targets and composite
E. No pixel changes: a before/after pair of frozen views. The cost of two more targets measured (`gpu-bench`, MSAA 4).

### Phase R5: the SSR pass
F. Opaque surfaces reflect the screen. Measured on all paths against R0's baseline and R3; `gpu-bench`.

### Phase R6: liquids, glass and removal of the old march
G. Measured on a pool and the glass views; the old history and its cvar gone.

### Phase R7: tuning
H. Ends with the PR offered.

## Documentation

- **R0:** `docs/browser-verification.md` section 8 (camera paths and the flicker metric: how to run `motion.mjs`, what
  the numbers mean).
- **R1:** `docs/reflections.md` (the debug paragraph, the removed cvars), `docs/qsmat-format.md` if it names
  `r_envprobe_reflectivity`.
- **R2:** `docs/reflections.md` (storage, memory, `r_envprobe_list`), `docs/shader-chunks.md` (`octahedral.glsl`).
- **R3:** `docs/reflections.md` ("Which probe a surface takes" and "Blending two probes" rewritten as "Influence
  boxes"; `r_envprobe_blend` → `r_envprobe_blend_distance`).
- **R4, R5:** `docs/reflections.md` ("Screen-space reflections" rewritten), `docs/shader-chunks.md`,
  `docs/frame-profiling.md` (the new `r_speeds 2` sections), `docs/console.md` conventions for `r_ssr_debug`.
- **R6:** `docs/reflections.md` (liquids and glass), `docs/refraction.md` if it names the history.
- **R7:** `docs/qsmat-format.md` ("Tuning reflections"), `README.md`'s reflections line.
- JSDoc on every changed public API (`EnvProbes`, `EnvProbeAtlas`, `PostProcess` targets) in its phase.

## Testing

- **R0:** none in `test/` (a dev tool); the baseline numbers are its proof.
- **R1:** `renderer-init.test.ts` (cvar order), `material-binder.test.ts` (no reflectivity without the key), glslang
  compile and link (`shader-library.test.ts`, `shader-programs.test.ts`).
- **R2:** as `plans/reflections.md` Testing's Phase 15 entry (octahedral round trip, data rows, variant swaps).
- **R3:** `env-probe-placement.test.ts` / a new `env-probe-influence.test.ts`: the weight falls from 1 to 0 over the
  margin; the smaller box first; the lists of two leafs that share a face cover the same probes (the invariant of D);
  overflow drops the same probes; a leaf that cannot see a probe does not list it. `env-probes.test.ts`: `uProbeList`
  written and cached.
- **R4:** `post-process*.test.ts` (four attachments, resolve of both new targets, the draw buffers per pass);
  `shader-programs.test.ts` (outputs).
- **R5, R6:** the pass order and the targets it reads and writes (`frame.test.ts` style, `Frame.beginPass`
  assertions); the temporal resolve's state (forgotten on resize and map change), as `reflection-history.test.ts` today.
- Browser: every phase from R2 on, frozen views and the paths, with the developer's go.

## Open questions

1. **R0:** whether the blade and lamp-streak screenshots need paths of their own beside `ssr-walk` (confirm on screen). Still open: only `ssr-walk` exists.
2. **R3:** the blend margin (64 units?) and whether `env_cubemap` gets a key for its own influence box (other engines:
   Source's `env_cubemap` has none; Unreal's capture has a box) — default: no key, the traced box.
3. **R4:** four draw buffers for the opaque pass only, or four outputs in every scene program; `surface` resolved by
   sample 0 or rendered without MSAA.
4. **R5:** rays per pixel and resolution of the march for rough surfaces, decided by the cost measured in R4 and R5.
5. **R3/R7:** whether `r_envprobe_max` rises to 128 (the old plan measured 32% of vertices without a visible probe at
   64, 11% at 128).

## Phase log

### What actually shipped in Phase R0 (2026-12-14)

**Shipped** (all uncommitted on branch `reflections`; no engine code touched, nothing under `source/game/hellwave` or
`data/hellwave`):

- `scripts/renderer-capture/motion.mjs`: replays a path at a fixed step per frame under `r_ssr` x `r_envprobe` (4 settings),
  paused with the client clock pinned and running; reads each frame back (quarter size by default), writes `motion.json`
  and per run the first frame and the worst three frames with their second-difference pictures. Adapter in
  `installMotion()` names `Camera`, `ScreenFrame.Prepare`, `PostProcess.resolve`, `CL.state`.
- `scripts/renderer-capture/flicker.mjs`: the metric (per cell of 8 x 6, mean |f(t+1) - 2f(t) + f(t-1)| of brightness), the
  PNG writer, difference pictures; pure Node.
- `scripts/renderer-capture/paths/ssr-walk.json`: the developer's walk (hw_doom, 15.3 -144.9 24.9 to 52.1 -213.4 24.9,
  angles 5.3 208.4 0 held), 1 unit per frame = 79 measured frames after 40 warm-up frames.
- `docs/browser-verification.md` section 8: "Camera paths and the flicker metric".

**Deviations from Design A:**

- The camera override applies only inside `ScreenFrame.Prepare` (the probe baker calls `Camera.UpdateViewVectors` too and
  would have its faces overwritten in a running game), and the view model is carried rigidly with the camera, because a
  paused game does not run `CalcRefdef`. capture.mjs has neither need.
- The picture is read in `PostProcess.resolve`, before HUD, pause plaque and console (my first version read at the end of
  the frame and counted the HUD clock and the PAUSE plaque).
- Added beyond the plan: `MOTION_SCALE` (1 reads full size; default stays quarter), `layers` in `motion.json` (SSR on minus
  off per cell), `MOTION_VIEWPORT`, `MOTION_MODES`. `r_ssr` has no effect without `r_envprobe` (`ReflectionHistory`), so
  "ssr on/off, probes off" is a free noise-floor check.
- Not built: the blade, lamp-column and Phase 14b turn paths (positions unconfirmed, open question 1).

**Tests:** none in `test/` (dev tool, as planned). The metric was checked on synthetic frames in a scratch script: a ramp
scores 0, a one-frame 60-level pop in one cell scores 48.0 there (240 / 5 triples) and 0 in the others, the worst frame
is the pop's; the PNG decodes with valid CRCs. `npm test`: 3726 pass, 0 fail. ESLint clean on the three new files.
`npm run typecheck` was not run (no `.ts` changed).

**Verification:** a full run on software GL (paused) and three on the real GPU (AMD Radeon 890M, radv): the quarter-size
baseline below twice (means repeat to 0.002), full size paused once. The frames were looked at (first.png: hw_doom, view model,
floor, no overlay). Not verified: the other paths; whether `ssr-walk` as stepped here reproduces what the developer sees by
eye (see below). The browser console shows 404s for some resource on every run (40 logged; not investigated, capture.mjs
runs are expected to show the same) and software-GL ReadPixels stall warnings.

**Baseline, current tree 91b29a5c + scripts, `ssr-walk`, GPU, quarter size** (mean of the grid; hottest cell is column 3, row 2
(the pillar edge) in every run; worst frame 76 in every run):

| Setting | paused | running |
|---|---:|---:|
| ssr on, probes on | 3.090 | 3.093 |
| ssr off, probes on | 3.082 | 3.086 |
| ssr on, probes off | 3.122 | 3.126 |
| ssr off, probes off | 3.123 | 3.133 |

Peak cell about 5.9 in all runs. SSR on minus off: +0.008 (probes on), -0.000 / -0.007 (probes off, so that is the noise).
Probes on vs off: first frames differ by 7.0 (mean brightness), yet probes on scores *lower* (3.09 vs 3.12). At full size
(paused): mean 4.86, hottest cell (3, 2) 11.7; SSR adds +0.019 mean, most in cells (col 1, row 3) +0.22, (1, 5) +0.18,
(2, 5) +0.13, (0, 4) +0.08, i.e. the lower-left floor, about 3 to 5% of those cells' value; probes off: +0.002.

**Which cells and settings flicker most:** by this metric no setting does. Every run has the same floor (mean 3.1 at quarter,
4.9 at full size; hottest cell the pillar's edge, 5.9 / 11.7), set by detail sliding past the camera. The only layer
signal is SSR in the lower-left floor cells (up to +0.22 of about 4.5 at full size), and the probes slightly reduce the
metric. The one outlier was in a running run: "ssr off, probes off, running" in the first quarter-size GPU run had a frame
13 score of 4.8 in the upper right (a world animation, not a layer); it did not repeat in the second run (3.28).

**Docs:** `docs/browser-verification.md` section 8 (R0's entry). `docs/README.md`'s table of contents needs nothing (no
new page).

**Left open (decide before R3 and R5 lean on these numbers):**

1. The baseline does not show the SSR flicker the developer sees. Candidates, none tested: (a) the metric averages over the
   whole picture and the reflecting floor is a fraction of it, so a per-surface mask (cells weighted by `reflectivity`, or
   only cells the floor covers) would raise the signal; (b) 1 unit per frame hides a crawl that needs sub-texel steps of a
   different size (try 0.25 and 3); (c) the flicker the developer sees needs real input or a real frame time (history weights
   are per frame here, so no); (d) a float or timing difference between this render and the live one. A cheap next step: run
   `ssr-walk` at `unitsPerFrame` 0.25 and 3 and with `MOTION_SCALE=1` and look at the SSR delta, and record a short video
   or frame sequence of the floor the developer is watching to compare by eye.
2. Open question 1 (more paths).
3. Next session (R1) can start as planned; it changes pixels only for materials without `reflectivity`, so R0's numbers
   are not needed for it. R3 and R5 do need a baseline that sees SSR.
4. Commit: committed afterwards as f4e08b32.

### What actually shipped in Phase R1 (2026-12-14)

**Shipped** (committed on branch `reflections`; nothing under `source/game/hellwave` or `data/hellwave`, id1 untouched):

- **SSR debug views 6 to 9 removed:** `SSR_DEBUG_*`, `SSR_DEBUG_BAND`, `ssrDebugHitPosition`, `ssrDebugLod` and
  `ssrDebugColor` out of `include/ssr.glsl` (and the two assignments at the end of `traceScreenSpaceReflection`); the
  cases and the `ssrMarched` flag out of `include/brush-shading.glsl` and `turbulent.frag` (`ssrHit` is now local to the
  march's branch); `r_envprobe_debug`'s description ends at 5.
- **Global tuning cvars removed:** `r_envprobe_reflectivity` and `r_envprobe_roughness` out of `RendererCvars.ts`;
  `MaterialBinder.#bindSurfaceParameters` writes `material.roughness ?? DEFAULT_ROUGHNESS` and
  `material.reflectivity ?? 0`. A material without `reflectivity` does not reflect (as with the cvar at its default 0);
  without `roughness` it takes 0.577 (the cvar's default). JSDoc of `Materials.ts` (`DEFAULT_ROUGHNESS`, `roughness`,
  `reflectivity`) and `QSMatLoader.ts` (`reflectmask`, `roughness`, `reflectivity`) updated. `r_envprobe_environment`
  stays (not named by the plan).

**Deviations:** none from Design B. Beyond it: `docs/browser-verification.md`'s `motion.mjs` example had `<pathFile>`
and `<outDir>` swapped against the script's usage (`<distDir> <outDir> <pathFile>`); fixed.

**Tests:** `material-binder.test.ts`: the two cvar tests replaced by "a material without the keys does not reflect and
takes the default roughness, stock textures included" (catches a fallback that makes stock textures reflect again) and
"writes a material's own roughness and reflectivity, a reflectivity of 0 included" (catches `||` for `??`);
`renderer-init.test.ts`: the two names out of the cvar order. glslang compile and link pass
(`shader-library.test.ts`, `shader-programs.test.ts`). `npm test`: 3726 pass, 0 fail. `npm run typecheck`: 0 errors.
ESLint clean on the touched `.ts` files.

**Measurement** (`ssr-walk`, real GPU, quarter size, production build of the working tree, same materials as R0's
baseline: `doom.qsmat.json` last changed 00:33, before it):

| Setting | paused R0 | paused R1 | running R0 | running R1 |
|---|---:|---:|---:|---:|
| ssr on, probes on | 3.090 | 3.090 | 3.093 | 3.094 |
| ssr off, probes on | 3.082 | 3.082 | 3.086 | 3.086 |
| ssr on, probes off | 3.122 | 3.122 | 3.126 | 3.125 |
| ssr off, probes off | 3.123 | 3.122 | 3.133 | 3.159 |

Hottest cell (3, 2) about 5.9 and worst frame 76 in every run but one, as in R0; SSR on minus off +0.008 (probes on), as in R0, with
the same lower-left floor cells (row 5, columns 1 and 2: +0.14, +0.11). The one outlier, "ssr off, probes off, running"
(3.159, worst frames 1 to 3, upper-right cells up to 0.48): translucent particles drifting in the running game
(its `worst-1-frame-1-difference.png`), no reflection code runs with probes off; R0 saw the same kind of outlier there
(frame 13). So R1 changes nothing on the path, as expected (no material on it relied on the cvars). Not run: the
full-size paused pass (R0: 4.86), not needed for a phase without a pixel change.

**Verification:** the GPU run above is the browser pass (the page booted, loaded hw_doom with the four settings, frames
looked at). Not verified on screen: `r_envprobe_debug` 1 to 5 still work (only the 6 to 9 cases were removed around
them; glslang links every program).

**Docs:** `docs/reflections.md` (surfaces section, `roughness`, the history paragraph's measurement, the models'
debug note, the cvar table, `r_envprobe_debug`'s row), `docs/qsmat-format.md` (`reflectmask`, `roughness`,
`reflectivity`), `docs/shader-chunks.md` (`ssr.glsl`'s row), `docs/browser-verification.md` (argument order).

**Decided without the developer:** (1) the plan settled every choice of R1 itself. (2) The SSR-blind metric (R0 Left
open 1) is not fixed in R1 (no pixel change here, so R1 does not need it) but put first in R2, before its frozen views,
so it is in place well before R3: cheap, a dev tool only, and it can be undone.

**Left open:**

1. R0 "Left open" 1 is still open: by this metric SSR adds only +0.008 on `ssr-walk`. R3 and R5 are judged by it, so
   R2 should first add a measure that sees the floor: the cheapest is a per-cell mask of where `reflectivity` > 0 (or the
   lower half), reported beside the grid mean, plus one run at `MOTION_SCALE=1` with `unitsPerFrame` 0.25 and 3.
2. Open question 1 (more paths) unchanged.

# Reflections rework: probes blended per pixel, SSR as a screen pass

The long version (the full diary, the investigation step by step, per-phase file lists) is in git at `fe40fb71`.

## Status

- **Branch** `reflections` (engine), plan written 2026-12-14. `source/game/id1` points at `b6cf81b6` (the `env_cubemap`
  entity, `plans/reflections.md` Phase 1), which is only on id1's local branch `reflections` and not pushed: the
  developer pushes it, merges it and re-points the submodule at the commit that lands on id1's `main` (polish A6).
- **Done:** Phases R0 to R9e, all committed (R9e pushed). R9d's steps 1 (the reflected player's weapon), 2 (the flicker's
  fork settled, the blur's levels made as the bloom's), 2b (tuning, three qsmat keys renamed) and 3 (sprites in the
  mirrored view) are committed; R9d's "picture's bumps" is done and uncommitted. Then the polish plan
  ([reflections-polish.md](reflections-polish.md), P1 to P6, uncommitted) changed: glints removed; the former qsmat key
  names and their shim gone (`mirrorDistort`, `specularFactor`, `probeLight` only); `r_planar_reflections_blur` removed
  (the blur is always on); `r_envprobe_environment` renamed `r_envprobe_probelight`; eleven reflection cvars no longer
  archived; `r_planar_reflections_bump` removed, the bumps permanent; defects A1 to A5 fixed; `scene/PlanarSelection.ts`,
  `scene/SceneCopyPlan.ts` and `lighting/BrushEnvProbeWorld.ts` split out.
- **Next:** the polish plan's "For the developer" (screen checks, the id1 push, the commit), then the PR from
  `reflections` to `main` (its draft is there; pushing and opening it need the developer's go). What is left of R9d's step 4: measure the cost of the bumps
  and of sprites in the mirrored view, and the walk toward the window again (`paths/window-walk.json`). The large
  splits are [reflections-structure.md](reflections-structure.md), on a new branch after the merge.
- **Open:** "Open questions" 1, 4, 6, 7, and the list "Still open" under them.
- **Standing rules:**
  - `data/hellwave` is its own repository; `materials/doom.qsmat.json` and `test.qsmat.json` hold the developer's
    uncommitted tuning: never commit there, never revert; change a value only with their go.
  - GPU runs (headless Chromium on the real GPU) heat the developer's notebook: approved for this plan's phases
    (2026-12-14), one at a time, no build, watch or test run next to one, every browser checked gone by exact PID (never
    `pkill -f`). Frames and builds go under `~/.cache/`, not `/tmp` (a per-user quota; a full `/tmp` stops a page at
    `cls.signon`).
  - Compare builds from a copy of the tree or a worktree, never by swapping source files (a watch build may run). A
    running `vite build --watch` must be restarted to find a new shader chunk.
  - Each phase is committed with the developer's go.
  - The capture scripts proxy the game files to a running dedicated server (`DEDICATED_PORT`, default 3000): start one
    for the runs and stop it by its PID afterwards.
- Supersedes `plans/reflections.md` from its Phase 15 on (its sections S, T, U, W); that file keeps Phases 0 to 14b and
  the atlas design (its section S) R2 carried over.

## Context

### Where reflections stood (2026-12-14)

Phases 0 to 14b of `plans/reflections.md` built: material keys (`roughness`, `reflectivity`, `reflectmask`), probe
placement (`env_cubemap` or automatic, `EnvProbePlacement`), runtime baking into HDR cubes with distances in alpha
(`EnvProbeBaker`), GGX prefiltering, re-bakes on lightstyle changes with kept variants, parallax correction, specular
occlusion, the ambient cube, glints (parked; removed by the polish), and SSR marched per fragment through a
half-resolution history of the last frame (`ReflectionHistory`, blended over frames by `r_ssr_temporal`). The cube map
is the specular of lightmapped surfaces (Phase 14). Committed with this plan (91b29a5c): `ssrWeightFade`, SSR's
confidence fading in from the march threshold, which fixed the pop on the view model's blade (inlined by the polish).

### Why a rework (2026-12-14)

The developer: the reflections pop and flicker while moving, on floor, walls and view model; a week of fixes treated one
symptom at a time and the result felt worse. Two causes in the design, not a bug:

1. **Probes were chosen per leaf.** Every leaf had a pair (primary, secondary); a face listed by several leafs is drawn
   once per leaf at the same depth, and `LESS` keeps the first copy of a front-to-back walk. Offline on `hw_doom.bsp`:
   1910 of 11979 faces are listed by two or more leafs, 914 of them by leafs whose pairs differ (677 a different
   primary), 105 of them `FLAT_FLAT5_4`, the floor where a lamp's streak came and went. One leaf's pair per face (the
   lowest) stopped the switching but picked arbitrary pairs; the developer found it worse, reverted. A probe's influence
   belongs to a place, per pixel.
2. **SSR was a per-fragment swap between the probe and the last frame**: per fragment whether to march (a threshold),
   whether it hit (binary), how much to trust it (five factors, the roughness fade capping it at 0.26 on the Doom
   pack's floors), from a half-resolution picture that itself crawls under sub-texel moves. "SSR definitely causes the
   flickers we can observe now, probably it should be more prominent."

### What held up and stayed

Baking and its schedule (`EnvProbeBaker`, `EnvProbeSchedule`, `EnvProbeVariantCache`), the GGX prefilter, placement
(`Automatic`, `FromEntities`, `ProjectionBox`, `GrowBoxes`), the parallax, specular occlusion, the ambient cube, the
material keys, "the cube map is the specular".

### Constraints found in the code (2026-12-14)

- Every program that draws into the scene writes two outputs (color, emissive); WebGL 2 guarantees 4 draw buffers; a
  draw buffer enabled but not written is undefined.
- WebGL 2 has no cube map arrays: blending more than two probes needs them in one 2D array (the atlas).
- Texture units of the reflecting programs then: 15 and 16 the two probes, 17 the history; WebGL 2 guarantees 16
  samplers per stage.
- The view model is drawn with its own projection (`fov × 0.82`) and depth range 0 to 0.3.
- `scripts/renderer-capture/` had frozen views and GPU time but no camera paths and no flicker measure.

## Decisions

Decided with the developer unless marked "without the developer" (their standing go of 2026-12-15 to continue and
commit what is confirmed to work). Values changed later are marked.

### Rework (2026-12-14)

- **Rework, not patches:** keep baking, prefilter, parallax and re-bakes; replace how probes are selected; rebuild SSR.
- **Selection per pixel, by influence boxes:** each probe influences a box with a soft edge; a draw gets a short list
  and the shader weighs them per pixel (Unreal's reflection captures, Source 2).
- **SSR prominent, as a screen pass on this frame:** the opaque pass writes what the pass needs, then a march on this
  frame's depth, a temporal resolve of the reflection itself and one composite. Liquids and glass keep a forward march.
- **Removed in the cleanup:** the leaf pairs and `r_envprobe_blend`; SSR debug views 6 to 9; `r_envprobe_reflectivity`
  and `r_envprobe_roughness`. Glints kept, parked (removed by the polish, 2026-12-18).
- **Measure before fixing:** every phase that changes pixels is judged on the same camera paths and numbers.
- **Influence (R3):** the blend margin lies **outside** the projection box (weight 1 inside, 0 at 64 units out), not
  inside: the box's faces lie on the room's walls (1 unit out), so a margin inside would weigh ~0 on every wall.
  `env_cubemap` gets no key for an influence box of its own; the traced box serves (as in Source).

### The turn flicker and R4 (2026-12-15)

- **Turn-flicker investigation:** (1) the view-vector fix lands as its own commit before R4 (R4 must prove it changes
  no pixel); (2) the flicker is fixed by R5 as designed, no stop-gap (a soft hit would fade hits, misses would still
  pop, and R5 replaces the march), `lamp-turn` joins R5's acceptance; (3) `ssr-walk`'s eye corrected to z 46.9 (it was
  the player's origin), R4 takes a new baseline.
- **R4's forks, as recommended:**
  1. **The color keeps the reflection.** A composite adding it back would undo and redo gamma (0.8) and fog on every
     reflecting pixel every frame, need a mid-frame resolve with SSR off, and be off at MSAA edges (the nonlinear step
     runs on the averaged pixel). So the opaque pass writes the picture as before, the `reflection` target holds the
     reflection the color holds with its weight, and R5's composite swaps it for SSR only where SSR has an answer. R4
     changes no pixel by construction.
  2. **Four draw buffers in the opaque pass only** (world, brush entities, models, view model): blended draws must not
     touch the new targets, and WebGL 2 cannot blend per attachment without `OES_draw_buffers_indexed`.
  3. **`surface` multisampled and blit-resolved (averaged):** GLSL ES 3.00 has no `sampler2DMS`, and all attachments
     share one sample count. *Without the developer:* the normal is world space, full octahedral, not view space: an
     8-bit view-space normal of a flat floor steps by up to a degree as the camera turns, which would make a mirror
     floor jump while turning; in world space a flat floor keeps one code.
- **R4's cost (without the developer):** the first version cost 10.5 ms a frame at MSAA 4, 1080p; `reflection` became
  `RGBA8` (the color it comes from is 8 bits and clamps at 1 too) and the outputs are not cleared (the sky writes a
  weight of 0): about +5 ms left at MSAA 4.

### Planar reflections (2026-12-15, after R6)

- **The forks, as recommended:** (1) liquids that reflect, and glass and mirrors that opt in with a key modeled on
  DarkPlaces' `dp_reflect`; opaque floors keep probe and SSR. (2) A budget of one plane a frame, the most screen times
  reflectance; a cvar raises it (FTE has no cap). (3) The mirrored view draws what the probe bake draws (sky, opaque
  world and entities); *since R9d step 3* also sprites. (4) Same branch and PR, before tuning (tuning SSR before its
  base changes would be done twice). (5) Layering probe, planar, SSR on top; *changed in R9a*: no SSR over a picture;
  *since R9b2* the screen refines the probe's share under a fading or far picture.
- **R8's forks:** (1) the key `"reflect": <distort>` (*`mirrorDistort` since R9d step 2b*), `dp_reflect`'s first
  parameter only: how far the normal map shifts the picture (0 a flat mirror). No tint (only the probe and planar
  layers could take it; the screen pass swaps untinted light and its composite has no room for a color), no alpha (that
  is `reflectivity` × Fresnel × `reflectmask`); DP's numbers are screen shares and do not carry over. (2) Every brush
  surface with the key, through `shadeBrushSurface` (`brush` reaches 16 samplers). (3) Test data: the key on `DEV_GLASS`
  in the developer's `test.qsmat.json` (1.0 then, 0.1 since R9d step 2), never committed from here.
- **R8, settled along the way (without the developer):** planes matched by equation (a brush entity's move); a brush
  entity's plane takes rectangle and leafs from its own faces (the client links no static brush entity); the underwater
  rule for liquids only.
- **R8's review:** open question 11: the picture blurs at SSR's cone, no seam where SSR fades ("I think it's okay without
  mips, I just checked, add the blur"); a surface whose plane has no picture falls back to the probe with SSR on top
  ("in rooms with multiple mirrors, not all of them get the planar reflections").
- **R8b's forks:** (1) a brush entity's plane is a candidate only where its faces' box is in the frustum
  (`Camera.ScreenBounds` counts a box with a corner behind the eye as the whole screen); (2) liquids blur at their fixed
  roughness (0.2), as their screen march does.

### R9 (2026-12-15 to 2026-12-16)

- **R9's scope:** split into R9a costs, R9b planar, R9c look and correctness (R9e and R9d added later), then the PR; the
  MSAA fork measured, then decided; open question 8 (the probes' sky) fixed on this branch.
- **The planar blur off (during R9a):** "I'm suspecting it is causing our beloved flickering issues again"; built as
  `r_planar_reflections_blur` 0, "that cured it". *Overturned in R9d step 2* (13-tap levels, on by default; the cvar
  removed by the polish).
- **R9a's forks:** (1) **keep MSAA on the blended passes:** drawing them into the resolved scene while SSR is on saves 1
  to 2 ms at MSAA 4 (about 5 at a grazing pane), but every opaque silhouette against water or glass loses its
  anti-aliasing (a blended surface tests depth against one resolved sample). (2) **No screen-space reflection over a
  planar picture** (open question 12): at a grazing pane the march replaced the mirror image with streaks, and it costs
  the march and the forward march's picture. Re-checked in R9b with the picture showing (R9a's shots had it black):
  the march turns the mirror image into a washed-out smear; the decision stands.
- **R9b, settled along the way (without the developer):** hidden planes by occlusion queries a frame late (the pyramid
  exists only while SSR runs; details in Design I.2 and R9b's log; no cvar); the lookup distance stays 64 units per
  unit of the key (the waterline fill removed the reason to change it: it is the author's knob); the CPU fix follows the
  profile, not R7's guesses.
- **The developer's items (2026-12-15, during R9b)** (hw_doom; printouts are the player's origin, the eye 22 units
  higher): (1) at 639.5 −1082.9 24, `v_angle` −1.9 134.9 0, the left window reflects nothing while the coplanar right
  windows do: use the probe; (2) beyond a distance (e.g. 1024) switch to the probe; (3) fade between probe and picture;
  (4) models lit blue there and in a wrong color at −138.4 −1266.4 88.4.
- **R9b2's forks:** (1) open question 8's sky fix moves into R9b2 (the left window did take its probe, which had no sky;
  specular occlusion on surfaces with the key offered and not changed); (2) item 4 no change (the grid is right, the
  blue is the ambient cube of probes from other places); (3) item 2 per plane and per fragment, one cvar, default 1024
  (*512 since R9d step 2b*); (4) item 3 a crossfade (a plane losing its picture in view keeps it while it fades, one
  mirrored view over the budget) and a holder's advantage, so swaps are rare.
- **The developer's item for R9c:** "reflective glass behind reflective glass. Right now the farther away material is
  not rendered at all" (refracting panes shared one scene copy, which never had the farther pane).
- **R9c's forks:** (1) **a copy of its own where panes overlap**, an entity's refracting glass drawn per plane back to
  front; not chosen: farther panes drawn plain with their probe (per pane, it would switch while turning). (2)
  **`r_envprobe_strength` scales the whole reflection** everywhere, and "no probe" becomes a shader gate
  (`hasEnvProbe()`): without a probe a surface reflects its picture, never the screen. (3) **`r_envprobe_max` 128**
  (numbers in R9c's log); open question 7 to a follow-up. (4) Open question 9: **the glass march fades out** with the
  refraction over the last quarter of `r_refraction_distance`.
- **R9c, settled along the way (without the developer):** the blur's default stayed 0 (its flicker not reproduced); a
  pane copies only where it can cover another; a model without a draw chain is no transparent item;
  `GLRenderTexture.bindForUpdate` (the bind cache could let a texture update change another unit's texture).
- **The developer's look at R9c:** (1) walking toward a hw_doom window from 610 −670.6 24, yaw 269.9, a strong flicker
  with the blur, less without (R9d step 2); (2) with 128 probes models still lit in a wrong color at −670.8 −1495.3
  24.9, −352 −1616.6 24.9 and −1154 −15.1 24; suggestion: the probe's cubemap on models on top of the light grid (R9e).
  The flicker became R9d before the PR; then ("Probes before R9d") the probes became R9e on this branch before R9d.
- **R9e's forks:** (1) **models take only brightness from probes** (the cube's luminance along the normal over its
  average's); the color stays the grid's, which the light compiler made with the colored surface lights and the bounce.
  Not chosen: per channel (8.9% of hw_doom's floor points still tinted more than 2×); the cube on top of the grid
  (counts bounce and surface lights twice: ambient +27% median, +85% p90, +160% p99). Other engines take a reflection
  probe for specular only (Unity, Unreal, Source's ambient cube, Quake 3 and DarkPlaces' grid for diffuse); where a
  probe gives diffuse (Godot) it replaces the ambient. (2) **A model takes the 3 nearest probes that see its lighting
  point**, weighed by 1/distance². (3) **Surfaces keep their lists** (open question 7): a per-pixel distance weighting
  takes its gain from each leaf's own fallback, which differs between leafs sharing a face (a face would switch).

### R9d (2026-12-17 to 2026-12-18)

- **The reflected player's weapon (2026-12-17):** "The reflected player model is not having their weapon model
  attached." A bug, R9d's first step, committed on its own.
- **R9d's flicker, the fork (2026-12-18):** the window is `*39`'s `DEV_GLASS` pane; its normal map at `reflect` 1.0
  folds the planar picture, so the lamps behind the camera become caustic lines re-forming with every step. Options: (1)
  lower the value in the developer's file and say in the docs how far a detailed normal map may shift the picture
  (recommended); (2) the engine shifts 16 units per unit instead of 64 (changes the key for every material); (3) a
  per-pixel guard from the lookup's derivatives (steps in 2 × 2 blocks, costs every reflecting pixel); (4) leave it.
  **Settled:** option 1 with 0.1 in their file (now `mirrorDistort` 0.1) and the docs' guidance.
- **The blur (2026-12-18):** "it looks MUCH better": every level made with the bloom's 13-tap downsample, on by default.
- **Tuning and keys (R9d step 2b):** `r_planar_reflections_distance` 512 ("perfectly fine"). Three keys renamed (option
  A; B, nested `reflection`/`lighting` blocks, declined): `reflect` → `mirrorDistort` (its number is a distortion, not a
  strength; beside `reflectivity` it read as one), `lightSpecular` → `specularFactor` (FTE's name), `environmentLight`
  → `probeLight` (light from the probe, not a reflection). The former names loaded through a shim until the polish
  removed it (its decision 2, with the developer's two hellwave files renamed).
- **Sprites in the mirrored view (2026-12-18):** missing from every planar reflection since planar fork 3, and since R9a
  nothing put them back on a surface with a picture. "Yeah, sprites should be mirrored, they contribute to the scene
  quite a lot." Drawn after the opaque scene, blended back to front. Particles, translucent models, decals, liquids and
  glass stay out (not asked for).
- **The planar picture's bumps (2026-12-18, at hw_doom's window, origin 340.3 −904.9 −7.5, angles −17.3 227.2):** "You
  can feel the switch between non-planar reflections and planar reflections. The cube map follows the normal map while
  the planar reflection doesn't." At `mirrorDistort` 0.1 the picture is read 6.4 units along the bent ray, about 3% of
  the angle the probe's ray turns by at ~200 units; raising it folds the picture again. Options: (1) a coarse level of
  the picture bent the whole way (the reflected point as far behind the mirror as the eye is in front), its difference
  from the same level unbent added to the sharp picture; (2) the picture scaled by probe(bumped) / probe(face) in
  luminance; (3) both behind a cvar. Both built behind `r_planar_reflections_bump`; **settled after trying both on the
  GPU:** "r_planar_reflections_bump 1 looks the best": option 1, on by default; the probe ratio removed. The cvar was
  removed on 2026-12-18 (the developer: make it permanent); the bumps are always on.

## Goals

- No reflection changes with where the camera is, except as a mirror's physics says: no pops while moving, on world
  surfaces, brush entities, models and the view model.
- Probes blend smoothly across space; no seams at leaf borders, no face that switches probes.
- SSR is the main reflection where the screen has the answer, at every roughness, stable under motion; the probe fills
  the rest.
- Liquids, and glass and mirrors that opt in, show what the screen cannot (behind the camera, off its edges), monsters
  included, from a render mirrored about their plane (R7, R8).
- Every visual claim backed by a measurement on a camera path or a frozen view.

## Non-goals (this pass)

- Ray tracing; re-rendering probes for moving things (monsters stay out of probes).
- A full G-buffer or deferred renderer: the new targets carry only what the SSR pass needs.
- Changing the bake, the prefilter or the material format beyond what the phases name.

## Design

As built; the phase log has the deviations.

### A. Measuring flicker (R0, R2)

`scripts/renderer-capture/motion.mjs` replays a camera path (`paths/*.json`: map, eye positions and angles at a fixed
step per frame), paused with the clock pinned and running, under `r_ssr` × `r_envprobe`. Metric (`flicker.mjs`): per
cell of an 8 × 6 grid the mean |f(t+1) − 2f(t) + f(t−1)| of brightness, also under a **probe** and an **ssr** mask made
from the runs. SSR is judged at full size, 0.25 units a frame, under the ssr mask. Paths, examples on hellwave's
hw_doom: `ssr-walk` (eye 15.3 −144.9 46.9 to 52.1 −213.4 46.9, angles 5.3 208.4 0), `lamp-turn`, `window-walk`
(promoted 2026-12-18). A turn is better measured world-stabilized (pixels reprojected with the recorded cameras): that
tool stayed scratch.

### B. Cleanup (R1)

SSR debug views 6 to 9 and `r_envprobe_reflectivity`/`r_envprobe_roughness` out; a material without `reflectivity` does
not reflect, without `roughness` takes 0.577.

### C. The probe atlas (R2)

One `TEXTURE_2D_ARRAY` of octahedral maps (`RGBA16F`, distance in alpha), one layer per probe (at most 256, WebGL 2's
guaranteed minimum), edge 2 × `r_envprobe_size`; a data texture (`RGBA32F`) with a row per probe (origin, max lod,
box, light, shown, ambient cube, influence box; 11 texels in R2, 9 since the polish, the blend distance a uniform);
`include/octahedral.glsl`; the filter writes a layer; kept bakes not shown are 2D textures swapped in by blits.

### D. Influence boxes and per-pixel weights (R3)

- A probe's **influence box** is its projection box (`GrowBoxes`) with a blend margin outside its faces
  (`r_envprobe_blend_distance`, 64): weight 1 inside, a `smoothstep` to 0 over the margin, the product over axes.
- **Blending:** probes smallest box first; per pixel each takes `weight × remaining` until nothing remains or the list
  ends (Unreal's order); what remains goes to the leaf's **fallback** (`AssignLeafs`' primary).
- **Lists** (at most `PROBE_LIST_SIZE` 8, per leaf, computed at map load): the probes whose box reaches the leaf (the BSP
  walked with the box, not AABB tests) and that the leaf sees (PVS and traces), smallest box first. A face listed by two
  leafs must get the same probes: an agreement pass hands every probe one listing leaf takes that reaches the face to
  the others. A list ends at the first probe whose box holds everything the leaf draws (its bounds and faces). The
  invariant holds as long as no list is cut (counted, tested, and checked by `scripts/measure-probe-influence.mts`).
  Batches take the union of their leafs; brush entities' planes their faces' leafs (R8b); models the 3 nearest
  visible probes (R9e).
- **Shader** (`envprobe.glsl`): the blend once per fragment; probes under weight 0.004 not read; occlusion, ambient and
  irradiance weighed alike. `r_envprobe_debug 2` shows the weights as probe colors.

### E. Scene targets for the SSR pass (R4)

The opaque pass (world, brush entities, models, view model; the sky with a weight of 0) writes two more outputs:
`reflection` (`RGBA8`: the reflection the color holds, before gamma and fog, already weighted; in A the weight) and
`surface` (`RGBA8`: the reflected normal, world space, octahedral, in RG; roughness in B; the fog factor in A).
Everything else draws into two. Attached and allocated only while SSR runs (`r_ssr`, `r_envprobe`, HDR probes), so
`r_ssr 0` costs nothing; multisampled with the scene and blit-resolved; not cleared (passes skip the far plane).

### F. The SSR pass (R5)

`ScreenSpaceReflections.Run()` after the opaque pass: a min-depth **pyramid** of window depth (R32F, every level, the
view model as far); a **march** of one ray per 2 × 2 block at half resolution (the block's pixel of largest weight, the
direction from the GGX lobe of visible normals, noise changing each frame) through it, this frame's color as the
source; a **temporal** resolve of the result, reprojected by the mirror image, variance-clipped (mean ± 1.25
deviations, weighted by 1 / (1 + luminance)), history weight 0.95; a **composite** where SSR has confidence:
`linear(color) − reflection.rgb + mix(reflection.rgb, ssr × reflection.a, confidence)`, gamma and fog redone,
confidence fading at screen edges, toward the camera and on misses; into a texture of its own and written back. No
spatial filter (measured worse). Debug: `r_ssr_debug` 1 confidence, 2 the screen's reflection alone, 3 hit points.

### G. Liquids, glass and the old march (R6)

Liquids and glass (drawn after the opaque pass) march forward through this frame's pyramid and a half-resolution,
mipmapped, Karis-weighted picture of the opaque scene (`ssr-source`), made only when something that marches is in view.
`ReflectionHistory` and `r_ssr_temporal` are gone.

### H. Tuning (R9)

As `plans/reflections.md` section U: the developer at the browser, frozen views and paths, defaults with reasons,
`gpu-bench` costs.

### I. Planar reflections under SSR (R7, R8)

Modeled on FTE (`/home/cr/Work/private/fteqw`: `GLR_DrawPortal`, `R_MirrorMatrix`, `R_ObliqueNearClip` in
`engine/gl/gl_rmain.c`, `altwater.glsl`), which reads DarkPlaces' `dp_reflect`/`dp_water`.

1. **Planes:** liquid batches, and glass and mirrors with `mirrorDistort`, split by plane and side at load; brush
   entities' chains likewise, moved each frame and matched to the world's by equation. A liquid needs the eye in front.
2. **Choice** (`PlanarSelection`): `r_planar_reflections` (1, at most 4) planes, by screen area × reflectance, a holder
   × 1.5; none wholly beyond `r_planar_reflections_distance` (512), out of the frustum, or hidden by its occlusion query.
3. **The mirrored view:** the camera reflected (`Camera.BeginMirror`), culling flipped, the plane as an oblique near
   plane (Lengyel) and a fifth culling plane; visibility the union of the PVS of the leafs listing its surfaces, the
   view's marking kept aside. Draws sky, opaque world and entities, the player's body with what hangs on it, and
   sprites; never the view model; gamma 1, no fog, shadows and point lights on.
4. **The picture:** `r_refractreflect_scale` (0.5) of the scene, RGBA16F, premultiplied, mipmapped with the bloom's
   13-tap downsample; kept per plane, freed when the budget drops; fades in and out over 0.3 s, at most budget + 1.
5. **The lookup** (`planar-reflection.glsl`): offset 64 × `mirrorDistort` along the bent ray (liquids 64), clamped at
   the edges, the own pixel filling where nothing was drawn; read at the roughness's level at SSR's cone; faded to the
   probe over the distance's last quarter; the bumps added on panes and mirrors (R9d). The screen refines the probe's
   share only.

## Phasing

One phase per session, each ending with tests, ESLint, typecheck, its docs, its log and a measurement where pixels
change. All done, in this order (dates and commits in the phase log's headings): R0 measure first, R1 cleanup, R2 the
atlas, R3 influence boxes, the view-vector fix (from the turn-flicker investigation), R4 scene targets, R5 the SSR pass,
R6 liquids and glass march this frame, R7 planar liquids, R8 planar glass and mirrors, R8b fallback and blur, then R9
split by the developer: R9a costs, R9b planar, R9b2 the developer's planar items, R9c look and correctness, R9e the
probes (put before R9d), R9d the weapon (step 1), the walk's flicker and the blur (2), tuning and keys (2b), sprites (3)
and the bumps. **Step 4**, the wrap-up (this condensation, the R9d log, Testing, Documentation) and the PR offered, is
what remains, after the polish plan.

## Documentation

- **R0 to R9e** (each phase's log has its own list; git holds them): `docs/reflections.md` throughout (influence, the
  atlas, the screen pass, the forward march, planar reflections, hidden planes, distance and fades, models' light, the
  cvar table, known limits, the code list); `docs/shader-chunks.md` for every new or changed chunk;
  `docs/browser-verification.md` sections 8 and 9 (paths, metric, masks, `MOTION_UNITS`, `CAPTURE_VIEWS`/`_DEBUG`/`_GPU`,
  console read-back); `docs/frame-profiling.md` (`planar reflections`, `msaa resolve`, `planar occlusion`);
  `docs/qsmat-format.md` (the key, "Tuning reflections"); `docs/refraction.md`; `docs/post-process-effects.md`
  (`sampledTextures` decides the depth resolve); `README.md`'s rendering line.
- **R9d step 1:** `docs/reflections.md` (the mirrored view draws the body with what hangs on it),
  `docs/skeletal-models.md`, `docs/client-entities.md` (an attachment of the view entity is hidden in first person, a
  mirror still shows it).
- **R9d step 2:** `docs/reflections.md` (the blur, the cvar table), `docs/qsmat-format.md` ("Tuning reflections": the
  blur, 0.1 to 0.25 on a detailed normal map and why), `docs/shader-chunks.md` (`luminance.glsl`'s users).
- **R9d step 2b:** `docs/qsmat-format.md` (the three rows, the example), `docs/reflections.md`.
- **R9d step 3:** `docs/reflections.md` ("The mirrored view", "Known limitations"), JSDoc of `R.RenderMirroredScene`
  and `PlanarReflections`.
- **R9d, the bumps:** `docs/reflections.md` ("The bumps", the cvar table), `docs/shader-chunks.md`.
- **Owed (polish F):** `docs/frame-profiling.md` has no entries for `screen-space reflections`, `env probes` or
  `reflected picture`; the per-map numbers in `docs/reflections.md` to be labeled as hellwave examples.

## Testing

Every phase: glslang compiles and links every program (`shader-library.test.ts`), typecheck and ESLint clean; test
counts are in each log. **R0 to R9e** (details in git): R1 `material-binder.test.ts` (`??`, not `||`); R2 and R3
`env-probes`, `env-probe-baker`, `env-probe-placement` (the influence weight, lists, the invariant on shared faces);
the view-vector fix (no vertex stage normalizes `vViewVec`); R4 and R5 `render-target` (optional attachments),
`post-process-surface-outputs`, `screen-space-reflections`; R6 `transparent-sorting` (`MayMarchScreen`); R7 and R8
`camera` (`BeginMirror`), `planar-reflections`, `bsp-visibility` (leafs of a box on a scoped view); R8b per-plane
probes and mip chains; R9a `post-process-depth-sampling` and "mip levels"; R9b `planar-occlusion`, `visibility`; R9b2
the sky in a bake, distance and fades (since P4 in `planar-selection.test.ts`); R9c copies where items overlap, the
bind cache; R9e `NearestVisible`, `env-probe-entity-choices` (each checked to fail with its rule broken).

- **R9d step 1:** `entity-attachments.test.ts`, "the player's own body" (first person: the view gets neither body,
  weapon nor the flash on it, the hidden list holds all three resolved; chase view the reverse; `EF_NODRAW`; a body
  riding on a drawn entity). Each case checked to fail with its rule broken.
- **R9d step 2:** `render-target.test.ts` (levels opened up to the top level a resize took back to 0). The downsample
  chain has no GL harness (`planar-reflections.test.ts` got a `Render` harness only in the polish).
- **R9d step 2b:** `qsmat-surface-parameters.test.ts` (former names read; the shim and its tests removed by the polish).
- **R9d step 3:** `sprite-model-renderer.test.ts` ("in a mirrored view", 6: winding, upside down in water, facing the
  mirrored eye; 4 fail at HEAD), `transparent-collect.test.ts` (sprites only, none with `r_drawentities 0`; since P5
  through `RenderSprites`).
- **R9d, the bumps:** `shader-programs.test.ts`, `renderer-init.test.ts` (the cvar), `brush-model-renderer.test.ts` (the
  cvar patched where `bind` runs). No unit test of the shader math (no GLSL runner).

## Open questions

Open:

1. **More camera paths (R0):** whether the blade walk, the floor under the lamp column (2026-12-14 screenshots) and
   Phase 14b's turn at −833.4 −1403.3 24 need paths of their own. `ssr-walk`,
   `lamp-turn` and `window-walk` exist.
4. **One ray per 2 × 2 block at half resolution** (R5, without the developer): to revisit with the developer at the
   browser, with more rays where the lobe is wide if the one-level shimmer shows.
6. **R2's parallax-corrected debug views** (`r_envprobe_debug` 1 and 5) differ from R1's on walls and ceilings
   ("drips" on `ssr-walk-ceiling`); unexplained (R2's log has what was ruled out and the next leads).
7. **The first box that holds a leaf takes all its weight** (R3): in a hall the grid probes share one box and collapse to
   one (debug 2 on `flat5-floor`); in hw_doom's courtyard every grown box spans the courtyard through the `func_wall`
   windows the traces do not see. 128 probes ease it. Models no longer use the lists (R9e). **Open for surfaces'
   reflections:** a seam-safe per-pixel weighting by distance measured 25.9% or 20.4% of hw_doom's floor points whose
   strongest probe cannot see them (26.2% now); lists without the cut overflow 8 entries in 826 leafs. A fix needs
   lists that hold every candidate (longer lists, or a placement that makes fewer overlap); cells around each probe
   measured worse (R9c). A follow-up plan.

Settled: 5 (`r_envprobe_max` 128, R9c); 8 (the probes' sky, R9b2: the bake drew the sky with depth writes off, so the
dome never passed its `GREATER` test); 9 (glass beyond `r_refraction_distance` keeps its probe, the march fades with
the refraction, R9c); 10 (shadows and point lights stay on in the mirrored view: no measurable cost on hw_e1m2's water,
R7; the developer may still want them off); 11 (the picture blurs at SSR's cone, R8b); 12 (no SSR over a planar
picture, R9a, confirmed R9b); 13 (models lit in wrong colors: R9e); 14 (the walk's flicker: `mirrorDistort` 0.1 in the
developer's file and the docs' guidance, R9d step 2).

### Still open

Gathered from every phase's "Left open" and the polish plan's list "Still open in the rework plan"; the polish's "For
the developer" holds its own screen checks.

- **R9d step 4:** the PR. The bumps uncommitted and unmeasured: their cost (two picture reads a planar fragment with
  `mirrorDistort`) and `PLANAR_REFLECTION_BUMP_LEVEL` 3, a first guess accepted by eye. The cost of sprites in the mirrored view (`gpu-bench.mjs` at hw_e1m2's
  flames, 1616 1180 230, `r_planar_reflections` 1). The walk toward the window not measured again since the fork was
  settled (13-tap blur, bumps, the polish's A1 fix of a camera a frame late): `paths/window-walk.json` with
  `motion.mjs` (its probe mask covers planar too: `r_envprobe 0` turns planar off), or by eye.
- **For the developer, in motion:** the panes and the water; the fades and the distance (0.3 s, 1.5, the last quarter
  are first guesses); the occlusion answers' latency in a real browser (25 to 31 frames headless); glass shimmer at
  roughness 0.1 without a temporal pass; the blur; moving reflections with history weight 0.95; R7's waterline spots.
- **Costs:** SSR at MSAA 4 about 20 to 22 ms against 9 off at 1080p (R4's outputs +4 to 5 ms, the mid-frame resolve 2.5
  to 4 ms); the refraction copies under MSAA (two color, two depth blits, 2 to 3 ms at a pane); one-level SSR shimmer on
  rough floors (8.8% of pixel-frames still, 1.9% without SSR); the forward march's picture (about 1 ms left after R9a;
  untried: a quarter-resolution picture for the blurrier levels, the glow inside the composite); the glass march at full
  resolution (0.7 ms at a grazing pane); `FrameUniforms.Upload` writes ~30 uniforms to ~41 programs per mirrored view
  and per frame (0.28 to 0.38 ms; a lazy upload would touch `GL.UseProgram`). The polish's "To measure" list has more.
- **Entities:** entities without leafs (the client links no static brush entity) are never PVS-culled, only by the
  frustum. Translucent models reflect the probe only. Particles, translucent models, decals, liquids and glass are not
  in a mirrored view (particles would be a second kind in `RenderSprites`' loop); an entity only the reflection would
  show is missing (the view's entity list). Liquids and glass reflect only the opaque scene in the forward march (the
  coronas only without MSAA). The body's own handler does not run in first person (R9d step 1: running it would bend
  the reflected spine and show hellwave's flash sprite, but also add a second muzzle-flash light and a quad glow; the
  developer's call). A temp entity given a parent would be dropped silently by `ClientEntities.emit` (nothing does
  that today).
- **Probes:** a brush entity's opaque reflecting surfaces on no plane (no `mirrorDistort`) take the leaf at the middle of
  its bounds (rock for some `func_wall`s; not checked on hw_doom). A model's probes switch in one step when one comes
  into or goes out of sight (1.2% of neighboring floor points jump by more than half the grid's ambient on hw_doom).
  A model next to a colored glow takes no color from the probe (by design, R9e). An LDR bake keeps no distances.
  Silhouette texels of the level-0 copy average near and far distances (R2). Not verified in a browser:
  `r_envprobe_list`, an `r_envprobe_size` switch, a kept bake swapped in by a light.
- **Planar:** a world batch's box spans all its faces on the plane, so a box reaching past a wall keeps the plane in view
  (not seen). The level assumes the reflected thing as far behind the mirror as the eye is in front (a known limit).
  Copies for overlapping panes were counted at three hw_doom views and hw_e1m2's water only. Two pictures at once
  (`r_planar_reflections` 2) and a brush entity moving while its plane has a picture were never seen on the GPU. An
  opaque mirror with the key exists on no map (R8's `SMOKE_MIRROR` stood in). The flame's reflection does not show in
  hw_e1m2's composite at the default settings (the dark water and its Fresnel hide it: a material question).
- **Crash:** HEAD crashed once on a map switch in R9c (main loop, then `GL.Shutdown` and a null `deleteFramebuffer`),
  the first error not captured: check whether the polish's A2 (shutdown handlers that threw) explains it.
- **Tools:** `capture.mjs` cannot capture brush entities away from the spawn (it moves the client's camera only;
  `gpu-bench` and `motion.mjs` place the player on the server), and failed 5 of 7 runs on software GL (2026-12-14).
- **Side findings, not looked into:** a soft glow around hw_doom's lamps drawn after the picture; `RenderCoronas`
  (`gl_flashblend 1` only) leaves depth writes on and writes one output while two draw buffers are bound.
- **`plans/reflections.md`:** the owed browser passes of its Phases 3 to 8 and 10 to 13 and its open questions, none
  marked done or void (polish F condenses it).

## Phase log

Conventions: unless said otherwise, "the GPU" is the developer's notebook, AMD Radeon 890M (RADV), ANGLE on Vulkan,
headless Chromium, one run at a time with every browser checked gone; costs are `gpu-bench.mjs` scene GPU ms (plus the
mirrored views where shown), two rounds, 1920 × 1080; flicker numbers are R0's metric (mean / lower half / probe mask /
ssr mask where four are given). Maps are hellwave's (`hw_doom`, `hw_e1m2`). Names are as of their phase; the polish
moved some: `GatherCandidates`, `SelectPlanes`, `AdvanceFades`, `FadeRange`, `Budget`, `SamePlane`, `Covers` to
`PlanarSelection`; `PlanItemRects`, `PlanSceneCopies`, `SharesCopy` to `SceneCopyPlan`; `Camera.UpdateViewVectors` and
`UpdateMatrices` became `UpdateView`; several `Shutdown()`s and test-only publics went. Each phase passed `npm test`,
`npm run typecheck` and ESLint; the count is given once per phase.

### R0: measure first (2026-12-14, f4e08b32)

- **Shipped:** `motion.mjs`, `flicker.mjs`, `paths/ssr-walk.json`, `docs/browser-verification.md` section 8.
- **Deviations:** the camera is overridden only inside `ScreenFrame.Prepare` (the baker derives views too) and the view
  model carried rigidly (a paused game runs no `CalcRefdef`); the picture read in `PostProcess.resolve`, before HUD and
  console; added `MOTION_SCALE`, `MOTION_VIEWPORT`, `MOTION_MODES`, `layers`. The metric checked on synthetic frames: a
  ramp scores 0, a one-frame 60-level pop 48.0 in its cell. 3726 tests.
- **Baseline** (tree 91b29a5c, `ssr-walk` at eye z 24.9, knee height, corrected in R4; GPU, quarter size; R1 beside it):

  | Setting | paused R0 | paused R1 | running R0 | running R1 |
  |---|---:|---:|---:|---:|
  | ssr on, probes on | 3.090 | 3.090 | 3.093 | 3.094 |
  | ssr off, probes on | 3.082 | 3.082 | 3.086 | 3.086 |
  | ssr on, probes off | 3.122 | 3.122 | 3.126 | 3.125 |
  | ssr off, probes off | 3.123 | 3.122 | 3.133 | 3.159 |

  Hottest cell (3, 2), the pillar's edge, about 5.9, worst frame 76 in every run. Full size, paused: mean 4.86, the
  hottest cell 11.7; SSR adds +0.019, most in the lower-left floor cells (+0.22, +0.18, +0.13, +0.08, 3 to 5% of them).
  By this metric no setting flickers: the floor (3.1 quarter, 4.9 full) is detail sliding past; probes on score lower
  (3.09 against 3.12). Running outliers (R0 frame 13 at 4.8; R1's 3.159) are particles and world animation.
- **Left open:** the baseline did not see the SSR flicker the developer sees; R2 built the measure that does.

### R1: cleanup (2026-12-14, 2f16760f)

Design B. `MaterialBinder` writes `material.roughness ?? DEFAULT_ROUGHNESS` and `material.reflectivity ?? 0`.
`r_envprobe_environment` stayed (renamed `r_envprobe_probelight` by the polish). Measured on `ssr-walk` (table above):
nothing changes, as expected. 3726 tests.

### R2: the probe atlas (2026-12-14, 1f3ca5c1)

- **Shipped:** the masks in `motion.mjs` (all four settings' frames kept packed to 1/64 level, replayed in 48 MB
  batches; probe mask: "ssr off, probes on/off" differ by more than 2 levels; ssr mask: "ssr on/off, probes on"),
  `MOTION_UNITS`, `CAPTURE_VIEWS`/`CAPTURE_DEBUG`, a console retry leading with a space (the first keystroke was
  swallowed); Design C (5 levels at size 64), `octahedral.glsl` (Quake axes, folded on −Z), draws bind slots.
- **The new baseline** (`ssr-walk` at eye z 24.9, GPU, the R1 tree; mean / lower half / probe mask / ssr mask; the masks
  cover 63.6 to 63.9% and 26.3 to 26.8%):

  | Run | ssr on, probes on | ssr off, probes on | ssr on, probes off | ssr off, probes off |
  |---|---|---|---|---|
  | quarter, 1 unit, paused | 3.090 / 3.712 / 3.606 / 4.314 | 3.082 / 3.698 / 3.594 / 4.305 | 3.122 / 3.823 / 3.666 / 4.492 | 3.122 / 3.823 / 3.666 / 4.492 |
  | quarter, 1 unit, running | 3.093 / 3.713 / 3.612 / 4.325 | 3.086 / 3.698 / 3.600 / 4.318 | 3.126 / 3.824 / 3.672 / 4.502 | 3.135 / 3.824 / 3.680 / 4.501 |
  | full, 1 unit, paused | 4.864 / 4.967 / 5.643 / 5.798 | 4.845 / 4.929 / 5.613 / 5.765 | 4.867 / 5.079 / 5.657 / 5.997 | 4.866 / 5.078 / 5.656 / 5.995 |
  | full, 0.25 unit, paused (313 frames) | 0.883 / 0.868 / 0.975 / 0.994 | 0.843 / 0.788 / 0.913 / 0.876 | 0.854 / 0.816 / 0.928 / 0.915 | 0.854 / 0.816 / 0.928 / 0.915 |
  | full, 3 units, paused (27 frames) | 9.508 / 7.950 / 10.098 / 8.819 | 9.486 / 7.910 / 10.063 / 8.782 | 9.439 / 8.097 / 10.047 / 9.104 | 9.438 / 8.094 / 10.046 / 9.103 |

  **R2 against it: every number within 0.004** but the ssr mask of "ssr off, probes on" at 0.25 units (0.872 against
  0.876) and "ssr off, probes off, running" (3.167 / 3.824 / 3.703 / 4.502, the particle outlier); the atlas does not
  change the flicker. The measure that sees SSR is full size at 0.25 units: SSR on minus off +0.039 mean, +0.080 lower
  half, +0.062 probe mask, **+0.118 (+13%) under the ssr mask** (R2 +0.121); at 1 unit +0.008 to +0.037, at 3 units
  +0.022 to +0.040, lost in the step's own change.
- **Frozen views** (software GL, `views/hw_doom-reflections.json`, debug 1 and 5, R1 twice for the noise): plain views
  change by about a level (the resampling); parallax-corrected debug views much more on walls and ceilings
  (`ssr-walk-ceiling` debug 1 13.8, debug 5 52.6; `starg3-wall` 9.8 / 29.3; `metal-b` 6.5 / 18.4; `flat5-floor`
  3.2 / 3.1): vertical "drips" on the smooth ceiling where R1 drew clean bands. No seam at the octahedral fold (no
  gutter). Ruled out: the layer (colors within 0.03, distances within 1% of R1's cube), data rows, the slot, the box
  projection (debug 3 within 1.3), the normal map, NEAREST copies or sampling, precision; a CPU replay of the parallax
  reproduced neither picture (its camera was not the engine's). Open question 6; leads: `r_envprobe_parallax` 0 and 1
  at one step against two, the first iteration's distance written into the picture, a replay with the engine's camera.
- **Decided without the developer:** masks from the runs; SSR judged at full size, 0.25 units; `MAX_PROBE_LAYERS` a
  constant (placement runs without a context); blits for swaps (float formats); the debug-view difference logged, not
  fixed. 3727 tests.

### R3: influence boxes (2026-12-14, 32340c6e)

- **Shipped:** Design D (`InfluenceWeight`, `InfluenceLists`, `BatchLists`, `Assign`; `uProbeList`, `uProbeFallback`;
  unbaked probes −1; `r_envprobe_blend` → `r_envprobe_blend_distance`), `scripts/measure-probe-influence.mts`.
- **Deviations:** the margin outside the box; the invariant needs the agreement pass (disabling it fails the invariant
  test); lists end at a covering box (without it 476 of 3851 leafs overflowed and 133 shared faces disagreed, with it
  34; "what it draws" is bounds plus faces: bounds alone moved the fallback area 24.4 → 24.9%); smallest box first,
  covered leafs skipped (48,000 → 26,000 traces, 544 → 300 ms in Node, same weights); leaf boxes by BSP walk.
- **Measured:** the influence script on hw_doom (64 probes, margin 64): 3851 leafs with faces, 809 empty lists, 1982
  with one probe, 58 with eight, 34 cut; of 1910 shared faces 18 weighed differently, **0 without a cut list**, 677
  with different fallbacks. The fallback weighs on **24.4%** of the face area (mean 0.91 there), **1.6%** where it can
  switch, no probe at all 0.0%; at 128: 15.5% and 1.5% (56 cut). Placement 230 ms, assignment 350, lists 300 (Node).
  `ssr-walk` (GPU, full 0.25 paused, R2 → R3): ssr on/probes on 0.882 / 0.867 / 0.974 / 0.993 → 0.882 / 0.869 / 0.976 /
  0.991; ssr off/probes on 0.842 / 0.788 / 0.911 / 0.872 → 0.842 / 0.787 / 0.912 / 0.870; probes off within 0.003;
  quarter within 0.009 but a running outlier (3.294). SSR's share +0.121, unchanged: the walk stays in one room. Frozen
  views (software GL, debug 2): `metal-b`'s pillar a smooth gradient where R2 had two bands; `flat5-floor` one probe's
  color where R2 had three (open question 7).
- **Decided without the developer:** the fallback stays per leaf (per face would be the "one pair per face" the
  developer found worse); unbaked probes −1, not compacted; the blend computed only where the material reflects, takes
  probe light or a debug view is on. 3733 tests.

### Investigation: reflections flicker while only turning (2026-12-14 to 2026-12-15)

**Report:** the reflections flicker while only turning (`v_angle` 3.8 229.4 0, player origin 16.8 −55.9 24.9, the eye
22 higher); screenshots show on `FLAT_FLAT5_4` a dark wavy "crack" left of the lamp column's base in some frames ("that
crack I haven't even brought up yet, it is also an issue"). Path `paths/lamp-turn.json` (yaw 249.4 to 209.4 at 0.25° a
frame, 161 measured frames).

**Finding:** (1) the crack was a vertex-stage bug: `vViewVec` normalized per vertex and interpolated weighs every vertex
alike whatever its distance; on hw_doom's face 136 the fragment's view direction was off by **2.26°**, the reflected
ray drifted about 10 px while it climbed, passed behind the column's edge and was rejected by the thickness test. It
bent every reflection and specular term on large faces, probe parallax included. (2) The flicker was SSR's per-pixel
binary hit/miss at silhouettes, against a screen-fixed, half-resolution, nearest-of-four depth that a turn slides the
world across; `r_ssr_temporal` blended only the color, never the decision.

**Measured** (GPU, 960 × 720, fov 90, 64 probes baked, cvars read back; world-stabilized second difference, every pixel
reprojected with the recorded cameras, so the probe layer under a pure turn is the measure's floor; mean / lower half):

- Run A (eye z 24.9): `r_envprobe 0` 0.999 / 0.810, `r_ssr 0` 1.023 / 0.828, default 1.081 / 0.949, `r_ssr_temporal 0`
  1.082 / 0.950, `r_drawviewmodel 0` 1.037 / 0.862; probe layer 0.552 / 0.710, SSR layer 0.359 / 0.705 (temporal off
  0.360 / 0.707), debug 2 0.491 / 0.478. Run B (eye z 46.9, no view model): default 0.971 / 1.124, temporal off 0.972 /
  1.126, `r_ssr 0` 0.940 / 1.062, `r_envprobe 0` 0.927 / 1.051; SSR layer 0.303 / 0.592, probe layer 0.465 / 0.675.
- **Ruled out:** a face drawn from another leaf (0 of 72,352 face-frames changed their drawing leaf, 16,279 listed by
  several); probe uniform caching (debug 2 still while turning); the view model's leaf (509 in all frames). Temporal on
  against off changes 487 of 51.0 M decisions.
- **Where it sits:** hit/miss changes 1.733% per frame (7.190% on a boundary, 0.241 changes per boundary pixel) against a
  world-fixed control's 0.133% (0.464%, 0.286): per edge pixel what any binary pattern does on a moving grid, but 15
  times the edge (bumps scatter rays across silhouettes). Pixels whose decision changes in ≥ 5% of frames (5.4% of the
  picture) carry 3.4 times the SSR layer's flicker (16% of it). A hit and the probe differ by 7 to 15 levels.
- **The crack:** 4 to 6 px of misses between hits (probe 67 to 73 levels, hits 82 to 85), open in 72% of row-frames, 4.0
  px wide, moving 0.75 px a frame, toggling in 10% of steps; all "thickness + hidden". Flat normal 59% / 4.5 px,
  entities hidden 62% / 4.5 px. On the CPU every strip ray's landing point is visible (205 of 205); a replayed march
  with the interpolated view vector matches the GPU on 29 of 29 pixels of a row (21 of 29 with the exact one).
- **The fix** (Run G; Run H on the committed build):

  | | before | with the fix |
  |---|---|---|
  | strip, flat normal (open / width / change per frame / toggles) | 59% / 4.5 px / 0.37 / 3.2% | 23% / 2.7 px / 0.22 / 10.5% |
  | strip, bumped | 72% / 4.0 px / 0.75 / 9.9% | 63% / 3.7 px / 0.81 / 15.8% |
  | SSR layer, stabilized | 0.303 / 0.592 | 0.303 / 0.592 (Run H 0.304 / 0.594) |
  | hit/miss changed per frame / on a boundary | 1.73% / 7.19% | 1.95% / 7.74% |

  The diagonal crack is gone (a faint vertical edge stays under the column); the flicker does not move. Frozen views
  (GPU, two captures each): only the ten `r_envprobe_debug 1` views differ beyond the noise, on large faces (up to 177.6
  against 0.6 at `flat5-grazing`). The developer: "no longer weird zigzag borders, but still flickering".
- **Side findings:** `ssr-walk` looked from knee height (fixed in R4); items on the floor bound leaf 0 (alias items got
  the lift in R9e, brush-model items the middle of their bounds in R6); the lamps' glow and `RenderCoronas` ("Still
  open").

### The view-vector fix (2026-12-15, fdf42b4a)

`brush-vertex.glsl` writes `vViewVec = -worldToView`, `entity-vertex.glsl` and `turbulent.vert` `uViewOrigin -
worldPos`, unnormalized (linear in the position, so exact; every reader normalizes). Test: no vertex stage normalizes
`vViewVec`. 3734 tests.

### R4: scene targets (2026-12-15, 70ebc65e)

- **Shipped:** Design E (optional attachments in `RenderTarget`; `R.RenderWorld` split into `RenderOpaque` and
  `RenderBlended`, so the draw buffers switch between them). The capture harness reads every setting back and fails on a
  mismatch (a swallowed `r_envprobe_debug 0` had poisoned R3's plain views); `CAPTURE_GPU=1`. Deviations: the
  world-space normal and the cost cuts (decisions); `surface.a` the fog factor. 3750 tests.
- **No pixel changes:** frozen views (GPU, two captures per build) all within the noise, `r_speeds` identical. Targets
  read back (10 views, 960 × 720, MSAA 4): rgb 0 wherever the weight is 0; the color minus the same view at
  `r_envprobe_strength 0` against the stored reflection: mean error 0.002 to 0.004 on metal and glass (8-bit rounding),
  0.009 to 0.024 where materials carry probe light; `rgba8` adds at most 0.0006.
- **Cost** (MSAA 4; `ssr on` ran the old march too, `ssr off` has no outputs):

  | View | view-vector fix on / off | first version on / off | shipped on / off |
  |---|---|---|---|
  | flat5-floor | 8.91 / 8.59 | 19.24 / 8.69 | 13.85 / 8.63 |
  | flat5-grazing | 8.93 / 8.69 | 19.08 / 8.59 | 13.63 / 8.55 |
  | metal-a | 10.36 / 9.52 | 21.34 / 9.43 | 15.59 / 9.51 |
  | startan3-wall | 8.57 / 8.50 | 18.77 / 8.53 | 13.41 / 8.55 |
  | support3 | 10.46 / 10.14 | 21.37 / 10.17 | 15.95 / 10.07 |

  The first version's 10.5 ms (page patched, flat5-floor / metal-a): the opaque pass's writes 3.5 / 4.5, the clear
  2.9 / 2.9, the resolve 3.2 / 3.0; four draw buffers all frame or the clear in the render pass within the noise: a full
  pass over a multisampled 1080p target is milliseconds on this GPU, by bytes. Shipped: **+4.9 to 6.1 ms at MSAA 4**;
  without MSAA **+0.25 to 0.44 ms** (flat5-floor 3.13 / 2.82, flat5-grazing 3.11 / 2.86, metal-a 4.02 / 3.75,
  startan3-wall 3.12 / 2.85, support3 3.53 / 3.09). Memory while on: 8.3 MB a target single-sampled at 1080p, about
  83 MB together with MSAA 4.
- **`ssr-walk` baseline at the corrected eye** (z 46.9; masks 55.5% and 17.2%): full 0.25 paused: ssr on/probes on
  0.853 / 0.965 / 1.041 / 1.122, ssr off/probes on 0.819 / 0.897 / 0.979 / 0.959, probes off 0.822 / 0.908 / 0.982 /
  0.976 and 0.822 / 0.909 / 0.983 / 0.976; quarter paused 2.769 / 3.417 / 3.387 / 3.710 and 2.763 / 3.403 / 3.375 /
  3.676; quarter running 2.781 / 3.431 / 3.403 / 3.741 and 2.770 / 3.415 / 3.389 / 3.695. SSR's share under its mask
  **+0.163**: R5's target.

### R5: the SSR pass (2026-12-15, 2636ff00)

- **Shipped:** Design F, with `r_speeds` sections per pass; model programs stop marching (liquids and glass kept the
  old march until R6). Without the developer, under the standing go.
- **Deviations:** (1) no spatial filter: built as a variant (3 × 3 neighbors on the same surface, from roughness 0.15 to
  0.4) and measured worse on every path, why not found; (2) history weight 0.95, not 0.9: camera still, 0.9 left 13.8%
  of pixel-frames changing by a level (1.9% without SSR), 0.95 8.8%, no clip at all 13.4% (the one ray is the noise);
  (3) the mid-frame resolve costs: the passes read color, emissive and depth, which the frame's end resolves again
  (2.5 to 4.1 ms at MSAA 4). 3760 tests.
- **The lamp turn** (world-stabilized; ≥ 4 / 8 / 16 the share of second differences that large):

  | | old march (run H) | R5 at 0.9 | spatial variant | **R5 at 0.95 (shipped)** |
  |---|---|---|---|---|
  | `default` mean / lower half | 0.973 / 1.126 | 1.066 / 1.312 | 1.089 / 1.356 | **1.004 / 1.188** |
  | SSR layer mean / lower half | 0.304 / 0.594 | 0.272 / 0.539 | 0.295 / 0.582 | **0.165 / 0.328** |
  | SSR layer ≥ 4 / ≥ 8 / ≥ 16 | 0.289 / 0.037 / 0.0034% | 0.346 / 0.018 / 0.0005% | 0.695 / 0.088 / 0.0057% | **0.042 / 0.002 / 0.0001%** |

  (`nossr` 0.941 / 1.064 throughout.) Hit/miss per frame 1.95% → 1.17%, on a boundary 7.74% → 2.75%; the strip open
  62.5% → 40.2% of row-frames, its width changing more (0.81 → 1.52 px a frame: a threshold on an averaged value); a
  montage shows R5's confidence as a smooth gradient that stays put. Still camera (0.1° over 100 frames): 0.317 at 0.9,
  0.302 without the clip, 0.198 at 0.95, 0.349 spatial (`nossr` 0.057). `ssr-walk` full 0.25 paused, SSR minus none
  (mean / lower half / probe mask): R4 0.034 / 0.068 / 0.061, R5 at 0.9 0.092 / 0.180 / 0.166, spatial 0.099 / 0.192 /
  0.178, **0.95 0.046 / 0.089 / 0.083** (the one level of chatter); probes off 0.000 to 0.002; quarter paused at 0.9
  0.012 (R4 0.007).
- **Cost** (`ssr on` / `ssr off`, against R4's `ssr on`):

  | View | MSAA 4: R5 | R4 | MSAA 0: R5 | R4 |
  |---|---|---|---|---|
  | flat5-floor | 21.10–21.16 / 8.76–8.85 | 13.72–13.97 | 7.09–7.17 / 2.44–2.60 | 3.08–3.17 |
  | flat5-grazing | 21.26–21.38 / 8.62–8.79 | 13.58–13.67 | 7.36–7.61 / 2.44–2.45 | 3.07–3.15 |
  | metal-a | 20.85–20.95 / 9.60–9.61 | 15.56–15.62 | 6.19–6.29 / 3.12–3.26 | 4.00–4.04 |
  | startan3-wall | 19.89–20.23 / 8.53–8.57 | 13.38–13.44 | 6.50–6.57 / 2.78–2.79 | 3.10–3.13 |
  | support3 | 21.31–21.37 / 10.21–10.24 | 15.87–16.02 | 5.76–5.90 / 2.81–2.86 | 3.49–3.57 |

  R5 over R4: +5.3 to 7.7 ms at MSAA 4, +2.2 to 4.3 at MSAA 0 (weight 0.95 the same: metal-a 20.93). Sections at MSAA 4
  (flat5-floor / metal-a / support3): `resolve` 3.50 / 4.14 / 2.48, `depth pyramid` 0.65 / 0.74 / 0.47, `march` 1.13 /
  0.78 / 0.38, `temporal` 0.32 / 0.30 / 0.20, `composite` 0.60 / 0.50 / 0.30, `write-back` 0.71 / 0.41 / 0.26; the
  opaque `world` 5.79 / 8.39 / 3.65 against 1.96 / 3.34 / 2.05 without outputs; at MSAA 0 the five draws 3.34 / 2.70 /
  1.80.
- **The developer's look** (2026-12-15): "I can confirm the SSR flicker to be gone, the effect is subtle and nice."

### R6: liquids, glass and removal of the old march (2026-12-15, eee1b403)

- **Shipped:** Design G: `ssr-trace.glsl` shared by both marches, the forward march without a roughness cap, the
  picture `ssr-source` (section `reflected picture`), `TransparentPass.MayMarchScreen`; glass swaps
  `lit + confidence × (screen × weight − reflection)` as the composite does, only with a probe.
- **Deviations:** (1) the march left `shadeBrushSurface` (`brush` would sample 17 textures; a chunk owns its uniforms,
  no `#ifdef`); (2) a picture of its own, made lazily (lit units, a cone of levels, a trust); (4) glass swaps at its
  weight; (6) **a bug older than R6: brush entities took the probes of the map's origin** (an inline
  submodel keeps world coordinates, origin 0 0 0 is rock on hw_doom), so no glass or door of hw_doom reflected; now the
  leaf at the middle of the bounds (`leafOfBrushEntity`); (7) a ray toward the eye is not traced (0.9 to 1.1 ms at
  `glass-pane` saved); (8) only what marches asks for the picture (hw_doom's slime does not reflect). 3756 tests.
- **Glass** (hw_doom; all its glass is `DEV_GLASS` in brush entities: transparent, refracting, reflectivity 0.6,
  roughness 0.1): at `pane-graze-near` (300 −870 72, yaw 250) SSR on/off changes 124,732 pixels by more than 6 (18,000
  before the fix); at `glass-pane` (300 −1000 70, yaw 180, head-on) the probe 135,000, SSR 1,011. **Water** (hw_e1m2,
  `water-graze-east` 420 0 220 pitch 10, `water-graze-north` 1200 −700 220 pitch 8 yaw 90): SSR darkens the far edge
  by the wall's base; R5's bright ellipses (ripples reflecting themselves through the last frame) gone.
- **Cost** (MSAA 0, SSR on):

  | Build | flat5-floor | metal-a | pane-graze-near | glass-pane |
  |---|---:|---:|---:|---:|
  | R5 | 7.35–7.79 | 6.31–6.46 | 9.36–9.70 | 11.35–11.62 |
  | R6, first build | 9.39–9.54 | 8.35–8.61 | 12.48–12.60 | 14.67–14.87 |
  | R6 with deviation 7 | 9.51–9.74 | 8.37–8.40 | 12.40–12.42 | 13.73–13.79 |
  | R6 final (deviations 7, 8) | 9.53–9.65 | 6.40–6.50 | 12.50–12.51 | |
  | variant: the picture, no march | 9.47–9.72 | 6.41–6.54 | 11.83 | |
  | variant: the picture without mips | 9.26–9.34 | | | |
  | variant: no picture | 7.54–7.56 | 6.43–6.64 | 9.65–9.68 | |

  MSAA 4: R5 21.47–21.76, 21.40–21.71, 25.93–25.99; R6 22.67–22.79, 21.50–21.51, 27.67–27.78. So **the picture's draw
  1.7 ms, its mips 0.3, the glass march 0.7** at a grazing pane (MSAA 0). Making the picture inside `Run()` instead
  gained nothing (9.51–9.53 at flat5-floor, 12.36–12.49 at the pane). The draw reads five full-resolution textures
  (about 66 MB a frame at 1080p).
- **Found:** R5 left non-refracting translucent surfaces and glass beyond `r_refraction_distance` without a screen
  reflection (open question 9), and opaque brush surfaces got a screen reflection without a probe (settled in R9c).

### R7: planar reflections of liquids (2026-12-15, f8137adf)

- **Shipped:** Design I for the world's liquids (`PlanarReflections`, `Camera.BeginMirror`, `R.RenderMirroredScene`,
  `Visibility.MarkRevealed`, `planar-reflection.glsl`; `r_planar_reflections` 1, `r_refractreflect_scale` 0.5,
  `r_planar_reflections_debug`); `capture.mjs`'s `CAPTURE_COMMANDS`; `gpu-bench` times the mirrored views apart.
- **Deviations:** (1) visibility by the union of the PVS of the leafs listing the plane's batches; (2) the lookup clamps
  at the picture's edges (a seam moving with every wave otherwise); (3) the picture not scaled by
  `r_envprobe_strength` (until R9c); (4) without a probe a liquid reflects where its picture has something; (5) a depth
  texture for the coverage; (6) shadows, point lights and static highlights on; (7) **a bug from R2:**
  `EnvProbeAtlas.copy` blitted from a read buffer of `NONE`, so since R2 no bake of a light state was ever saved out of
  or put back into its layer (`RenderTarget` now sets draw and read buffer); (8) entity light smoothing once per host
  frame (an entity drawn in a mirror eased twice as fast). 3772 tests.
- **Measured** (hw_e1m2): R7 with planar off is R6 (mean 0.004 levels at the spawn's world); views with a set camera
  match R6 exactly (no sub-pixel shift), so the mirrored view gives the camera back. **Cost** (MSAA 4): the mirrored
  view and compose **0.90 to 0.97 ms** a plane; the scene 0.15 to 0.5 ms above planar off (east 23.60–23.88 against
  23.34–23.37, north 24.10–24.38 against 23.75–23.96); CPU (`r_profile`) **2.3 to 2.8 ms** the mirrored view plus 0.6 to
  0.9 its visibility, against 0.02 off (a first bench had not shown the scene's part: east on 23.52–23.56, off
  23.28–24.54). hw_e1m2's sky scrolls with real time (two R6 captures differ by 253,000 pixels at `water-above`).
  Shadows and point lights off: 0.87 to 0.88 and 0.95 to 0.97 against 0.90 to 0.91 and 0.95 to 0.97 (open question 10:
  no cost). The underwater rule: `water-below` draws 83 calls as R6 (116 before the rule; no unit test, its only
  observable would be a mocked collaborator not called). At the spawn the hidden water cost a mirrored view (809 draw
  calls against 494; R9b).

### R8: planar reflections of glass and mirrors (2026-12-15, 243565e2)

- **Shipped:** the key (`reflect` then); the picture under every brush surface's reflection (lookup 64 × the key;
  `brush` at 16 samplers); world glass and mirrors and brush entities' chains split by plane; pictures kept per plane
  equation (`SamePlane`: normals within 1e-4, distances 0.25). `"reflect": 1.0` on `DEV_GLASS` in the developer's file
  (its normal map gentle: median tilt 1.6°, p90 3.2°).
- **Deviations:** every brush surface with the key (fork 2); planes by equation; the underwater rule liquids only; the
  key the distortion alone; the strength in the brush weight; (6) **a brush entity's plane takes its rectangle and
  leafs from its own faces:** found by the first GPU run (every plane of a glass box covered the entity's area; the
  client links no static brush entity, so their PVS union was empty and the mirrored view drew no world; a private
  method threw on the client's scoped view, now a module function). 3789 tests.
- **Measured** (hw_doom panes, paused): at `pane-graze-near` the near pane mirrors the courtyard (sky, hill, trees);
  `glass-pane` a strong mirror with the player's body in it. An opaque mirror (`FLAT_FLAT5_4` given the key in the page)
  works in the debug view (monsters standing on their reflections). Planar off draws R7 (0 pixels at `glass-pane` and
  `two-panes`, 5,872 at `pane-graze-near`, all animated sky and hills). Planar on: 173,891 pixels at `pane-graze-near`
  (mean 10.6), 675,401 at `glass-pane` (37.3). Frozen views cannot show panes (`capture.mjs` moves the client only).
  **Cost** (MSAA 4, scene + mirrored):

  | View | R7 on | R7 off | R8 on | R8 off | R8 mips on | R8 mips off |
  |---|---:|---:|---:|---:|---:|---:|
  | `pane-graze-near` | 27.82–27.85 | 28.08–28.10 | 28.61–28.98 + 1.14–1.19 | 28.06–28.14 | 28.56–28.95 + 1.34–1.35 | 28.04–28.08 |
  | `glass-pane` | 29.75–30.84 | 29.65–29.66 | 29.86–30.07 + 1.41–1.42 | 30.26–31.02 | 29.86–30.56 + 1.57–1.59 | 29.69–31.39 |

  **A pane's plane 1.14 to 1.42 ms**; planar off costs what R7 did. Mips at SSR's cone (variant): 0.16 to 0.20 ms a
  plane; `DEV_GLASS` at 0.1 reads level 2 to 3 (glossy; 15,194 pixels head-on), the 0.6 floor a soft wash (open question
  11, settled (b)).
- **Left:** four other box-to-leafs walks beside `collectLeafsOfBox` (`ClientEntities`, `EnvProbes`, `ServerArea`,
  `BSP38Loader`); the polish (B5) moved all but the server's onto it.

### R8b: planes without a picture fall back, and the blur (2026-12-15, ce69ccd4)

- **The cause, confirmed first** (offline over hw_doom's BSP and on the GPU): three of 11 `DEV_GLASS` entities (`*32`,
  `*33`, `*39`) have the middle of their bounds in the solid leaf 0 (no list, no fallback); every one of the 74 glass
  planes has probes in its own faces' leafs. `*39` is two panes (z 16 to 56 and 96 to 136, x 480 to 672, y −860 to
  −852), its middle in the wall between. A second cause: planes behind the camera took the budget (`*31` holds pane A
  at x 244 to 252 and pane B 700 units away); at four views the first six candidates were all outside the frustum.
- **Shipped:** a brush entity's planes take the probes of their faces' leafs (cached per entity until model, origin,
  rotation or the probes change); the frustum test of a plane's box; `RenderTarget` owns mip chains (SSR's picture moved
  onto it); the level `log2(max(roughness × REFLECTION_CONE_SPREAD × P[1][1] × picture height / 4, 1))`; liquids at 0.2.
- **Deviations:** the second cause fixed with the developer's go; liquids blur; premultiplied (a plain mix darkens
  blurred edges twice); no blur without a mip chain tried (the level runs 0 to about 4.6, a chain costs one mip pass and
  one trilinear read). 3798 tests.
- **Measured** (paused, 1280 × 720, `pane-graze-near`, `glass-pane`, `two-panes`, `through-glass`, `corner-panes` 620
  −1140 72 yaw 130, `window-39` 576 −980 72 yaw 90, hw_e1m2's two water views): `*39`'s windows without the picture now
  show their probe (a blue tint); the picture goes to the pane in view at every view; `glass-pane` glossy (level about
  3 at 720p); the water's mirror image soft (level about 4), R7's waterline spots filled. **Cost** (MSAA 4):

  | View | R8 on | R8 off | R8b on | R8b off |
  |---|---:|---:|---:|---:|
  | `pane-graze-near` | 28.71–29.21 + 1.18–1.19 | 28.38–28.41 | 27.98–28.04 + 1.31–1.34 | 27.92–28.21 |
  | `glass-pane` | 30.46–30.60 + 1.39–1.41 | 30.07–30.13 | 30.06–30.32 + 1.58–1.61 | 29.52–30.05 |
  | `two-panes` | 25.11–25.36 + 0.64 | 25.19–25.35 | 24.89–25.01 + 1.20–1.21 | 24.93–25.00 |

  **The mips 0.13 to 0.20 ms a plane.** At `two-panes` R8's 0.64 ms went to a plane behind the camera.
- **Left:** a world batch took the fallback of its lowest leaf even where that leaf had none, an entity's plane that of
  its lowest leaf with one; the polish (A7) gave batches the second rule.

### R9a: costs (2026-12-15, bbda3b7d; fix c2c53243)

- **Shipped:** (1) the end of an MSAA frame resolves depth only for an effect that samples it (today the underwater
  fog), section `msaa resolve`; (2) the SSR picture reads the composite only under MSAA (without it the write-back put
  it in the color already; coronas now in the picture too); (3) no screen-space reflection over a planar picture
  (`MayMarchScreen`, `entityMarchesScreen`; per draw, so the spots where a picture has nothing keep the probe without
  the screen); (4) `r_planar_reflections_blur` (default 0; removed by the polish).
- **Not built:** composing straight into the multisampled target (the forward march's picture needs the composite under
  MSAA); the pyramid from half resolution (changes pixels for part of 0.5 to 0.7 ms); fewer bytes for R4's outputs
  (4 bytes each already); a quarter-resolution or one-tap picture (changes pixels, loses the Karis weights).
- **Cost** (`flat5-floor` / `metal-a` / `pane-graze-near`):

  | Build | MSAA 4, SSR off | MSAA 4, SSR on | MSAA 0, SSR on | MSAA 0, SSR off |
  |---|---|---|---|---|
  | b0 | 9.33–9.36 / 10.12–10.59 / 12.92–13.13 | 23.01–23.23 / 22.28–22.34 / 28.84–29.62 | 9.76–9.85 / 6.52–6.65 / 12.60–12.70 | 3.08–3.13 / 3.32–3.36 / 4.06–4.08 |
  | b1 (cuts 1, 2) | 8.49–9.12 / 9.56–9.70 / 12.23–12.32 | 22.59–22.68 / 21.58–21.71 / 28.35–28.61 | 8.73–9.00 / 6.52–6.59 / 11.55–11.57 | 2.49–3.68 / 3.25–3.42 / 3.96–4.24 |
  | fork (on b1) | 8.43–8.86 / 9.76–10.15 / 12.08–12.14 | 20.42–21.74 / 20.38–21.47 / 23.41–23.46 | | |
  | oq12 (on b1) | | – / – / 26.92–28.05 | – / – / 11.01–11.25 | |
  | final | | – / – / 26.97–26.98 | – / – / 10.90–10.94 | |

  hw_e1m2's water (east / north, SSR on): b1 22.42–22.61 / 22.89–23.25 (MSAA 4), 7.42–7.61 / 7.62–7.82 (MSAA 0); oq12
  22.11–22.41 / 22.18–22.37, 6.94–7.23 / 7.14–7.15; final 22.25–22.48 / 22.53–23.05, 7.03–7.12 / 6.92–7.07. Cut 1
  **0.5 to 0.8 ms every MSAA frame**, cut 2 **about 1 ms** where the picture is made without MSAA, no march over the
  picture **0.3 to 0.6 ms** (up to 1.6 at the pane with MSAA). The mirrored views unchanged (0.7 to 1.2 ms). The fork's
  ~5 ms at the pane: the end's resolve, the composite read and the refraction copies (2 color, 2 depth) from a
  single-sampled target; its crops show the view model's edge stair-stepped over water and pane. Open question 12: at
  `pane-graze-near` the march replaced the mirror image with streaks over 113,589 pixels (by more than 8), 124
  head-on; the shipped build against the oq12 variant 62 pixels (the HUD clock) and 1.
- **Fix after the commit:** with the blur off the pictures sampled black until the cvar was toggled (a mipmapped filter
  with only level 0 allocated is incomplete); `RenderTarget` now sets `TEXTURE_MAX_LEVEL` 0 until the levels are filled.
  Every R9a shot had black pictures: the costs and the fork stand, open question 12 was looked at again in R9b.
  Confirmed by the developer on the GPU. 3804 tests.

### R9b: planar (2026-12-15, a895ca80)

- **Shipped:** `Visibility.#walkMarkedNodes` enters only marked nodes; the view's marking kept aside
  (`SaveMarking`/`RestoreMarking`) instead of marking the map again; `PlanarOcclusion` (`occlusion-box` program,
  section `planar occlusion`); the waterline fill in `samplePlanarReflection`.
- **Deviations:** (1) one query per plane and frame, guard 240 frames: answers came 25 to 31 frames late in headless
  Chromium and a 30-frame guard gave planes up just before their answer; (2) R7's "hidden" water at the spawn is in view
  (a strip in front of the stairs), the hidden case made at `spawn-low` (eye 276); (4) R9a's refraction copies not done.
  3816 tests.
- **Measured** (MSAA 4, paused; a CDP sampling profile at 100 µs and `r_profile`): at HEAD on hw_e1m2's water
  `MarkRevealed` 0.67 to 0.76 ms (the walk 0.62 to 0.71), the view's re-mark 0.43 to 0.54, `FrameUniforms.Upload` 0.32
  to 0.37, draws 0.68 to 1.31, the PVS union 0.04 to 0.16; at hw_doom's panes `MarkRevealed` 1.34 to 1.45, the re-mark
  0.91 to 1.05 (4108 leafs), draws 1.9 to 3.1. A plane's CPU:

  | View | HEAD | walk fixed | + marking kept |
  |---|---|---|---|
  | hw_e1m2 `water-graze-east` | 3.85 | 2.55 | |
  | hw_e1m2 `water-graze-north` | 2.94 | 2.41 | |
  | hw_e1m2 `spawn` | 2.82 | 2.03 | 1.86 |
  | hw_doom `pane-graze-near` | 7.81 | 5.18 | about 4.6 |
  | hw_doom `two-panes` | 6.37 | 4.77 | 3.86 |

  After both, `MarkRevealed` 0.12 to 0.56 ms, the re-mark gone. Hidden water at `spawn-low`: HEAD 1.8 to 2.0 ms of CPU,
  R9b none (choosing 0.19 ms, queries 0.04 CPU and 0.11 GPU); the queries 0.01 to 0.07 ms CPU and 0 to 0.16 GPU at every
  view. Open question 12 again (picture showing): 30,374 pixels by more than 8 at `pane-graze-near` (11,285 by more than
  24), 2,640 head-on. The waterline (`water-graze-north`, debug): near-black pixels 4,252 → 1,411; panes 1,351 pixels by
  more than 8 at `pane-graze-near`. The developer's spots: unchanged (all four items older than R9b). The PVS union per
  plane (0.01 to 0.16 ms) was left uncached; the polish (P3) caches it per mirror for two frames.

### R9b2: the developer's planar items (2026-12-16, 9bf4ec94)

- **The causes first** (GPU, HEAD, paused, 1280 × 720, MSAA 4): the left window is `*31`'s pane A (leaf 1845, probes [51
  7 57 61 8], fallback 9) and did take its probe: `r_envprobe 0` 67.3 → 65.3 (the probe added 2 levels),
  `r_envprobe_occlusion 0` 67.3 → 72.1 (107.9 after the fix), its mirror image a dark room (48.8); probe #7 (560 −1936
  120, a covered room 850 units south) took all the weight, and no probe had the sky. Item 4: the grid is neutral (style
  0 at 255 255 255 at both spots, offline from the BSPX lump); `r_envprobe_ambient 0` takes the blue off; #7's ambient
  cube (−z 0.00 0.00 0.54) and at the corridor the blind fallback #46 (−360 −876 37, −z 0.20 0.20 0.56).
- **Shipped:** the sky in the bakes (drawn with its depth, then the alpha cleared to −1, `PROBE_FAR_MARK`;
  `envprobe-compose.frag` makes a negative alpha infinitely far); `r_planar_reflections_distance` (1024 then, 512 now;
  per fragment a fade over the last quarter, per plane no candidate wholly beyond it); `PlanarFade` and `AdvanceFades`
  (0.3 s, at most budget + 1, a step at most 0.1 s); the holder's advantage 1.5; `pictureCovers` (the screen march under
  a fading or far picture); `shadeBrushSurface`'s screen weight is the probe's share. 3824 tests.
- **Measured:** left window 67.3 → 90.8 with the sky (the probe adds 25 levels where it added 2), mirror image 48.8 →
  142.4; the right windows (with the picture) 137.7 → 134.4; courtyard probes' cubes gain the sky (#8 +z 0.00 → 1.52
  1.51 1.67). Distance at the window spot (normal view, pixels by more than 8 against no limit): 127 at 1024, 10,555 at
  512, 94,338 at 256 (mean 125.1 → 115.3, the probe instead). Fades (a key bound to the budget): a picture partly faded
  in 654 ms after the key (68.9), full at the next shot (96.3); the losing plane kept a dimmer picture (91.0) while
  fading. The developer (2026-12-16): "I like it a lot so far".

### R9c: look and correctness (2026-12-16, 1703525b)

- **Shipped:** glass behind glass (`PlanItemRects`, `PlanSceneCopies`, `SharesCopy`, `TransparentKind.EntityGlass`,
  `collectEntityGlassPlanes`); the strength over the whole reflection and the `hasEnvProbe()` gate; `r_envprobe_max`
  128; `uRefractionFade` on the glass march; the picture's level 1 weighted by brightness (replaced in R9d step 2);
  `bindForUpdate`.
- **Deviations:** fork 1 first made 16, 11 and 15 copies a frame at three hw_doom views (HEAD 2): 3, 2 and 3 after the
  two sharing rules; a model without a draw chain is no item. 3841 tests; the bind-cache test fails on HEAD.
- **Measured:** offline (`measure-probe-influence.mts`, hw_doom): 64 probes 809 empty lists, 34 cut, fallback 24.4%,
  1.6% switching; 128: 373, 68, 14.7%, 0.9%. A cell around each probe did worse: at 64, cells of 256, 320, 384 give
  54.4% (6.3% switching), 46.7%, 40.5%; at 128, 256 and 320 give 29.9% (3.2%) and 23.2% (2.4%). On the GPU (HEAD
  9bf4ec94 against R9c, paused 1280 × 720, MSAA 4): glass behind glass at 180 −960 110, angles −2.1 −63.4 0: the far
  window drawn (23 of 3600 pixels differ from `r_refraction 0`; HEAD 1289, mean 78.3 → 83.0, the window missing); copies
  2 → 3. Probes 64 → 128 (hw_e1m2 81): the corridor spot lists #71 (−196 −1279 136), warm (−z 0.46 0.35 0.22); the
  window [7 72], the axe's handle 109 81 96 (purple) → 126 97 87. The blur in motion (paused strafes at 1 unit a frame,
  960 × 600 read at half size; blur 1 minus blur 0, planar mask / blur mask): window path HEAD −3.514 / −0.411, R9c
  −0.790 / −0.503; water HEAD −0.130 / −0.128, R9c −0.287 / −0.079: no flicker added in either build, so the developer's
  flicker did not show.

### R9e: the probes (2026-12-16, 5a9455a2)

- **Step 1, measured first** (HEAD 1703525b; the five spots: A −670.8 −1495.3, B −352 −1616.6, C −1154 −15.1, the
  corridor and the window): the grid is neutral at all five (A 203 204 199, B 130 129 122, C 169 171 163, the other two
  264 263 263); hw_doom is lit with `bounce 1` and surface lights. A, B and C take probes in the slime trench beside the
  walkway (#75 at −360 −1727 16, #81, #88; cubes green, #88's mean 0.03 0.17 0.02), whose boxes reach through the
  walkway and which cannot see the point; B's list is cut to `[75]` though #77 (94 units, warm) sees it. The ratio put
  the probe's chroma on the grid's brightness: at B the axe's ambient 0.21 1.13 0.14 on +x, 10.7× more green. Cause:
  both, the ratio more (worst tint 9.8, 9.7, 7.0 with the leaf's probe, 2.0, 1.5, 1.8 with the nearest visible one).
  Over the map it is the ratio: 21.7% of 5369 hw_doom floor points tinted more than 2× with the leaf's probes, still
  19.6% with the nearest visible probe (p95 7.3 and 12.8); hw_e1m2 99% (median 2.77). Model light (tint: worst over six
  axes of max/min color over the grid's):

  | Mode | hw_doom >2 / >4 / p95 | hw_e1m2 >2 / p95 | Ambient brightness / the grid's |
  |---|---|---|---|
  | ratio as before (rgb over luminance) | 21.7% / 9.1% / 7.28 | 99.3% / 4.63 | as the grid |
  | brightness only | 0 / 0 / 1.00 | 0 / 1.00 | as the grid |
  | per channel | 8.9% / 2.4% / 3.02 | 0 / 1.56 | as the grid |
  | the cube on top of the grid | 0.4% / 0 / 1.31 | 0 / 1.16 | hw_doom median 1.27, p90 1.85, p99 2.60; hw_e1m2 1.09 / 1.17 / 1.27 |

  Probe choice (hw_doom / hw_e1m2): the strongest probe cannot see the point at 26.2% / 18.0% with the lists, 13.2% /
  12.2% weighed per pixel by influence × 1/distance², 0% with the nearest 1 or 3 visible (2.8% / 3.8% see none).
  Neighbors 32 apart whose ambient jumps by more than half the grid's: 3.5% / 1.0% before, 1.6% / 0.3% per pixel, 1.2%
  / 0.7% nearest 3, 4.8% / 2.8% nearest 1.
- **Shipped:** brightness-only `envProbeAmbientRatio`; `EnvProbePlacement.NearestVisible` (nearest first, PVS before a
  trace, at most 16 traces, weights ∝ 1/max(distance, 16)²), `EnvProbeEntityChoices` (kept until an 8-unit move, a point
  in a solid leaf lifted 16), `uEntityProbeWeights`. Fork 2 cut back to models only before building. The trace cap
  finds 3 probes at 60.8% / 56.8% of points (67.6% / 56.8% uncapped; none at 3.0% / 3.8%), 9.8 / 5.8 traces, about
  80 / 43 µs a choice (without the PVS test 50.6 / 39.9 traces).
  3852 tests.
- **Verified** (GPU, paused 1280 × 720, MSAA 4): the axe at A binds [5 2 77] (was [112 82 81 75 …], #75 0.93 blind), B
  [77 76 5], C [89 4 116], the window [9 8 13]; its handle A 40 102 22 → 107 90 70, B 104 136 61 → 155 127 98, C 87 132
  52 → 137 117 89 (without probes 102 86 67, 158 130 100, 139 120 92); the biosuit at C 72 153 31 → 62 84 33. The ratio
  is neutral in every direction; the shaping stays (B +z 1.51, −z 0.71; the window +z 1.99, −z 0.39). HEAD against R9e
  differs on 5.4 to 8.2% of the views with the axe, 0 to 0.14% without; the water 0.12% (models only).

### What actually shipped in Phase R9d (2026-12-17 to 2026-12-18)

#### Step 1: the reflected player's weapon (31d86804)

- **Cause, confirmed on the GPU first** (HEAD 3a52ce7f, hw_doom, eye 300 −1000 70 yaw 180 at pane A): in first person
  every mirrored view got the body (`progs/player.iqm`) but not the axe hanging on it (`progs/p_axe.iqm`), the view
  neither; in the chase view both. `#emitEntities` skipped the view entity before `#stageOrDefer`, so the body never got
  the pass's `emitSerial` and `#emitAttachedEntities` kept out what hangs on it.
- **Shipped:** `ClientEntities` places the body without staging it in first person (`#hideBody`), resolves what hangs
  on it at any depth (`hangsOn`, not the chain's root: a body riding on something keeps its weapon out of the view),
  `getHiddenBodyEntities()`; `PlanarReflections.#collectEntities` appends them (its copy of the body's checks gone).
- **Verified:** first person every mirrored view gets body and axe; chase view unchanged. Stills without the view
  model: 913 pixels differ, mostly the reflected axe (two captures of one build 255 and 265). 3855 tests.
- **Left open:** the body's own handler in first person (the developer's call), and a temp entity with a parent
  dropped silently (both in "Still open").

#### Step 2: the flicker walking toward a window (measured; 69f04fb0, 07294c85)

- **Measured** (HEAD 31d86804, 960 × 600, MSAA 4, full size, paused, clock pinned; the walk now
  `paths/window-walk.json`: from the developer's spot to 16 units before the pane, 1 unit a frame, 167 frames, one
  mirrored view a frame, `*39`'s front plane). The window is `*39`'s pane at y −852 (180 units ahead), not `*31`'s.
  Planar mask (26% of the screen): planar off 3.35, blur 0 4.33, blur 1 3.66; debug (picture alone) 4.90, with blur
  3.92; per pixel 7261 more than 5 levels with blur 0, in fine wavy stripes over the pane (25 with the blur); three runs
  within 0.03. Variants (in the page's memory only):

  | Variant | blur 0 | blur 1 |
  |---|---|---|
  | `reflect` 1.0 (the developer's then) | 4.33 (+0.98) | 3.65 (+0.31) |
  | `reflect` 0.5 | 4.01 (+0.67) | 3.53 (+0.19) |
  | `reflect` 0.25 | 3.76 (+0.41) | 3.44 (+0.09) |
  | `reflect` 0, a flat mirror | 3.43 (+0.08) | 3.33 (−0.02) |
  | the picture at full size (`r_refractreflect_scale 1`) | 4.60 | 3.61 |
  | the glow at 1 (`r_envprobe_emissive 1`) | 4.00 | 3.48 |

  The distortion is the cause, the lamps' brightness makes it show. At 4 units a frame the lamps' lines split, appear
  and vanish with the blur off, swim as a soft glow with it on. `DEV_GLASS` is 1 texel per unit; its tilt's standard
  deviation 0.024, changing ~0.009 per texel; the lookup moves ~2 × 64 × 0.009 ≈ 1.15 units per unit of glass. Offline,
  head-on, the warp folds (Jacobian ≤ 0) on 18.9% of the glass at 72 units and 29.4% at 170 at 1.0; 3.0% / 8.3% at 0.5;
  0.1% / 0.7% at 0.25. A liquid's smooth waves do not fold at 64. Running game: blur 0 4.35, blur 1 4.20. **The metric
  scores a swimming glow lower than a moving line**, so it says the blur helps where the developer saw more flicker:
  the frames, not the numbers, decide. **Not kept:** reading at least at the level a pixel's lookups cover (4.31
  against 4.33: folding bunches lookups instead of scattering them).
- **Settled** (decisions): `DEV_GLASS` at 0.1 in the developer's file, the docs' guidance.
- **The blur's levels** (asked whether the blur is the bloom's algorithm: it was not; a box level averages a block fixed
  to the grid, so a line crossing a block border moves its light in a step): every level from the one below with the
  13-tap filter of Call of Duty: Advanced Warfare (`planar-downsample.frag`, level 1 weighted by brightness), drawn into
  a scratch target at level 1's size and blitted into the picture (`#downsampleLevels`); on by default. **Two WebGL 2
  traps:** a level of a mutable texture is attachable only inside its sampled range, and a draw sampling it then is a
  feedback loop (the SSR pyramid narrows its range only because `texStorage2D` made it immutable), hence the scratch
  target; and **ANGLE's Vulkan backend rebuilds a mutable texture's image at each change of its level range** (+2.3 ms
  in the mirrored views and +3.5 to 4 ms in the scene in the first build). Cost (MSAA 4, scene + mirrored):

  | View | blur off | blur on, first build | blur on, shipped |
  |---|---|---|---|
  | window-walk (610 −780 24, yaw 269.9) | 26.0–26.2 + 1.03–1.05 | 29.7–30.4 + 3.31–3.32 | 25.97–26.02 + 1.35–1.36 |
  | pane-fills-screen | 26.7–27.2 + 1.38–1.39 | 30.1–30.8 + 3.72–3.97 | 26.57–26.65 + 1.72 |
  | two-panes | 21.5–21.6 + 1.02–1.03 | 25.2–25.9 + 2.90–3.23 | 21.34–21.53 + 1.34–1.37 |

  **0.31 to 0.33 ms a plane.** R9c's level 1 probably paid the rebuild too (not measured, the path is gone). Verified on
  SwiftShader (no WebGL error) and in the GPU bench's stills (soft pane reflection, the lamps smooth streaks). The walk's
  metric was not taken again. 3855 tests.

#### Step 2b: tuning and the material keys (b6a81760)

The distance 512 (fade 384 to 512) and the three keys renamed (decisions); the uniforms followed (`uProbeLight`,
`uSpecularFactor`). 3857 tests.

#### Step 3: sprites in the mirrored view (fe40fb71)

- **Shipped:** `TransparentPass.RenderSprites(entities)` (sorted, the pass's sprite state: premultiplied blending, no
  depth writes; leaves blending off and depth writes on; `r_speeds 2` section `sprites` under the mirrored view), called
  by `R.RenderMirroredScene` after the opaque scene (the bake unchanged: no sprites in probes).
  `SpriteModelRenderer.#viewFromCamera` builds the quad on a roll-free basis from the mirrored forward (`#viewAlong`):
  the mirrored camera's own basis is left-handed, so a quad on it winds as in the view, is culled, and stands the wrong
  way up. The view's roll is not carried into the mirror. Tests' projection moved to `test/support/projection.ts`. 3865
  tests.
- **Verified** (GPU, `capture.mjs` with `CAPTURE_GPU=1`, a Sonnet subagent): hw_e1m2 under the flames at 1360 936 310
  and 1616 936 310; with `r_planar_reflections_debug 1` and the blur off (1616 1180 230, angles 44 270 0) a flame hangs
  in the water tip down and animates; with the blur a blurred orange glow; `r_planar_reflections 0` none. No GL errors.
  At the default settings the flame does not show in the composite (dark water). Not checked: a sprite in a window or
  mirror (none on hw_doom), motion.
- **Left open:** the cost; the other kinds not in a mirrored view; sprites only the reflection would show.

#### The picture's bumps (uncommitted)

- **Built:** `r_planar_reflections_bump` (default 1; removed 2026-12-18, the bumps permanent) and its uniform
  `uPlanarReflectionBump` (for `brush`, `brush-refract`, `turbulent`, written by `PlanarReflections.bind`; removed
  with it); `planarReflectionBump` reads the
  picture twice at `max(level, PLANAR_REFLECTION_BUMP_LEVEL)` (3), at the fully bent point and at the own pixel,
  unpremultiplied, adds their difference weighted by the lesser coverage, floored at 0. Liquids unchanged
  (`bumped` false), skipped without `mirrorDistort`. The own pixel projected once for this and the waterline fill.
- **Compared and removed:** mode 2, the picture times the luminance ratio of the probe along the bumped and the face
  normal (clamped 0.25 to 4, a second probe read).
- **Verified** by the developer on the GPU, both modes, by eye. **Not measured:** the cost, the walk's flicker; level 3
  is a first guess.

### Scratch, not kept

Every session kept its builds, runs and scripts in a scratch directory outside the repository; all existed on 2026-12-18
(about 5.4 GB) and may be deleted: nothing open depends on them. The one file an open step needs was promoted untested:
R9d's walk, `scripts/renderer-capture/paths/window-walk.json` (from `r9d/scripts/path-walk-near.json`).

- `~/.cache/claude-scratch/5164e0f6/` (2.4 GB): the turn investigation and R4 to R6. World-stabilized measures
  (`turn-capture.mjs`, `stabilized.mjs`, `boundary.mjs`, `strip.mjs`, `stabcrop.mjs`, `flips.mjs`, `still-hist.mjs`),
  CPU replays of the march (`march-replay.mts`, `trace-strip.mts`), a diagnostic tree with `r_envprobe_debug` 6 to 17,
  R4's target read-back (`readback-targets.mjs`), R5's section timer, R5's spatial filter variant, builds, runs A to H,
  frozen views. Copied for R6 and R7 to `~/.cache/quakeshack-reflections-scripts/`; scratch, not kept.
- `~/.cache/claude-scratch/c3df9dae/` (R7), `f1e59f35/` (R8: the smoke with `SMOKE_MIRROR`, `run-lib.sh`, the mips
  variant `r8-mips.patch`), `r8b/` (`entity-probes.mts`, the planes and probes of brush entities), `r9a/`, `r9b/`
  (`cpu-profile.mjs`), `r9b2/` (`investigate.mjs`, `fade.mjs`, `grid-points.mts`, `leaf-probes.mts`), `r9c/`
  (`motion-blur.mjs`, a strafing fork of `motion.mjs`; `cell-influence.mts`), `r9e/` (`spots.mjs`, `dump-cubes.mjs`,
  `model-light.mts`, `cap.mts`), `r9d/` (2.1 GB: `weapon.mjs`; `motion-walk.mjs`, a fork of `motion.mjs` with planar
  settings that names the removed `r_planar_reflections_blur` and the old `reflect` property; `flickermap.py`,
  `fold.py`, `footprint.patch`): scratch, not kept.

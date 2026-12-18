# Reflections rework: probes blended per pixel, SSR as a screen pass

## Status

Branch `reflections` (engine; id1 is not touched). Plan written 2026-12-14.
**Done: Phase R0 (measure first, committed f4e08b32), Phase R1 (cleanup, committed 2f16760f), Phase R2 (the probe
atlas and a flicker measure that sees SSR, committed 1f3ca5c1), Phase R3 (influence boxes, 2026-12-14, committed on
`reflections`).**
**Turn-flicker investigation: done (2026-12-15), cause agreed with the developer.** See "Investigation: reflections
flicker while only turning", its "Analysis (2026-12-15)" and "What shipped: the view-vector fix (2026-12-15)" at the
end of the log. Two findings: (1) the dark crack under the lamp column was mostly a **vertex-stage bug**: `vViewVec`
was normalized per vertex and interpolated, so on large faces the fragment's view direction was off (2.26° there) and
reflected rays bent behind the column. **Fixed and committed on its own** (fdf42b4a, 2026-12-15, verified: frozen views on the
GPU, the developer's smoke test). (2) The **flicker while turning** is SSR's per-pixel binary hit/miss decision on
the bumped floor, never averaged by `r_ssr_temporal`: R5's job, as designed.
**Phase R4 (scene targets, no composite): done (2026-12-15), committed on `reflections` (70ebc65e).** No pixel
changes; made cheaper after its first measurement (`reflection` in `RGBA8`, the outputs not cleared, the sky writes
them): still **about +5 ms of GPU time a frame at MSAA 4, 1080p** on the Radeon 890M (+0.25 to 0.44 ms without MSAA).
**Phase R5 (the SSR pass): done (2026-12-15), committed on `reflections`**, decided and verified on the GPU without
the developer (their standing go: commit each phase once confirmed to work, go on in the same session). Opaque
surfaces reflect this frame's screen (`ScreenSpaceReflections`); liquids and glass keep the old march. The lamp turn's
visible jumps are gone (SSR layer ≥ 8 levels 0.037% → 0.002%), a one-level shimmer stays. **The developer's look
(2026-12-15): "I can confirm the SSR flicker to be gone, the effect is subtle and nice."** Still open for them: **the
cost**: SSR on is 20 to 21 ms of scene GPU time at MSAA 4 against 8.5 to 10 off (R4's outputs, a 2.5 to 4 ms
mid-frame resolve, 1.6 to 3.4 ms of passes), 6 to 7.6 against 2.4 to 3.3 at MSAA 0; the cuts and the one fork
(blended passes without MSAA while SSR is on) are in R5's "Left open" 1.
**Phase R6 (liquids, glass and removal of the old march): done (2026-12-15), verified on the GPU, committed on
`reflections`** under the standing go. Liquids and glass trace their rays through this frame's depth pyramid and read
a picture of the opaque scene (`ssr-source`), made only when something that marches is in view; `ReflectionHistory`
and `r_ssr_temporal` are gone. On the way: brush entities took the probes of the map's origin (rock on hw_doom), so
no glass or door of hw_doom reflected anything before R6; fixed. **Cost:** the picture is about 2 ms at 1080p without
MSAA (1.7 draw, 0.3 mips) in frames with glass or a reflecting liquid in view, the glass march 0.7 ms at a grazing
pane (R6 "Left open" 1). **For the developer:** a look at the glass (hw_doom, `pane-graze-near` 300 −870 72 yaw 250)
and the water (hw_e1m2), in motion; open question 9 (glass beyond `r_refraction_distance` does not march).
**Planar reflections added to the plan (2026-12-15, the developer's decision):** a render of the scene mirrored about
a plane becomes the base under SSR for liquids, and for glass and mirrors that opt in (Design I). Tuning moves from R7
to R9; the logs before this date call it R7.
**Phase R7 (planar reflections of liquids): done (2026-12-15), verified on the GPU, committed on `reflections`** with
the developer's go. The world's liquids reflect a picture of the scene mirrored about their plane (`PlanarReflections`,
`Camera.BeginMirror`, `R.RenderMirroredScene`), the base under SSR; `r_planar_reflections` (1),
`r_refractreflect_scale` (0.5), `r_planar_reflections_debug`. **Cost:** about 1 ms of GPU and 3 ms of CPU a plane at
1080p (R7 "Left open" 1); shadows and point lights in the mirrored view cost nothing measurable (open question 10:
kept on). **A bug from R2 fixed on the way:** no probe bake was ever copied into or out of the atlas
(`RenderTarget`'s read buffer, R7 deviation 7). **For the developer:** a look at hw_e1m2's water in motion (the
waterline spots, R7 "Left open" 3), and open question 8's likely cause, found by reading the code (the probe bake never
draws the sky).
**Phase R8 (planar reflections of glass and mirrors): done (2026-12-15), verified on the GPU, committed on
`reflections`** with the developer's go. A brush surface whose material has the new `reflect` key (DarkPlaces'
`dp_reflect`, its distortion only) reflects the picture of its plane, of the world or of a brush entity, and brush
entities' liquids get theirs; `brush` is at WebGL 2's 16 samplers. A pane's plane costs 1.1 to 1.4 ms of GPU at 1080p;
planar off costs what R7 did. The GPU runs found that **the client links no static brush entity into the BSP** (their
leafs are empty), so a plane's leafs now come from its own faces (R8 deviation 6). `"reflect": 1.0` was added to
`DEV_GLASS` in the developer's `test.qsmat.json` (that key only, with their go; not committed).
**The developer's review of R8 (2026-12-15), decisions "R8's review":** open question 11 settled (the picture gets the
blur at SSR's cone), and a bug they saw: panes without a picture this frame reflected nothing.
**Phase R8b (planes without a picture fall back, and the blur): done (2026-12-15), verified on the GPU, committed on
`reflections`** with the developer's go. The bug had two causes, both confirmed on the GPU before any change: a brush entity's
probes came from the one leaf at the middle of its bounds (rock for hw_doom's `*32`, `*33`, `*39`: no probe, so its
windows reflected nothing without the picture), and the picture went to planes behind the camera (`Camera.ScreenBounds`
counts a box with a corner behind the eye as the whole screen; decisions "R8b's forks" 1). Now a brush entity's
planes take the probes of the leafs their faces lie in, a plane is a candidate only where its faces are in the
frustum, and the picture is mipmapped (`RenderTarget`'s mip chain, SSR's picture moved onto it too) and read at the
cone of the material's roughness, liquids at theirs ("R8b's forks" 2). **Cost:** the mips 0.13 to 0.20 ms a plane.
**A running `vite build --watch` has to be restarted** to find the new chunk `include/reflection-cone.glsl`.
**R9 is split in three (2026-12-15, the developer): R9a costs, R9b planar, R9c look and correctness, then the PR.**
**Phase R9a (costs): done (2026-12-15), verified on the GPU, committed on `reflections`** with the developer's go. Shipped: the end of an MSAA frame resolves the depth only for an effect that samples it (0.5 to 0.8 ms every MSAA
frame), SSR's picture reads the composite only under MSAA (about 1 ms where glass or water is in view), and **no
screen-space reflection over a planar picture** (open question 12, the developer's call: the march put streaks over
the mirror image at a grazing pane; 0.3 to 1.6 ms). The MSAA fork was measured (1 to 5 ms) and declined: every opaque
silhouette against water or glass loses its anti-aliasing. **During R9a the developer had the planar blur switched
off** (`r_planar_reflections_blur`, default 0), suspecting it of a new flicker: **confirmed after the commit, the blur
off cured it** (decisions "R9's scope" 4); R9c tries a Karis-weighted first level before it comes back on. **Bug
found after the commit (the developer): with the blur off the planar pictures sampled black** until the cvar was
toggled (their levels were never filled, so the texture was incomplete). Fixed in `RenderTarget` (R9a's "Fix after
the commit"), **confirmed by the developer on the GPU and committed on `reflections`**; it also means open question
12's shots showed no mirror image (decisions "R9a's forks" 2), to be looked at again in R9b.
**Phase R9b (planar): done (2026-12-15), verified on the GPU, committed on `reflections`** with the developer's go.
Open question 12 looked at again with the picture showing: the decision stands. A plane's CPU went from 2.8 to 7.8 ms
to about 2 (water) and 3.9 to 4.6 (hw_doom panes): the visibility walk visited every node of the map, once per
mirrored view and once more for the view's re-mark (`Visibility`), now it skips unmarked nodes and the view's marking
is kept aside. Hidden planes are found by occlusion queries (`PlanarOcclusion`, asked every frame, answers a frame or
more late) and get no mirrored view. The waterline spots are filled from the surface's own pixel of the picture.
**The developer's items (2026-12-15, during R9b), decisions "The developer's items":** a pane without a picture that
reflects nothing, a switch to the probe beyond a distance, a fade between probe and picture, and models lit blue at two
hw_doom spots. All four are older than R9b (the same in HEAD on the GPU).
**Phase R9b2 (the developer's planar items): done (2026-12-16), verified on the GPU and smoke-tested by the developer
("I like it a lot so far"), committed on `reflections`** with the developer's go. Decisions "R9b2's forks". Item 1: the left window did
take its probe, but no probe had the sky (open question 8, moved here): a bake now draws the sky with its depth and
gives it the infinite distance, and the window gains 25 levels from its probe where it gained 2. Item 2:
`r_planar_reflections_distance` (1024), the picture fading to the probe over its last quarter, a plane wholly beyond
it no candidate. Item 3: a picture fades in and out over 0.3 s, a plane that loses it in view keeps it while it fades
(one mirrored view over the budget), and a plane that has it keeps it until another scores 1.5 times as much; the
screen march refines the probe's share under a fading or far picture. Item 4: no code, the light grid is right; the
blue is the ambient cube of probes from other places, for R9c (open question 13).
**Phase R9c (look and correctness): done (2026-12-16), verified on the GPU, committed on `reflections`** with the
developer's go. Decisions "The developer's item for R9c", "R9c's forks" and "R9c, settled along the way". **Glass
behind glass:** a refracting item gets a scene copy of its own where its rectangle overlaps one drawn earlier with the
same copy (unless each lies behind the other's plane), and a brush entity's refracting glass is drawn per facing plane,
back to front: the far window seen through a pane is drawn again (HEAD left it out), for one copy more at that view
(2 → 3). `r_envprobe_strength` scales the whole reflection; without a probe a surface reflects its picture and never
the screen (R6 "Left open" 6). `r_envprobe_max` 128 (open question 5): the models at both of the developer's spots are
lit by probes near them (open question 13). Far glass's march fades with the refraction (open question 9). The planar
picture's level 1 is weighted by brightness, but the flicker did not show in either build, so
`r_planar_reflections_blur` stays 0 (the developer's look, below, kept it there). A latent bug fixed on the way: a texture
update after a cached bind could change another unit's texture (`GLRenderTexture.bindForUpdate`).
**The developer's look at R9c (2026-12-16, decisions "The developer's look at R9c"):** walking toward a hw_doom
window shows a strong flicker with `r_planar_reflections_blur 1`, and less of it without the blur: **the blur's
default stays 0**, the flicker's cause not looked at. With `r_envprobe_max 128` (now in their config), models are
still lit in a wrong color at three other hw_doom spots; their suggestion: the probe's cubemap on models, on top of the
light grid, instead of the ambient cube's ratio.
**Change of order (2026-12-16, the developer, decisions "Probes before R9d"): the probes come next, as Phase R9e on
this branch, before R9d and the PR**; they no longer go to a follow-up plan. R9e: models lit in a wrong color at three
hw_doom spots with 128 probes, which probes a leaf takes (open question 7) and how models take light from probes (the
developer's suggestion: the probe's cubemap at the model's normal, on top of the light grid; open question 13).
Measured first, the forks brought to the developer before anything is built.
**Phase R9e (the probes): done (2026-12-16), verified on the GPU, committed on `reflections` (5a9455a2) and pushed** with the developer's go.
Decisions "R9e's forks"; R9e's log. The cause at the three spots was both: the leafs take a probe in the slime trench
beside the walkway (green, its box up through the walkway, blind to the point), and the ratio put the probe's color on
the grid's brightness; over the whole map the ratio is the larger part (hw_e1m2: 99% of its floor tinted more than 2×).
Models now take the brightness of the ambient cube only, the color the grid's, from the 3 nearest probes that see
their lighting point (`EnvProbeEntityChoices`, `EnvProbePlacement.NearestVisible`). Surfaces keep their lists (open
question 7 stays open for reflections).
**A bug found by the developer (2026-12-17, decisions "The reflected player's weapon"):** in first person the
player's reflection has no weapon. Goes into R9d as its first step, committed on its own.
**Phase R9d, step 1 (the reflected player's weapon): done (2026-12-18), confirmed and verified on the GPU, committed on
`reflections`** (R9d's step 1 log): in first person the emit pass now resolves what hangs on the hidden body
(`ClientEntities.getHiddenBodyEntities`), and the mirrored views draw it with the body.
**R9d, step 2 (the flicker walking toward a window): measured, cause found, stopped at a fork (2026-12-18)**, decisions
"R9d's flicker: the fork", open question 14: the window is `*39`'s `DEV_GLASS` pane; its normal map at `reflect` 1.0
folds the planar picture, so the lamps behind the camera become caustic lines that re-form with every step. Nothing of
step 2 is built (a footprint guard was measured without effect and not kept).
**R9d, step 2: done (2026-12-18), committed on `reflections`** with the developer's go (R9d's "the blur's levels"
log). The fork (open question 14) settled with option 1: `DEV_GLASS` at `reflect` 0.1 in the developer's file, and
the docs say how far a detailed normal map may shift the picture. The blur's levels are made with the bloom's
13-tap downsample, which the developer found "MUCH better", and the blur is on by default again; 0.31 to 0.33 ms a
plane.
**R9d, step 3 (sprites in the mirrored view): done (2026-12-18), verified on the GPU, committed on `reflections`** (decisions
"Sprites in the mirrored view", R9d's step 3 log): sprites were missing from every planar reflection (planar fork 3);
the mirrored view now draws them, blended, each facing the mirrored eye. Its cost is not measured yet.
**Next: R9d's step 4 (its
"What actually shipped", Status, Testing, Documentation, and the PR description from `reflections` to `main`)**
(the PR offered at the end of R9d; pushing
and opening it need the developer's go). Still for the developer: the panes and the water in motion, the fades and the
distance in motion (R9b2 "Left open" 4), R9b's query latency in a real browser (R9b "Left open" 2), and R8 "Left
open" 3 (entities without leafs are never PVS-culled).
R2's unexplained debug-view difference (open question 6) is still open. Supersedes `plans/reflections.md` from its Phase 15 on (its S, T, U and W);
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
- **Influence (R3, 2026-12-14):** the blend margin lies **outside** the projection box (weight 1 inside, 0 at 64 units
  out), not inside as Design D first said: the box's faces are the room's walls. `env_cubemap` gets **no** key for an
  influence box of its own; the traced box serves (as Source).
- **Turn-flicker investigation (2026-12-15):** the developer agreed with the cause. (1) The **view-vector fix** lands
  now, as its own commit on `reflections` before R4 (vertex stages stop normalizing `vViewVec`). (2) The flicker is
  fixed by **R5 as designed**, no stop-gap; `lamp-turn` joins R5's acceptance. (3) **`ssr-walk`'s eye is corrected** to
  z 46.9 (it was the player's origin) and R4 takes a new baseline on it; R0 to R3's numbers stay as history.
- **R4's forks (2026-12-15, open question 3 and one found while reading the code), all as recommended:**
  1. **The color keeps the reflection.** Design E had the opaque color written without it and a composite adding it
     back (`color += reflection.rgb`). That is not exact: the shaders add the reflection **before** gamma (`gamma`
     0.8 by default) and fog, so a composite would undo and redo both on every reflecting pixel every frame, with a
     mid-frame resolve even with SSR off, and under MSAA the edges between reflecting and matte surfaces would come out
     off (the nonlinear step runs on the averaged pixel). Instead the opaque pass writes the picture exactly as before,
     and the `reflection` target holds the reflection the color holds, weighted, with its weight; R5's composite swaps
     it for SSR only where SSR has an answer (gamma and fog undone and redone there, the fog factor stored per pixel).
     R4 changes no pixel by construction. SSR's source color then holds the probe reflections (a mirror in a mirror),
     with no feedback, since the SSR result is not in it.
  2. **Four draw buffers in the opaque pass only** (world, brush entities, models, the view model); sky, coronas,
     particles, decals, liquids and glass keep two. Blended draws must not touch the new targets, and WebGL2 cannot
     switch blending per attachment without `OES_draw_buffers_indexed`.
  3. **`surface` is multisampled with the scene and blit-resolved (averaged).** The plan's two options do not exist in
     WebGL2: GLSL ES 3.00 has no `sampler2DMS` (no `texelFetch` of sample 0), and all attachments of one framebuffer
     share one sample count (so "without MSAA" means drawing the reflecting surfaces twice). An edge pixel gets a
     normal between its surfaces' normals. *Chosen inside it, without the developer (see R4's log):* the developer
     was offered the normal in view space, hemisphere-octahedral; built is **world space, full octahedral**
     (`octahedral.glsl`, signed around 128/255). In 8 bits a view-space normal of a flat floor changes as the camera
     turns and steps by up to about a degree, which would make a mirror floor's reflection jump while turning (R5's
     target); in world space a flat floor or wall keeps one code, and an untilted floor and wall are exact. The fold
     (downward normals) only matters at a ceiling's MSAA edges.
- **R4's cost (2026-12-15, decided without the developer, who was away; see R4's log):** the first version added about
  10.5 ms of GPU time a frame at MSAA 4, 1080p, on the Radeon 890M, a third each for the clear, the opaque pass's
  writes and the resolve. `reflection` became `RGBA8` (the color it comes out of is 8 bits and clamps at 1 too) and the
  outputs are no longer cleared (the sky writes a weight of 0; the void keeps an earlier frame's values, which R5 skips
  by depth): about +5 ms left at MSAA 4, for the developer to weigh (R4 "Left open").
- **Planar reflections (2026-12-15, after R6; the developer asked for them as the base under SSR, the forks answered
  as recommended):**
  1. **Which surfaces:** liquids that reflect (`_qs_waterreflection` or a material `reflectivity`), and glass and
     mirrors whose material opts in, with a qsmat key modeled on DarkPlaces' `dp_reflect`. Opaque floors keep probe
     and SSR.
  2. **Budget:** one plane a frame by default, the one that covers most of the screen times its reflectance; a cvar
     raises it. The others keep the probe. FTE has no cap.
  3. **What the mirrored view draws:** what the probe bake draws (`R.RenderProbeScene`: sky, opaque world, opaque
     entities). No liquids, glass, sprites, particles or view model. *Changed in R9d step 3* (decisions "Sprites in
     the mirrored view"): the sprites are drawn in it too.
  4. **Where:** in this plan before tuning, same branch and PR: R7 liquids, R8 glass and mirrors, R9 tuning (was R7).
     Tuning SSR and the picture's cost before the base under them changes would be done twice.
  5. **Layering:** probe, then planar on its plane, then SSR on top where it is confident (the developer's words: "as
     a fallback/base and SSR is on top of that"). *Changed in R9a* ("R9a's forks" 2): SSR refines the probe only, never
     a planar picture.
- **R8's forks (2026-12-15, the developer, all as recommended but the third):**
  1. **The key is `"reflect": <distort>`**, a number like `refraction`: DarkPlaces' `dp_reflect` (FTE reads it as
     `reflect` in its `dp` namespace), its first parameter only. Having the key opts in; the value scales how far the
     normal map shifts the mirrored picture (0 a flat mirror, 1 as R7's liquid waves). No tint (it could color only the
     probe and planar layers: the screen pass swaps untinted screen light in per pixel and its composite has no room for
     a color) and no alpha (that is `reflectivity` × Fresnel × `reflectmask`). DP's distort numbers are screen shares
     and do not carry over one for one.
  2. **Every brush surface** whose material has the key, not only `brush-refract` (Design I.6): the planar base goes
     into `shadeBrushSurface`, so opaque mirrors (the opaque pass, the screen pass's composite on top), translucent
     surfaces that do not refract and glass beyond `r_refraction_distance` (`brush`), and refracting glass
     (`brush-refract`) all take it. `brush` goes to 16 samplers, WebGL 2's limit.
  3. **Test data:** the key is added to `DEV_GLASS` in `data/hellwave/materials/test.qsmat.json` (the developer's
     uncommitted file: that key only, no value changed, never committed from here), not served as a patched copy.
- **R8, settled along the way (2026-12-15, without the developer, details of the design):** planes are matched by their
  equation, not by object (a brush entity's are moved each frame); a brush entity's plane takes its screen rectangle
  and its leafs from the box of its own faces on it, sent down the map's tree (`BrushModel.collectLeafsOfBox`), since
  the client links no static brush entity into the tree; the underwater rule covers liquids only;
  `r_envprobe_strength` stays in the brush reflection's weight, picture included (R8 deviations 2, 3, 5, 6). Mips for
  the picture (open question 11) measured, not shipped: the developer's call.
- **R8's review (2026-12-15, the developer), built in Phase R8b:**
  1. **R8 committed** as shipped.
  2. **Open question 11: the picture gets the blur**, option (b): it blurs as SSR's reflection on top of it does (SSR's
     cone, `roughness × 0.5`), so there is no seam where SSR fades. The developer's words: "I think it's okay without
     mips, I just checked, add the blur". Read as: the developer looked at both and wants the blur; mips are how R8
     measured it (0.16 to 0.20 ms a plane, the variant in `tree-r8-mips/`, R8 "Verification"). A blur that matches the
     cone without a mip chain is just as good if it costs less; which one is R8b's to measure, not a new question.
     Liquids keep reading level 0 unless their fixed roughness says otherwise (to check in R8b).
  3. **A surface whose plane has no picture this frame falls back to the probe, with SSR on top**, as a surface without
     the key does. Reported by the developer: "sometimes, especially in rooms with multiple mirrors, not all of them get
     the planar reflections". With `r_planar_reflections` 1 only one plane a frame has a picture, so the others must
     still reflect; they show nothing at all instead. Likely cause, from reading the code (not yet confirmed on the
     GPU): a brush entity takes all its probes from the one leaf at the middle of its bounds
     (`EnvProbes.leafOfBrushEntity`). For a `func_wall` holding panes in several rooms (hw_doom's glass is all in
     `func_wall`s), that point can be in rock or in another room, so the draw has no probe (`hasEnvProbe()` false).
     Without a probe, `brush-shading.glsl` reflects black and `brush-refract.frag` does not march (`marchWeight` 0
     unless the plane has its picture), so a pane that loses the budget reflects nothing. Phase R8b.
- **R8b's forks (2026-12-15, the developer, both as recommended):**
  1. **The picture went to panes outside the view, fixed in R8b.** Found reproducing the fallback on the GPU (R8b's
     log): R8 tested a brush entity's planes only by the entity's bounds, and `Camera.ScreenBounds` counts a box with a
     corner behind the eye as the whole screen, so a plane entirely behind the camera scored an area of 1. hw_doom's
     `func_wall *31` holds two panes 700 units apart: with one in view, the other's planes behind the camera took the
     budget. A brush entity's plane is now a candidate only where the box of its faces is in the frustum, as the
     world's batches are. Panes in the frustum but behind a wall still compete: R9's occlusion test (R8 Left open 2).
  2. **Liquids blur at their cone too:** they read the picture at the level of their fixed roughness
     (`LIQUID_ROUGHNESS` 0.2), as their screen march already does, so there is no seam where it fades; hw_e1m2's
     water's mirror image gets soft (level about 4.6 at 1080p).
- **R9's scope (2026-12-15, the developer, all as recommended):**
  1. **R9 is split in three phases**, one session each, then the PR: **R9a costs** (R5's screen pass and resolves
     under MSAA, R6's picture, open question 12), **R9b planar** (hidden planes winning the budget, the mirrored view's
     CPU, the waterline spots and the `reflect` lookup distance), **R9c look and correctness** (open question 8's sky
     fix, `r_envprobe_strength` on the pictures, R6 "Left open" 6, open questions 5, 7, 9).
  2. **The MSAA fork (R5 "Left open" 1): measure, then decide.** R9a first takes the cuts that change no pixel, then
     builds the variant whose blended passes draw into the resolved scene while SSR is on (no second resolve), with its
     time and a frozen-view pair of water and glass edges, and the developer decides on those.
  3. **Open question 8 (the probes' sky) is fixed in R9 on this branch** (R9c): confirmed on the GPU first at the
     developer's spot, then a fix that keeps the sky's texels infinitely far for the parallax.
  4. **The planar blur is off (2026-12-15, the developer, during R9a):** "can you turn off the reflection blur? I'm
     suspecting it is causing our beloved flickering issues again, but this time not on the SSR but in the planar
     reflection". Built as `r_planar_reflections_blur` (archived, default 0; 1 is R8b's blur), so the developer can
     flip it live: off, every surface reads level 0 and the picture gets no mips. A likely mechanism, from the code
     and not measured: `generateMipmap` averages plainly, so a bright texel of the aliased half-resolution picture
     (a lamp, a highlight, glow at `r_envprobe_emissive` 3) that comes and goes owns a texel of level 3 or 4 and
     blinks as a large soft blob; SSR's picture guards against exactly that with Karis weights (`ssr-source.frag`).
     If the developer confirms the flicker is the blur's, R9c tries a Karis-weighted first level for the planar
     picture before the blur comes back on. **Confirmed (2026-12-15, the developer, after R9a's commit):** with the
     blur off "that cured it". The flicker is the blur's; R9c takes the Karis-weighted first level.
- **R9a's forks (2026-12-15, the developer, both as recommended):**
  1. **The MSAA fork: keep MSAA on the blended passes.** Measured (R9a's log): drawing them into the resolved scene
     while SSR is on saves 1 to 2 ms at MSAA 4 on views without glass and about 5 ms at a grazing pane, but every
     opaque silhouette seen against water or glass loses its anti-aliasing, not only their own edges (a blended
     surface tests depth per pixel against one resolved sample: the view model's edge over hw_e1m2's water is
     stair-stepped). Not built.
  2. **Open question 12: no screen-space reflection over a planar picture.** Reverses the layering of the planar
     decisions' 5 ("SSR on top") for surfaces whose plane has a picture this frame: at a grazing pane the march
     replaced the mirror image with stretched streaks (113,000 pixels), and it costs the march (0.3 to 1.4 ms at the
     pane) and, in frames where only such surfaces would march, the forward march's picture (about 1 to 2 ms). The
     screen still refines the probe on every surface without a picture (over the budget, no key, no plane).
     **Its evidence is flawed (found 2026-12-15, after the commit):** every R9a build had the blur off, and with it
     off the planar picture sampled black (R9a's "Fix after the commit"), so the pane in the shots showed no mirror
     image, with or without the march. The streaks were the march's; that the picture is the better reflection there
     was not seen on the GPU. To be looked at again with the fix (R9b).
     **Looked at again in R9b (2026-12-15), the decision stands:** with the picture showing, the march over it changes
     30,374 pixels at `pane-graze-near` (11,285 by more than 24): the picture's mirror image of the overhang and the
     trees becomes a lighter, washed-out smear in the upper part of the pane (R9b's log, `sheets/oq12-crop.png`).
- **R9b, settled along the way (2026-12-15, without the developer, details of the design):**
  1. **Hidden planes: occlusion queries a frame late** (the second option R7 and R8 named; the depth pyramid exists
     only while SSR runs). After the opaque pass, the boxes of a plane's surfaces, 2 units larger, in one
     `ANY_SAMPLES_PASSED_CONSERVATIVE` query per plane and frame; the newest answer read counts; a plane counts as in
     view until an answer says otherwise, when its box is around the eye (8 units: the near plane cuts it), and when
     its answers have not come for 240 frames. No cvar. The eye-in-box test is of the box the query draws, not a spatial
     query of the map.
  2. **The `reflect` lookup distance stays 64 units per unit of `reflect`** (R8 "Left open" 6): with the waterline
     fill a larger value no longer shows the probe in spots, so it is what it was meant to be, the material author's
     knob for how far a normal map shifts the mirror image.
  3. **The CPU of a plane: what the profile showed, not R7's guesses.** The visibility walk and the view's re-mark were
     the bulk; the PVS union of a plane (`#visibilityOf`, 0.01 to 0.16 ms) is not cached, the entity list and the
     picture's size are untouched.
- **The developer's items (2026-12-15, during R9b), for Phase R9b2:**
  1. "when there's no planar reflection possible, e.g. at [639.5 -1082.9000244140625 24] v_angle [-1.899999976158142
     134.89999389648438 0], use the cubemap fallback, right now the left window has no reflections while the right
     windows (co-planar) do have a reflection".
  2. "when distance is too far away (e.g. >1024 units), switch to cubemap fallback".
  3. "fade between the switch from cubemap to planar reflection".
  4. "the light color probes are wrong, e.g. [639.5 -1082.9000244140625 24] for some reason both the power up and the
     player's view model are lit up blue", and "also [-138.39999389648438 -1266.4000244140625 88.4000015258789], wrong
     color, feels like sampling the color from the lightgrid is buggy".
- **R9b2's forks (2026-12-16, the developer, after the causes were found on the GPU; R9b2's log):**
  1. **Item 1: open question 8's sky fix moves from R9c into R9b2.** The left window does fall back to its probe; the
     probe adds about 2 levels there, shows an indoor room 850 units south (#7) and no sky, and specular occlusion takes
     two thirds of it. The sky is what an open courtyard's fallback lacks most, and items 2 and 3 fade into the probe.
     Measured again after the fix. Specular occlusion on surfaces with the `reflect` key is not changed (offered, not
     chosen).
  2. **Item 4: no change in R9b2; R9c's probe choice fixes it** (open questions 5 and 7). The light grid is right
     (neutral white at both spots); the blue is the probes' ambient cube (`r_envprobe_ambient`, a color ratio) of
     probes from other places: #7 at the window, the blind fallback #46 in the corridor. Offered and not chosen: the
     cube shaping brightness only, and no cube from a fallback the leaf cannot see.
  3. **Item 2: per plane and per fragment.** A plane whose surfaces all lie beyond the distance gets no picture (it
     no longer competes for the budget), and per fragment the picture fades to the probe over the last stretch before
     it. One cvar, default 1024.
  4. **Item 3: a crossfade.** Where a plane loses its picture to another while in view, both keep a picture for the
     fade (one mirrored view over the budget during it), and the plane that has the picture keeps it until a challenger
     clearly outscores it, so swaps are rare.
- **The developer's item for R9c (2026-12-16, after R9b2's commit):** "reflective glass behind reflective glass. Right
  now the farther away material is not rendered at all, it would be great if it was just regular alpha transparency
  there, no refraction and reflection (or better just cube map again)". Cause, from the code: the refracting glass of
  one brush entity, and the world's glass among itself, share one copy of the scene (`TransparentPass.SharesCopy`), so
  the nearer pane replaces its pixels from a copy that never had the farther one; a brush entity also draws its chains
  in chain order without depth writes, so a farther pane drawn later covers the nearer one.
- **R9c's forks (2026-12-16, the developer, all as recommended):**
  1. **Glass behind glass: a copy of its own where panes overlap.** A refracting item gets a new copy of the scene when
     its screen rectangle overlaps one drawn earlier with the same copy (coplanar items never cover each other); a
     brush entity's refracting glass is drawn per plane, back to front, as items of their own. Both panes refract and
     reflect, the far one seen through the near one, for one more copy of the near pane's rectangle while they
     overlap. Not chosen: the farther panes drawn plain with their probe before the copy (per pane, not per pixel: a
     pane would lose its refraction whole while the rectangles overlap and switch while turning).
  2. **`r_envprobe_strength` scales the whole reflection everywhere** (R8 deviation 5): probe, picture and screen, on
     brush surfaces, models and liquids, so nothing steps where the screen or the picture meets the probe. Found while
     deciding it: `EnvProbes.bind` writes a strength of 0 when a draw has no probe, which since Phase 2 has been what
     keeps a surface without a probe from reflecting, so a pane without a probe showed no picture either (the docs
     said it does). "No probe" becomes a shader gate (`hasEnvProbe()`, as models and liquids have it): without a probe
     a surface reflects its picture where it has one, the screen never (R6 "Left open" 6, which this answers).
  3. **Probes: `r_envprobe_max` 128** (open question 5): the fallback weighs on 14.7% of hw_doom's face area (24.4% at
     64), empty lists 809 → 373, and the light-grid spot takes a probe 59 units away across the floor (#71) instead of the blind #46;
     the atlas 11 → 22 MB. Checked on the GPU at both of the developer's spots. Open question 7 (the first box that
     holds a leaf takes it: in hw_doom's courtyard every probe's grown box spans the courtyard, through the
     `func_wall` windows the traces do not see) is **a follow-up plan after this PR**; cells around automatic probes
     were measured offline and did worse (R9c's log).
  4. **Open question 9: the glass march fades out** over the last quarter of `r_refraction_distance` as the refraction
     does, so the switch to `brush` beyond it changes nothing: far glass takes its probe, as the planar picture hands
     over to the probe there.
- **R9c, settled along the way (2026-12-16, without the developer):**
  1. **`r_planar_reflections_blur` stays 0.** The brightness-weighted level 1 ships, but the flicker could not be
     reproduced: on two paused strafes on the GPU (a hw_doom window, hw_e1m2's water) the blur adds no flicker in HEAD
     or in R9c (R9c's log). The decision's rule (back to 1 only if the flicker stays gone) cannot be met without the
     developer's eyes, so the default waits for their look with `r_planar_reflections_blur 1`.
  2. **A pane copies only where it can cover another.** Fork 1 as first built cost 11 to 16 copies a frame at hw_doom's
     views (HEAD 2), because every face of a window counted as overlapping the next. Two rules bring it back to 2 or 3:
     an entity's back-facing and edge-on planes are no items (culled faces, they would only cost a copy), and two
     items that each lie wholly behind the other's plane (the boxes of their faces, 0.5 units of slack) share the copy:
     front-facing planes so placed cannot overlap on screen except along an edge (a window's front and side faces).
  3. **A model without a draw chain is not a transparent item** (`#hasTransparentSurfaces`): it draws nothing.
  4. **`GLRenderTexture.bindForUpdate`** for `RenderTarget`'s texture updates: the bind cache skips `activeTexture`
     when the texture is on the unit already, so `texImage2D`, `texParameteri` and `generateMipmap` could change another
     unit's texture. Found while building the level; the other places that update a texture after `bind`
     (`GLTexture.upload`, `_setTextureMode`, SSR's `#buildPyramid`) are left as they are.
- **The developer's look at R9c (2026-12-16, before its commit):**
  1. **The blur in motion:** "origin [610 -670.5999755859375 24], v_angle [-0.10000000149011612 269.8999938964844 0],
     walking toward the window shows a strong flicker, but that's also without blur (only less noticeable then)"
     (hw_doom; the player's origin, the eye 22 units higher). The flicker shows with `r_planar_reflections_blur 1`, so
     by the rule of "R9's scope" 4 **the default stays 0**, now on the developer's look ("settled along the way" 1
     only waited for it). The brightness-weighted level 1 did not cure it, and the flicker is not the blur's alone: it
     shows without it, less. Its cause is not looked at. R9c's motion runs strafed sideways at 1 unit a frame (a window
     path on hw_doom, hw_e1m2's water); none walked toward a window.
  2. **The probes at 128** (`r_envprobe_max 128` set in the developer's config, then a new map): "so far only at
     [-670.7999877929688 -1495.300048828125 24.899999618530273], [-352 -1616.5999755859375 24.899999618530273],
     [-1154 -15.100000381469727 24], probably it would be better to apply the cubemap on the model instead of an
     averaged single color in addition to what the lightgrid reports". Read as: models are still lit in a wrong color
     at these three spots (hw_doom, the player's origin), and nothing more is wrong at the two spots of open question
     13. What a model takes now (from the code, not measured at these spots): the light grid's flat ambient
     (`uAmbientLight`), scaled per color channel by the ambient cube of its probes in the normal's direction over that
     cube's average (`envProbeAmbientRatio` in `envprobe.glsl`, at most `AMBIENT_MAX_RATIO` 4, `r_envprobe_ambient` 1):
     a shape from six directions, but as a ratio around the grid's color, so it tints wherever a probe's colors differ
     from the grid's at that place. The developer's suggestion: the probe's cubemap itself, read at the model's normal,
     on top of the grid's light instead of that ratio.
- **After R9c (2026-12-16, the developer, as recommended):** R9c is committed as it stands (the blur's default 0), and:
  1. **The flicker walking toward a window is Phase R9d, before the PR.** Planar pictures, the probes and SSR are all
     new on this branch (`main` has none of them), and no pops while moving is the plan's first goal. Measured first.
  2. **Models lit in a wrong color, and the probe's cubemap on models, go to the follow-up plan of open question 7**
     (after the PR): which probe a leaf takes and what a model reads from it, together.
     **Superseded by "Probes before R9d" (2026-12-16).**
- **Probes before R9d (2026-12-16, the developer, at the start of the next session):** the probes come next, as
  Phase R9e on this branch, before R9d (the flicker) and the PR, instead of a follow-up plan after the PR. Which
  probes a leaf takes (open question 7) and how models take light from probes (open question 13, the developer's
  suggestion of the probe's cubemap at the model's normal on top of the light grid) are decided together, after
  measuring at the three spots of "The developer's look at R9c" 2 what a model takes (the light grid's color, the
  leaf's probe list and fallback, each probe's position and ambient cube, the ratio `envProbeAmbientRatio` gives), on
  the GPU and offline. The forks come to the developer, each option measured where it can be, before anything is
  built. Verified on the GPU against R9c at all five spots (the three, and open question 13's two) and on hw_e1m2's
  water; committed only with the developer's go. R9d follows in a fresh session, then the PR.
- **R9e's forks (2026-12-16, the developer, after step 1's measurements; R9e's log):**
  1. **Models take only brightness from probes.** `envProbeAmbientRatio` becomes the luminance of the cube along the
     normal over the luminance of its average: it shapes how bright each side of a model is, the color stays the
     grid's, which the light compiler made with the colored surface lights and the bounce. Not chosen: per channel
     (8.9% of hw_doom's floor points still tinted more than 2×), and the developer's suggestion, the probe's light
     added on top of the grid (it counts the bounce and the surface lights a second time: ambient 27% brighter at the
     median, 85% at p90, 160% at p99 on hw_doom). Other engines take a reflection probe's light for specular only
     (Unity and Unreal light probes, Source's ambient cube, Quake 3 and DarkPlaces' light grid for diffuse); where a
     probe gives diffuse light (Godot), it replaces the ambient.
  2. **A model takes the 3 nearest probes that see its lighting point**, weighed by 1/distance², chosen on the CPU and
     kept while it does not move; a lighting point in a solid leaf (an item on the floor) is lifted into the model.
     Without a visible probe, the leaf's fallback.
  3. **Surfaces keep their lists (open question 7 stays open for reflections).** The per-pixel distance weighting
     first measured (13.2% blind) took most of its gain from each leaf's own fallback, which differs between two leafs
     that share a face, so a face's reflection would switch with the camera. Seam-safe it gives 25.9% (only up to the
     first box that holds the point) or 20.4% (every entry, the fallback filling what no box covers; pops 3.5% → 2.6%).
     Lists without the cut overflow 8 entries in 826 of hw_doom's leafs. Not built.
- **The reflected player's weapon (2026-12-17, the developer, after R9e):** "The reflected player model is not
  having their weapon model attached." A bug, to fix before the PR, as R9d's first step. The likely cause, found by
  reading the code only (not yet seen on the GPU): in first person, `ClientEntities`' emit pass skips the view entity
  before `#stageOrDefer`, so the body never gets this pass's `emitSerial`, and `#emitAttachedEntities` keeps out
  every entity attached to it (an attached entity is drawn exactly when its parent is).
  `PlanarReflections.#collectEntities` then adds the body back for the mirrored views, but not what hangs on it. A
  game's held weapon is such an entity (for example hellwave's `HeldWeaponEntity`, attached by the server to the
  player on `tag_weapon`), and so is anything attached to it in turn. In the chase view both are staged as usual, so
  the bug is first person only.
- **R9d's flicker: the fork (2026-12-18, measured, for the developer; R9d's step 2 log).** The window is `*39`'s
  `DEV_GLASS` pane at y −852, 180 units ahead of the developer's spot, not `*31`'s far window. The flicker is the
  pane's normal map shifting the planar picture: `reflect` 1.0 reads the picture 64 units along the normal-mapped ray,
  and this normal map's detail (1 texel per unit on hw_doom, its tilt changing about 0.009 per unit) makes that warp
  fold the picture over itself on 19 to 29% of the glass (offline, head-on, 72 to 170 units away). Where it folds,
  the wall lamps behind the camera (bright, their glow ×3 in the picture) become thin caustic lines that split, appear
  and vanish with every step. The probe has none of it; the blur turns the lines into a swimming glow, which the
  developer saw as more flicker (the metric scores the soft glow lower, so it says the opposite: R9d's log). Only
  `DEV_GLASS` has the key (the developer's uncommitted `test.qsmat.json`; 1.0 was R8's suggestion, "1 as R7's liquid
  waves", which holds for the waves' smooth tilt and not for a normal map's). Options, measured on the same walk
  (planar mask, flicker over the probe alone; frames at 4 units a frame in R9d's log):
  1. **Recommended: `DEV_GLASS`'s `reflect` 1.0 → 0.25, in the developer's file** (their edit, or their go for that
     one value; never committed from here), and the engine's docs say how far a normal map may shift the picture
     (`docs/qsmat-format.md`: the `reflect` row and "Tuning reflections"; the folding, a start around 0.25 for a
     detailed normal map). Measured: the excess +0.98 → +0.41 with the blur off, +0.09 with it on (0 reads +0.08 and
     −0.02); the lamps' reflections stay nearly straight lines that keep their shape; folds on under 1% of the glass.
     The glass still bends the mirror image, a quarter as far. The engine is unchanged.
  2. **The engine shifts a material's picture 16 units per unit of `reflect` instead of 64** (liquids keep their 64):
     the same pixels as 1 for `DEV_GLASS`, its value stays 1.0, and `reflect` 1 becomes "about what a detailed normal
     map takes without folding". Changes the meaning of the key for every material (only `DEV_GLASS` has it today) and
     puts it further from DarkPlaces' `dp_reflect` numbers, which R8 already said do not carry over one for one.
  3. **An engine guard, not built:** per pixel, from the lookup's derivatives, scale the shift down where it would
     fold, so an author's value holds wherever it does not. Derivatives come per 2 × 2 block, so the shift would step
     in blocks, and it costs every reflecting pixel; it would need its own measurement first. Not recommended.
  4. **Leave it:** strongly rippled glass at `reflect` 1 does this; only the docs say so.
  **The blur:** in none of the options is the blur the cure, so its default stays 0 by "R9's scope" 4; with option 1
  the blur's excess is +0.09 against +0.41 without it, which the developer's look would have to confirm before the rule
  lets it go back to 1. **Also measured and not shipped:** reading the picture at least at the level a pixel's lookups
  cover (`planarReflectionFootprint`, as `ssrPixelSpread` guards the march; the picture's levels then made with the
  blur off too): 4.31 against 4.33, frames unchanged, since folding bunches the lookups instead of scattering them.
  Saved as `/home/cr/.cache/claude-scratch/r9d/footprint.patch`.
- **Sprites in the mirrored view (2026-12-18, the developer, testing the branch after R9d's step 2b):** sprites were
  missing from every planar reflection. That was planar fork 3 ("What the mirrored view draws", the probe bake's
  scene), and since R9a (no screen-space reflection over a planar picture) nothing else puts them back on a surface
  with a picture. The developer: "Yeah, sprites should be mirrored, they contribute to the scene quite a lot." Sprites
  are drawn in the mirrored view, blended back to front after the opaque scene, as R9d's step 3. Particles,
  translucent models, decals, liquids and glass stay out (not asked for; R9d step 3 "Left open").

## Goals

- No reflection on any surface changes with where the camera is, except as the physics of a mirror says: no pops
  while moving, on world surfaces, brush entities, models and the view model.
- Probes blend smoothly across space; no seams at leaf borders, no face that switches probes.
- SSR is the main reflection where the screen has the answer, at every roughness a material uses, stable under motion;
  the probe fills what the screen cannot show.
- Liquids, and glass and mirrors that opt in, show what the screen cannot (behind the camera, off its edges) as it is
  now, monsters included, from a render mirrored about their plane under SSR (R7, R8).
- Every visual claim is backed by a measurement on a camera path or a frozen view, taken with the developer's go.

## Non-goals (this pass)

- Ray tracing, real-time probe re-rendering of moving things (monsters stay out of probes). Planar reflections were
  a non-goal until 2026-12-15; R7 and R8 add them for liquids and for the brush surfaces whose material opts in
  (glass and mirrors; an opaque floor with the key too, the developer's fork 2 of R8).
- A full G-buffer or a deferred renderer: the new targets carry only what the SSR pass needs.
- Changing the bake, the prefilter or the material format beyond what the phases name.
- Tuning materials before Phase R9.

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
  margin** outside its faces (`r_envprobe_blend_distance`, 64 units): the weight is 1 inside the box and falls to 0
  over the margin outside it (`smoothstep` of the distance outside, the product over axes). *Changed in R3 with the
  developer (2026-12-14):* the plan had the margin inside the faces, but the projection box's faces lie on the room's
  walls (1 unit out), so every wall, floor and ceiling would have weighed ~0.
- **Blending:** probes sorted smallest box first (the inner room's probe wins over the hall's); per pixel each probe
  takes `weight × remaining`, `remaining −= that`, until nothing remains or the list ends (Unreal's ordering). What
  remains goes to the **fallback**, the primary of the leaf (`AssignLeafs`' primary, kept), so no pixel is black where
  a probe is near.
- **Candidate lists** (at most `PROBE_LIST_SIZE` = 8): for every leaf, the probes whose influence box reaches the leaf
  **and** that the leaf can see (PVS and the traces `AssignLeafs` already makes), smallest box first, then index;
  computed in `EnvProbes.NewMap`. *As built in R3:* the leafs a box reaches are found by walking the BSP with the box
  (`EnvProbeWorld.leafsInBox`, `boxOnPlaneSide`), not by AABB tests. Visibility differs between leafs, so a face listed
  by two leafs would not get the same probes by itself: every probe one listing leaf takes that reaches the face is
  added to the others until nothing changes. A list ends at the first probe whose box holds everything the leaf draws
  (its bounds and its faces: Quake lists a face whole in a leaf, also where it reaches past it): nothing after it weighs
  there. The invariant then holds **as long as no list is cut**, counted in the `DPrint` line, checked by a test and by
  the influence script. Batches (liquids, glass) the union of their leafs; entities the list of their lighting point's
  leaf; brush entities their leaf. Uploaded as `uProbeList` (two `ivec4`), cached per program.
- **Shader** (`envprobe.glsl`): `sampleEnvProbe` loops over the list, skips a probe whose weight is under 0.004, reads
  its data row, parallax and atlas layer; occlusion, ambient and irradiance weighted the same way. Debug 2 shows the
  weights as probe colors.
- **Removed:** the secondary (`AssignLeafs`' second pass, `SECONDARY_MIN_CLEAR`), `bind(primary, secondary)`,
  `envProbeBlendWeight`, `r_envprobe_blend`, the `B` uniforms and `tEnvProbeB` (the last two already went in R2 with
  `uProbeSlots`). Glints take the sources of the list.
- **Leak through walls:** an influence box can reach past a wall into the next room; the visibility filter of the lists
  keeps a probe out of leafs that cannot see it. Measured on hw_doom with a script (below) before the shader work.
- **`scripts/measure-probe-influence.mts`** (dev tool, like `measure-bsp-memory.mts`): loads a BSP, places and assigns
  as `NewMap`, prints the list sizes, overflows, the faces whose listing leafs' lists differ in their covering probes
  (must be 0 without overflow), and the share of face area where only the fallback weighs.

### E. Scene targets for the SSR pass (R4)

*Revised 2026-12-15 with the developer's answers to its forks (see Decisions): the color keeps the reflection, no
composite in R4.*

- **Two more scene outputs** in the opaque pass: `reflection` (`RGBA8` since R4's measurement, first `RGBA16F`: in RGB
  the reflection the color holds, what the shader added to the lit color before gamma and fog, so already weighted by
  Fresnel × mask × strength × occlusion; in A that weight) and `surface` (`RGBA8`: the normal the reflection was taken along, world space, octahedral, in RG;
  roughness in B; the fog factor in A, 1 without fog). The opaque color and emissive are written **as before**.
  Surfaces that do not reflect write zeros (weight 0).
- **Programs:** the five that draw in the opaque pass (`brush`, `alias`, `player`, `mesh`, `skeletal`) declare four
  outputs, through one chunk. The opaque pass (the view model, the world, the opaque entities) draws into four
  buffers, everything else into two (sky, coronas, the transparent pass). *Since R4's measurement the sky draws into
  four as well (a weight of 0) and the outputs are not cleared; R5's passes skip pixels at the far plane.*
- **Only while SSR is on** (`r_ssr`, `r_envprobe`, HDR probes): the two attachments of `scene` and `scene-msaa` are
  attached and allocated then and released otherwise, so `r_ssr 0` costs nothing.
- **MSAA:** both targets are multisampled with the scene and blit-resolved (averaged) with it.
- **No composite yet.** R5's composite: where SSR has confidence, undo fog (the stored factor) and gamma on the color,
  take the stored reflection out, put `mix(reflection, ssr × weight, confidence)` in, redo gamma and fog. Proven in R4
  with a before/after pair of frozen views (identical: no program's color changes) and a read-back of the targets.

### F. The SSR pass (R5)

- **Hi-Z:** a min-depth mip chain of this frame's resolved linear depth (full resolution at level 0).
- **March** per pixel with `reflection.a` > 0 (the weight; `surface.a` is the fog factor since 2026-12-15): reconstruct the position from depth, the normal from `surface`, march the
  reflected ray through the Hi-Z (screen-space, linear in depth, a thickness), **this frame's** lit color without
  reflections as the source (no feedback through the reflection); the view model's depth range is excluded.
- **Rough surfaces:** sample the reflected direction from the GGX lobe (importance sampled, a few rays at quarter or
  half resolution) instead of one ray and a blurrier mip, so a rough floor shows a blurred reflection of the screen,
  not none: confidence is no longer faded by roughness.
- **Temporal resolve** of the **reflection result**: reprojected by the reflected hit's depth (not the surface's),
  neighborhood-clamped, history weight 0.9; then a small spatial filter weighted by roughness.
- **Composite** (revised 2026-12-15, see E): where SSR has confidence, the color's reflection is swapped:
  `linear(color) − reflection.rgb + mix(reflection.rgb, ssr × reflection.a, confidence)`, gamma and fog redone;
  confidence fades at the screen edges, for rays toward the camera and on misses; nothing is a hard switch.
- **Debug:** `r_ssr_debug` 1 confidence, 2 the resolved SSR alone, 3 the march's hit points; the pass reads this
  frame's color before the composite, so no debug view reads itself.
- **As built in R5 (2026-12-15), decided without the developer** (away; the go to continue covered them), see R5's log:
  1. **The pyramid holds window depth**, not linear depth: a ray's projection is linear in window depth across the
     screen, so the traversal compares without converting. R32F, every level, the view model as far.
  2. **One ray per 2 × 2 block at half resolution**, traced by the block's pixel with the largest weight; the direction
     from the GGX lobe of visible normals with noise that changes every frame (open question 4: one ray, more only if
     R7 needs them).
  3. **Temporal:** reprojected by the mirror image (the surface's point pushed the hit's distance along the line of
     sight, which is what "the reflected hit's depth" means), the old value clipped to mean ± 1.25 deviations of the
     3 × 3 neighborhood (variance clipping) instead of a min/max clamp, both weighted by 1 / (1 + luminance). **History
     weight 0.95**, not 0.9 (measured: at 0.9 the one ray a frame still shimmered on rough floors, with the camera
     still as well). **No spatial filter:** the one designed above (3 × 3, same surface, by roughness) was built and
     measured worse on every path (R5's log, Deviations 1), so only the composite's depth-aware bilinear upsample.
  4. **Composite into a texture of its own, then a write-back** into the scene's color (multisampled or not): WebGL 2
     cannot sample the texture it draws into, and the composite needs the color it changes. The emissive is left as the
     opaque pass wrote it.
  5. **Opaque programs stop marching:** `brush.frag` through `shadeBrushSurface`'s `marchHistory` (false), the model
     programs entirely (their history uniforms and unit 17 gone). Translucent models, drawn in the blended pass with the
     same programs, lose the march and keep the probe. Glass (`brush-refract`) and liquids march as before until R6.
  6. **The outputs are not cleared** (R4's cost): the march and the composite skip pixels whose depth is at the far
     plane.

### G. Liquids, glass and the old march (R6)

Liquids and glass are drawn after the opaque pass and keep a forward march, now through **this frame's** opaque color
and Hi-Z (both exist by then) instead of `ReflectionHistory`; with `ssrWeightFade` and no roughness cap. `ReflectionHistory`,
`r_ssr_temporal`, the opaque callers of `traceScreenSpaceReflection` and their thresholds go.

### H. Tuning (R9, was R7)

As `plans/reflections.md` section U: the developer at the browser, frozen views and the paths, material values set on
purpose, defaults with reasons, `gpu-bench` costs. Then the PR.

### I. Planar reflections under SSR (R7, R8; decided 2026-12-15)

Liquids, and glass and mirrors whose material opts in, reflect a render of the scene mirrored about their plane
instead of the probe; the forward march stays on top and swaps the base's part for the screen's where it is confident,
as it swaps the probe's now. The probe stays the base everywhere else and on planes over the budget. Modeled on FTE
(its source in `/home/cr/Work/private/fteqw`: `GLR_DrawPortal`, `R_MirrorMatrix`, `R_ObliqueNearClip` in
`engine/gl/gl_rmain.c`, the batch split in `gl_model.c`, the lookup in `engine/shaders/glsl/altwater.glsl`), which
reads DarkPlaces' `dp_reflect`/`dp_water` keywords.

1. **Planes.** The world's liquid batches are split by plane at load: the grouping key gets `Face.plane` and
   `Face.planeBack` (BSP planes are shared, so faces on one plane have the same object; FTE splits its batches by the
   plane equation). Every batch then lies on one plane. A frame's candidates are the planes of the liquid batches the
   transparent pass draws that reflect (`reflectionOfWorldTurbulentChain` above 0) with the eye in front of them: from
   under the water the surface keeps the probe (FTE skips a plane the eye is behind). Brush entities (R8): the faces of
   their chains, moved by the entity's matrix.
2. **Budget.** A cvar (`r_planar_reflections`, 0 off, default 1; the name follows `docs/console.md` in R7) caps the
   planes a frame renders; the candidates with the largest screen area times reflectance (F0) get them. Screen area
   from the screen rectangle of the plane's visible batches, as the transparent pass's refraction copies take theirs.
3. **The mirrored view.** The camera reflected about the plane, origin and axes (`R_MirrorMatrix`), culling flipped
   (`gl.frontFace`), and the plane as the near plane of an oblique projection (Lengyel's method, `R_ObliqueNearClip`):
   WebGL 2 has no user clip planes. The plane is also a fifth frustum plane for culling. Visibility: the fat PVS
   (`BrushModel.getFatPvsByPoint`) of a point on the plane's visible surfaces, a little toward the eye, not of the
   mirrored eye, which is often in rock (FTE takes the PVS at the surface too). Put back for the main view afterwards,
   as the bake does (`Visibility.viewleaf`, `oldviewleaf = null`).
4. **What it draws:** `R.RenderProbeScene` (sky, opaque world, opaque entities), the player's own body included (FTE's
   `externalview`), never the view model; gamma 1 and no fog, the probes' units, so the picture replaces a probe sample
   one for one. Its surfaces reflect their probes (the opaque programs do not march). An oblique projection bends the
   depth: what it draws must not linearize depth (to check in R7; the opaque programs did not read it when R6 ended).
5. **Target.** `r_refractreflect_scale` (FTE's cvar, default 0.5) of the scene's size, RGBA16F, with a depth
   renderbuffer; one per budgeted plane, kept across frames, freed when the budget drops. Rendered after the main
   view's visibility and before its opaque pass, so the scene's own targets are not left mid-frame.
6. **The lookup.** `turbulent.frag` (R7) and `brush-refract.frag` (R8) take `tPlanarReflection` (one sampler more:
   10 to 11 and 14 to 15 of WebGL 2's 16) and a per-draw `uPlanarReflection`, 1 on the rendered plane. At the
   fragment's screen position offset by the wave or normal-map normal, as `altwater.glsl` does
   (`stc - n.st × STRENGTH_REFL`); where the offset lands outside the picture or on nothing drawn, the probe. In lit
   units, as the probe sample it replaces: `base = mix(probe, planar, uPlanarReflection × valid)`, then the SSR swap
   as now.
7. **Opt-in for glass and mirrors (R8):** a qsmat key modeled on `dp_reflect` (distortion and tint), its name and shape
   settled in R8 with `docs/qsmat-format.md`. Liquids need none: they reflect by `_qs_waterreflection` or
   `reflectivity` already.
8. **Cost**, measured in each phase on the GPU (`gpu-bench`): one plane at 0.5 is the opaque scene at a quarter of its
   pixels, plus its visibility on the CPU.

## Phasing

Each phase is one session, ends with tests, ESLint and typecheck green, its docs, its log, and a measurement on the
paths where pixels change (with the developer's go for each GPU run).

### Phase R0: measure first (done 2026-12-14)
A. `motion.mjs`, the paths, the baseline on the current tree (SSR on and off, probes on and off, paused and not).
No engine change. Ends with the baseline numbers in the log.

### Phase R1: cleanup (done 2026-12-14)
B. Pixels change only for a material without `reflectivity` while a global cvar was set.

### Phase R2: the probe atlas (done 2026-12-14)
C. The picture stays but for the resampling: frozen views before and after, `r_envprobe_debug 1` on a smooth ceiling
(the fold).

### Phase R3: influence boxes (done 2026-12-14)
D. The influence script first, then the lists, the shader loop, the removals. Measured: the floor path (the streak
holds), the blade path, debug 2 on a large floor (a gradient).

### Phase R4: scene targets (no composite, decided 2026-12-15; done 2026-12-15)
E. No pixel changes: a before/after pair of frozen views, and the targets read back. The cost of two more targets
measured (`gpu-bench`, MSAA 4).

### Phase R5: the SSR pass (done 2026-12-15)
F. Opaque surfaces reflect the screen. Measured on all paths against R0's baseline and R3; `gpu-bench`.

### Phase R6: liquids, glass and removal of the old march (done 2026-12-15)
G. Measured on a pool and the glass views; the old history and its cvar gone.

### Phase R7: planar reflections of liquids (decided 2026-12-15; done 2026-12-15)
I.1 to I.6 for the world's liquids: batches split by plane, the budget, the mirrored render, `turbulent`'s base.
Measured on hw_e1m2's water (the grazing views of R6, frozen views against R6, the planar picture in a debug view),
`gpu-bench` for the cost of one plane.

### Phase R8: planar reflections of glass and mirrors (decided 2026-12-15; done 2026-12-15)
I.7 and brush entities: the qsmat key, the planes of brush entities, `brush-refract`'s base. Measured on hw_doom's
panes (`pane-graze-near`; `glass-pane` head-on, which then shows the room behind the camera, monsters included).
Builds on R7's `PlanarReflections` (its candidates take only the world's liquid batches) and `BrushModelRenderer`'s
planes (only the world's liquids get one); brush entities' liquids join here too. Open question 11 (mips) is
measured with the panes.

### Phase R8b: planes without a picture fall back, and the blur (decided 2026-12-15)
The developer's two requests from R8's review (decisions, "R8's review" 2 and 3), the fallback first:
1. **The fallback.** Reproduce it first: a room with several panes or mirrors with the key (hw_doom's panes; a second
   plane in view at `two-panes`), `r_planar_reflections` 1, `r_planar_reflections_debug 1` to see which plane has the
   picture, `r_envprobe_debug` on the panes without it. Then confirm or reject the likely cause (no probe for the
   draw) before changing anything. The fix makes a plane over the budget reflect exactly as a surface without the
   key: the probe as the base, the screen on top (the forward march in `brush-refract`, the screen pass under an
   opaque mirror). If the cause is the entity's one leaf, a brush entity's chains take their probes per plane from the
   leafs R8 already finds for the plane (`#placeEntityBox`), as the world's batches take theirs from every leaf that
   lists them (`EnvProbes.bindBatch`), instead of from `EnvProbes.leafOfBrushEntity`. A pane that still has no probe
   anywhere stays as now, unless the developer decides otherwise. Something else may be found on the way: glass
   past `r_refraction_distance` is drawn by `brush`, which does not march (open question 9), and the plane that wins
   can change from frame to frame. Report those, and don't fix them in R8b without the developer's go.
2. **The blur** (open question 11, option b): the picture blurs at SSR's cone. Start from R8's measured variant,
   saved as a patch against R8 in `/home/cr/.cache/claude-scratch/f1e59f35/r8-mips.patch` (52 lines: `generateMipmap`
   after the compose with `LINEAR_MIPMAP_LINEAR` set there, the level `log2(max(roughness × 0.5 × P[1][1] × picture
   height / 4, 1))` in `brush`, liquids at level 0). It was a measurement hack: the mip chain belongs to the picture's
   `RenderTarget`, as the SSR picture's does. Use it unless a blur without a mip chain matches the cone for less. Check
   what liquids should read at their fixed roughness.
Measured as R8 was: the paused before/after pairs at the panes against R8 (`SMOKE_PAUSE=1`), `gpu-bench` at
`pane-graze-near` and `glass-pane` (the scene and "+ … mirrored"), and a smoke in a room with several panes, each pane
checked to reflect with and without the picture.

### Phase R9: tuning (was R7 until 2026-12-15; split in three, decisions "R9's scope")
H. Three sessions, then the PR offered; a fourth, R9d, added after R9c (decisions "After R9c" 1), and a fifth, R9e,
put before R9d (decisions "Probes before R9d").

#### Phase R9a: costs
The cost of R5's screen pass (its "Left open" 1: the composite and write-back, the pyramid, the depth resolved twice,
R4's bytes) and of R6's picture (its "Left open" 1: the textures it reads, its resolution, its taps), each measured as a
variant before it ships; the cuts that change no pixel ship. Then the MSAA fork measured (blended passes into the
resolved scene while SSR is on: time, and frozen-view pairs of water and glass edges) for the developer to decide, and
whether the forward march still pays for itself on surfaces with a planar base (open question 12).

#### Phase R9b: planar (done 2026-12-15)
R7's "Left open" 1 to 3 (the CPU of a plane, hidden water that still costs a mirrored view, the waterline spots) and
R8's (hidden panes that win the budget: since R8b only those in the frustum behind a wall; the lookup distance of the
`reflect` key). As built: the visibility walk and the view's marking (`Visibility`), the occlusion queries
(`PlanarOcclusion`), the waterline fill (`planar-reflection.glsl`); the lookup distance unchanged (decisions "R9b,
settled along the way").

#### Phase R9b2: the developer's planar items (decided 2026-12-15, during R9b; done 2026-12-16)
The four items of the decisions' "The developer's items", in this order (as built: decisions "R9b2's forks", and R9b2's
log):
1. **A surface whose plane has no picture, or whose picture has nothing where it reads it, reflects its probe.** At
   hw_doom's 639.5 −1082.9 24 (the player; the eye 22 higher), yaw 134.9, the left window reflects nothing, the
   windows on the right (which have the picture) do. R9b's run 5 saw the same in HEAD and in R9b's build, in the normal
   and the debug view. Find the cause first, on the GPU: such a surface should already take its probe, and SSR where
   it has no picture. A missing probe is the first suspect (the smoke prints `*39 ... probe leaf 0 list [] fallback -1`
   for an entity there; R8b gave brush entities' planes the probes of their faces' leafs).
2. **Beyond a distance a surface takes its probe instead of the picture** (the developer: for example beyond 1024
   units). Per fragment, with a fade over a band, or per plane by the nearest of its faces: to decide when building it
   (a fork if it changes what the budget measures).
3. **A fade between probe and picture where they switch**: over that distance, and over time where a plane gains or
   loses its picture (the budget, an occlusion answer, the frustum), so the reflection does not pop.
4. **Investigation: models lit in the wrong color.** At the first spot the power-up and the view model are lit blue
   (R9b's run 5: the power-up and the axe tinted blue in a sand-colored courtyard, the same in HEAD); at hw_doom's
   −138.4 −1266.4 88.4 "wrong color", by the developer's guess from the light grid's sampling. Confirm on the GPU what
   a model takes there (the light grid, `RecursiveLightPoint`, the ambient cube of a probe), then fix.

#### Phase R9c: look and correctness (done 2026-12-16)
`r_envprobe_strength` on brush surfaces' pictures (R8 deviation 5), R6 "Left open" 6 (opaque brush surfaces get a
screen reflection without a probe), open questions 5, 7 and 9 (5 and 7, the probe a leaf takes, now also fix R9b2's
item 4: models lit blue by the ambient cube of a probe from another place, open question 13; open question 8's sky fix
moved to R9b2, "R9b2's forks" 1), and the
planar blur's flicker (confirmed by the developer, decisions "R9's scope" 4): a Karis-weighted first level for the
planar picture, as `ssr-source.frag` builds SSR's, checked in motion with `r_planar_reflections_blur 1`; the blur's
default goes back to 1 only if the flicker stays gone, else it stays off. And the developer's glass behind glass
(decisions "The developer's item for R9c"). As decided: "R9c's forks". As built: R9c's log; the blur's default stays
0 (decisions "R9c, settled along the way" 1, confirmed by "The developer's look at R9c" 1). The PR moved behind R9d.

#### Phase R9e: the probes (decided 2026-12-16, after R9c; before R9d; done 2026-12-16)
Decisions "Probes before R9d". Open questions 7 and 13, and the developer's three spots (decisions "The developer's
look at R9c" 2; hw_doom, the player's origin, the eye 22 units higher): −670.8 −1495.3 24.9, −352 −1616.6 24.9 and
−1154 −15.1 24, where models are lit in a wrong color with `r_envprobe_max 128`.
1. **Measure first, change nothing.** At each spot, what a model takes: the light grid's color, the leaf's probe list
   and fallback, each probe's position and ambient cube, the ratio `envProbeAmbientRatio` gives. On the GPU and offline
   (`scripts/measure-probe-influence.mts`, R9c's scratch `leaf-probes.mts` and `cell-influence.mts`). The cause: the
   probe the leaf takes, the ratio, or both.
2. **The forks, each with a recommendation and measured where it can be:** which probes a leaf takes (open question
   7; cells around probes measured worse in R9c), and how models take light from probes (the developer's suggestion:
   the probe's cubemap at the model's normal on top of the light grid, instead of the ambient cube's ratio around the
   grid's color; from how other engines do it, and what it would double-count with the grid).
3. **Build what the developer chooses**, with tests that would catch a real bug. Verified on the GPU against R9c at
   all five spots (the three, and open question 13's two) and on hw_e1m2's water. Logged as "What actually shipped in
   Phase R9e"; committed with the developer's go.

#### Phase R9d: the reflected player's weapon, and the flicker walking toward a window (decided 2026-12-16, after R9c; the weapon added 2026-12-17)
**First, the reflected player's weapon** (decisions "The reflected player's weapon", 2026-12-17), committed on its
own before the flicker is measured:
1. **Confirm the cause on the GPU before changing anything.** In first person in front of a planar mirror or pane
   (hw_doom), with a held weapon: the body is among the mirrored views' entities and the weapon is not, and in the
   chase view the weapon is drawn.
2. **The fix, inside `ClientEntities`** (the boundary rule: `PlanarReflections` does not reach into its staging): the
   emit pass also resolves what is attached to the hidden first-person body, at any depth, without staging it for the
   view, and a method that states this (the body's own attached entities, for views that show the body) gives them to
   `#collectEntities` with the body. Whether the body's own `emit()` (its handler) should run in first person too
   is looked at on the way; it does not run now. Nothing changes in the chase view (no entity listed twice) or for
   entities attached to the view model.
3. **A test that would catch it:** a first-person emit pass with a body and a weapon attached to it (and a flash
   attached to the weapon): the view's entities hold neither, the body's attached entities hold both, resolved; in the
   chase view the view's entities hold both and the method gives nothing more. Checked to fail with the fix taken out.
4. **Verified on the GPU** at the same view (the weapon in the mirror, nothing else changed), committed with the
   developer's go.

**Then the flicker.** The developer's look at R9c (decisions "The developer's look at R9c" 1, "After R9c" 1):
walking toward hw_doom's window from origin 610 −670.6 24 (the eye 22 higher), yaw 269.9, shows a strong flicker with
`r_planar_reflections_blur 1`, and less of it at 0. Measure first, on the GPU, HEAD only (R9c's look was taken on R9c;
R9e changed only models since) unless a comparison needs another build: a camera path that walks toward that window
(R9c's runs strafed sideways; its scripts, `motion-blur.mjs` and `path-window.json`, are in
`/home/cr/.cache/claude-scratch/r9c/scripts/`), R0's flicker metric per cell, with the blur at 0 and 1 and
`r_planar_reflections` at 0 and 1, and the planar debug view to tell the picture's share from the probe's and the
screen's. Then the cause, then the fix, measured on the same path. The blur's default goes back to 1 only if the
flicker is gone with it.

**Then sprites in the mirrored view** (step 3, decisions "Sprites in the mirrored view", 2026-12-18): the mirrored
view draws the sprites among its entities after the opaque scene, blended as the transparent pass blends them, each
built so it faces the mirrored eye and is not culled. A test that fails without it; verified on the GPU at hw_e1m2's
water under its flames. **Last, step 4:** the wrap-up (Status, Testing, Documentation) and the PR offered.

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
- **R6:** `docs/reflections.md` (liquids and glass), `docs/refraction.md` if it names the history. Done: both, and
  `docs/shader-chunks.md` and `README.md`'s reflections line (it said "from the last frame").
- **R7:** `docs/reflections.md` (a section on planar reflections: the layering probe, planar, SSR; the planes, the
  budget, the cvars in its table), `docs/frame-profiling.md` (the `r_speeds 2` section of the planar render),
  `docs/shader-chunks.md` if the lookup becomes a chunk, `README.md`'s reflections line.
- **R8:** `docs/qsmat-format.md` (the opt-in key), `docs/reflections.md` (glass and mirrors). Done: both, and
  `docs/shader-chunks.md`, `docs/frame-profiling.md`, `README.md`'s rendering line.
- **R8b:** `docs/reflections.md` (which probes a brush entity's planes take, the fallback of a plane over the budget,
  the "without a probe" lines if they change, the blur in "Planar reflections"), `docs/shader-chunks.md` if
  `planar-reflection.glsl`'s lookup changes, `docs/frame-profiling.md` if the picture's mips get a section of their own.
  Done: all three (the mips run inside `compose`, no section of their own); `README.md` unchanged (it names planar
  reflections, not their blur).
- **R9b:** `docs/reflections.md` (hidden planes, the waterline, the cost of a plane, the known limits, the code list),
  `docs/frame-profiling.md` (`planar occlusion`), `docs/shader-chunks.md` (`planar-reflection.glsl`'s lookup,
  `view-projection.glsl`'s users). Done: all three; `README.md` unchanged (nothing a player or modder sees is new).
- **R9b2:** `docs/reflections.md` (the probe where a plane has no picture, the distance and the fades, their cvars if
  any), `docs/shader-chunks.md` if `planar-reflection.glsl` changes; for item 4 whatever doc describes the light a model
  takes. Done: `docs/reflections.md` (the sky in a bake, its known limit gone; the layering, the distance, the fades,
  the holder's advantage, the cost of a fade, the cvar table) and `docs/shader-chunks.md` (`uPlanarReflection` a
  weight, `uPlanarReflectionFade`, `shadeBrushSurface`'s probe share); item 4 changed no code, so no doc;
  `README.md` unchanged.
- **R9 (was R7):** `docs/qsmat-format.md` ("Tuning reflections"), `README.md`'s reflections line.
  Done in R9c: `docs/qsmat-format.md` ("Tuning reflections", new), `docs/reflections.md` (128 probes, their memory and
  the influence measurement; the strength over the whole reflection; no screen without a probe; the march's fade with
  the refraction; the brightness-weighted level and the blur's default), `docs/refraction.md` (copies where items
  overlap, the coplanar and mutual-behind sharing, an entity's glass per plane), `docs/shader-chunks.md`
  (`shadeBrushSurface` without a probe). `README.md` unchanged (its reflections line still holds);
  `docs/frame-profiling.md` unchanged (the level is drawn inside `compose`).
  Done in R9e: `docs/reflections.md` ("Reflections on models": the nearest probes that see the model; "Light from the
  surroundings": brightness only, and why; the leaf-list paragraph, the glint sources and the cvar table),
  `r_envprobe_ambient`'s description.
- **R9d step 3:** `docs/reflections.md` ("The mirrored view": the sprites and how they are built; "Known
  limitations": sprites only where a plane has a picture). Done.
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
  assertions); the temporal resolve's state (forgotten on resize and map change), as `reflection-history.test.ts`
  did (removed in R6 with the history).
- **R7:** the liquid batches split by plane (two water heights are two batches, one height in two rooms one plane);
  the candidates (the eye behind a plane, the budget, the order by area times reflectance); the mirrored camera (a
  point and the axes reflected, culling flipped); the oblique projection (a point on the plane lands on the near plane,
  one behind it is clipped); the visibility point on the eye's side (as built: the union of the batches' PVS, tested
  through `Visibility.MarkRevealed`); the samplers (`shader-programs.test.ts`). Done in R7.
- **R8:** the opt-in key (`material-binder.test.ts` or the qsmat parser's tests); the planes of a moved or rotated
  brush entity. Done in R8, with the planes per chain and batch, a brush entity's planes matched to the world's by
  equation, and each plane's rectangle and leafs from its own faces (`brush-model-renderer.test.ts`,
  `planar-reflections.test.ts`, `bsp-visibility.test.ts`).
- **R8b:** a regression test for the fallback's cause once it is confirmed: for example, a brush entity whose bounds'
  middle is in rock still binds the probes of the leafs its plane lies in (`env-probes.test.ts` or
  `brush-model-renderer.test.ts`). The blur's level (a flat mirror reads level 0, rougher reads higher, and the level
  does not depend on the distance) if it is computed in TypeScript; the glslang compile of the changed programs.
  Done: the per-plane probes (`brush-model-renderer.test.ts`, `env-probes.test.ts`, `env-probe-placement.test.ts`),
  the frustum test of an entity's plane, `RenderTarget`'s mip chain (`render-target.test.ts`); the level is computed
  in GLSL, so glslang's compile and link of every program covers it, and the GPU runs its look.
- **R9b:** done: `planar-occlusion.test.ts` (new: in view until an answer says hidden, asked every frame, the newest
  answer counts, matched by equation, the eye in a box, a plane whose answers never come, a map change, the GL state
  left behind), `planar-reflections.test.ts` (the boxes of a plane's surfaces, the budget skips a hidden plane),
  `visibility.test.ts` (the walk enters only marked branches, the view's marking kept aside and given back without
  reading the PVS), `brush-model-renderer.test.ts` (an entity plane's box where the entity puts it); the recording
  context answers occlusion queries; glslang compile and link of the new and changed programs.
- **R9b2:** a regression test for item 1's cause once confirmed; the distance and the fade's weights where they are
  computed in TypeScript; the glslang compile of changed programs; frozen views (and a short path for the fade) on the
  GPU. Done: `env-probe-baker.test.ts` (the bake draws the sky with its depth, then marks the far texels in alpha
  alone; the test that pinned the old order is replaced), `planar-reflections.test.ts` (surfaces beyond the distance,
  the holder's advantage, the fades in and out, a plane that leaves the view, the limit, the fade range, when a
  picture covers its plane), `renderer-init.test.ts` (the new cvar); the GPU check: R9b2's log.
- **R9c:** done: `transparent-sorting.test.ts` (a pane over one drawn with the same copy gets a copy of its own, items
  that do not overlap share one, the check against every earlier item of the copy, coplanar world batches share,
  touching rectangles do not overlap; an entity's glass plane marches within the distance only),
  `brush-model-renderer.test.ts` (an entity's glass split per plane with each plane's distance, a culled plane left
  out, opaque refracting glass per plane only below alpha 1, the entity's own item leaves its plane glass to the plane
  items, the picture bound only where the material reflects one, plane glass marches by its own plane's picture),
  `transparent-collect.test.ts` (its brush fixtures get a draw: a model without one is left out now),
  `env-probes.test.ts` (the strength is set without a usable probe), `render-target.test.ts` (every level of a
  mipmapped texture allocated at its size, levels made from a level a pass drew, the texture's unit made active
  before it is changed though the bind cache skips the bind); glslang compile and link of every program; the GPU
  check: R9c's log.
- **R9e:** done: `env-probe-placement.test.ts` (`NearestVisible`: a nearer probe behind a wall loses to a farther one
  in view, inverse squared weights nearest first, at most the count asked, a probe outside the PVS costs no trace, the
  trace cap ends the search, nothing where no probe sees the point, a probe at the point does not take all the weight),
  `env-probe-entity-choices.test.ts` (new: chosen again after a move, no trace within the move distance, a point in
  rock lifted, the leaf's fallback where nothing sees the point), `env-probes.test.ts` (`bindEntity`: the probe that
  sees the entity with all the weight and no fallback; its rock blocks sight now). The test world of
  `env-probe-placement.test.ts` moved to `test/support/envProbeWorld.ts`. Each new test was checked to fail with its
  rule broken (in a worktree); glslang compile and link of every program; the GPU check: R9e's log.
- **R9d step 3:** done: `sprite-model-renderer.test.ts` ("in a mirrored view": a parallel and an upright sprite, in
  water and in a window, wind the other way on the mirrored screen than in the view; a sprite stands in the world as
  in the view, so it hangs upside down in water; it faces the mirrored eye), `transparent-collect.test.ts`
  (`CollectSprites`: only sprites, none while entities are not drawn). Checked to fail at HEAD (in a worktree); the
  GPU check: R9d step 3's log.
- Browser: every phase from R2 on, frozen views and the paths, with the developer's go.

## Open questions

1. **R0:** whether the blade and lamp-streak screenshots need paths of their own beside `ssr-walk` (confirm on screen). Still open: only `ssr-walk` exists.
4. **R5, settled without the developer (2026-12-15):** one ray per 2 × 2 block at half resolution (Design F, as built 2);
   R9 (the tuning phase, called R7 when this was written) revisits it with the developer at the browser.
5. **Settled in R9c (2026-12-16, "R9c's forks" 3):** `r_envprobe_max` is 128 (the influence script on hw_doom: the
   fallback weighs on 24.4% of the face area at 64, 14.7% at 128; empty lists 809 → 373).
6. **R2 left:** why the parallax-corrected debug views (`r_envprobe_debug` 1 and 5) differ from R1's on walls and
   ceilings (R2 "Left open" 1).
7. **R3 left, R9 (was R7):** in a hall the first probe whose box holds a leaf takes all its weight, so a hall's grid probes,
   which share one box, collapse to one probe (debug 2 on `flat5-floor` is one color in R3, several in R2). Parallax
   correction fits that one probe to the hall; whether that looks worse than the nearest probe did is for the
   developer at the browser. If it does: shrink the boxes GrowBoxes widens, or make the influence of a grid probe a
   box around it rather than its room.
   **Moved to a follow-up plan after this PR (2026-12-16, "R9c's forks" 3):** a cell around each probe measured worse
   than the boxes (R9c's log); 128 probes ease it meanwhile. **That plan also takes (2026-12-16, decisions "After
   R9c" 2):** models lit in a wrong color at three hw_doom spots with 128 probes, and the developer's suggestion to
   light models from the probe's cubemap on top of the light grid (open question 13).
   **Moved back onto this branch as Phase R9e (2026-12-16, decisions "Probes before R9d"),** before R9d and the PR,
   together with open question 13.
   **R9e (2026-12-16, "R9e's forks" 2 and 3):** models no longer take a leaf's list. Surfaces keep it: a seam-safe
   per-pixel weighting by distance measured 25.9% or 20.4% of hw_doom's floor points whose strongest probe cannot see
   them (26.2% now), and lists without the cut overflow 8 entries in 826 leafs. **Still open for surfaces' reflections**;
   its fix needs lists that hold every candidate (longer lists, or a placement that makes fewer overlap).

8. **Fixed in R9b2 (moved from R9c, "R9b2's forks" 1). Reported by the developer 2026-12-15:** the env probes do not show the sky on
   hw_doom at `origin 1409 -1392.1 64` (the developer's printout; if it is the player's origin as in the turn-flicker
   report, the eye is 22 units higher). What the code says so far: the bake does draw it: `R.RenderProbeScene` calls
   `SkyBox.Draw()` first with depth writes off (so `envprobe-compose.frag` gives its texels `PROBE_DISTANCE_INFINITE`),
   gated by `Visibility.skyVisible`, which the bake's own `Visibility.MarkLeafs()` (view leaf = the probe's leaf) sets
   when a visible leaf has sky surfaces. So the call is there; whether the sky renderer draws into the bake's two-output
   target, with the bake's camera and uniforms, is where to look. Start with `r_envprobe_debug` on a probe that faces an
   open sky, then the sky renderer's `render()` under `EnvProbeBaker.#renderFace`.
   **Found while building R7 (2026-12-15), by reading the code, not yet confirmed on screen:** the sky renderers draw the
   sky polygons as a depth-only mask (`colorMask` off) and then the dome with `depthFunc(GREATER)`, so the dome shows
   only where the mask wrote depth. With depth writes off, as `RenderProbeScene` sets them, the mask writes nothing and
   the dome fails everywhere against the cleared 1.0: a probe never gets the sky. The fix has to keep the sky's texels
   infinitely far for the parallax (draw the mask with depth, then the dome, then clear the depth of the sky's texels;
   or let `envprobe-compose` take the mask as infinite). R7's mirrored view draws the sky with depth writes
   (`R.RenderMirroredScene`) and does show it. Phase for the fix not decided: R9, or a fix of its own.

9. **R6 left, for the developer:** glass beyond `r_refraction_distance` (1024) and translucent surfaces that do not
   refract are drawn by `brush`, which does not march, so they keep the probe alone and a pane's reflection changes from
   the screen's to the probe's where it crosses the distance. Options: (a) leave it (the probe at a distance, where
   the screen's detail matters less); (b) draw them with `brush-refract` at `uRefraction` 0 beyond the distance (they
   march, but lose the shadows `brush` gives them, and need the scene copy bound); (c) a program of its own for
   translucent non-refracting surfaces (`brush` plus the march, within the 16 samplers: `brush` has 15, the march
   needs 2, so one of its inputs has to go). Recommendation: (a) until the developer sees the pop, then (b).
   **Settled in R9c (2026-12-16, "R9c's forks" 4):** (a), and the march fades out with the refraction over the last
   quarter of the distance (`uRefractionFade`), so there is no step where a pane crosses it.
10. **R7, measured (2026-12-15), kept on unless the developer says otherwise:** whether the planar render keeps
    shadows and dynamic lights (the bake turns both off): without them a reflection misses a muzzle flash; with them it
    costs more. R7 measured no difference on hw_e1m2's water (the mirrored view 0.87 to 0.97 ms of GPU either way, the
    shadow maps are drawn for the view anyway; R7 "Verification"), so they stay on.
11. **Settled (2026-12-15):** the planar picture gets the blur at SSR's cone (option b). See the decisions ("R8's
    review"); built in Phase R8b.
12. **Settled (2026-12-15, R9a), confirmed in R9b with the picture showing:** no screen-space reflection over a planar
    picture (decisions, "R9a's forks" 2).
13. **Found in R9b2 (2026-12-16), fixed in R9c (128 probes, "R9c's forks" 3; checked on the GPU at both spots, R9c's
    log):** models lit blue or in a wrong color at two hw_doom spots (decisions "The developer's items" 4): the ambient
    cube of a probe from another place, not the light grid ("R9b2's forks" 2). At the corridor spot the leaf now lists
    #71 at −196 −1279 136 (HEAD: an empty list, the blind fallback #46), and the axe at the window is no longer purple.
    **The developer's look with 128 probes (2026-12-16):** still a wrong color at three other hw_doom spots, and their
    suggestion: the probe's cubemap on models, on top of the light grid (decisions "The developer's look at R9c" 2).
    Goes to open question 7's follow-up plan, after the PR ("After R9c" 2). **Now Phase R9e, before R9d and the PR
    (2026-12-16, decisions "Probes before R9d").**
    **Fixed in R9e (2026-12-16, "R9e's forks" 1 and 2), checked on the GPU at all five spots:** the cause was both, the
    ratio more than the probe. Models take the brightness of the ambient cube only (the color is the grid's) from the
    3 nearest probes that see their lighting point. The axe at the three spots goes from green to its own color.
14. **R9d, for the developer (2026-12-18):** the flicker walking toward hw_doom's window is `DEV_GLASS`'s normal map
    folding the planar picture at `reflect` 1.0. Lower the value in the developer's file (recommended, 0.25), shift
    the picture less per unit of `reflect` in the engine, a guard per pixel, or leave it: decisions "R9d's flicker:
    the fork".
    **Settled (2026-12-18, the developer):** option 1, `reflect` 0.1 in their file, and the docs' guidance; the blur's
    levels made with the bloom's downsample and the blur on by default (R9d's "the blur's levels" log).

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

### What actually shipped in Phase R2 (2026-12-14)

**Shipped** (committed on branch `reflections`; nothing under `source/game/hellwave` or `data/hellwave`, id1 untouched):

- **A flicker measure that sees SSR** (`scripts/renderer-capture/`, dev tools only): `flicker.mjs` gets a streaming
  `FlickerAccumulator` (`flicker()` wraps it, same output as before), the lower half of the grid (`lowerHalf`),
  `packBrightness`, `differenceMask` and `maskedFlicker`. `motion.mjs` keeps the frames of all four settings (packed to
  1/64 level, replayed out of the page in 48 MB batches) and measures two masks after the runs: **probe** (pixels where
  "ssr off, probes on" and "ssr off, probes off" differ by more than 2 levels: what probes touch) and **ssr** (where
  "ssr on, probes on" and "ssr off, probes on" differ: what SSR touches). Each run reports mean, lower half and both
  masked means with their coverage; `<mask>-mask-<mode>-first.png` shows a mask. `MOTION_UNITS` overrides the path's
  `unitsPerFrame`. `capture.mjs` gets `CAPTURE_VIEWS=<file>` (a views file's views as `10-<name>.png`) and
  `CAPTURE_DEBUG=1,5` (each also with `r_envprobe_debug` set); `views/hw_doom-reflections.json` gets the ceiling view
  `ssr-walk-ceiling`. `harness.mjs`: a console retry leads with a space (the first keystroke after the drawer opens was
  swallowed on every attempt, `]_envprobe_debug 1`), and a failed command reports the console's last lines.
- **The probe atlas** (Design C, `plans/reflections.md` section S): new `renderer/lighting/EnvProbeAtlas.ts` (static
  facade): one `TEXTURE_2D_ARRAY` of octahedral maps, edge 2 × `r_envprobe_size`, `EnvProbeBaker.LevelsOf(size)` levels
  (5 at 64: 128 to 8), `RGBA16F` with distance in alpha (`RGBA8` in LDR), one layer per probe, made with `texStorage3D`;
  the data texture `RGBA32F`, one row of `PROBE_DATA_TEXELS` = 11 texels per probe (0 origin + max lod, 1 box mins +
  light, 2 box maxs + shown, 3 to 8 the ambient cube +X, −X, +Y, −Y, +Z, −Z, 9 influence mins + blend margin, 10
  influence maxs; 9 and 10 hold the projection box and margin 0 until R3). `writeRow(s)`, `bind(program)`,
  `attach(target, place, level)`, `copy(from, to)` (blit per level), `createBakeTexture()`, `memoryBytes`.
  `MAX_PROBE_LAYERS` = 256 (WebGL 2's guaranteed minimum): `EnvProbes.#placeSites` caps `env_cubemap` entities and
  `r_envprobe_max` to it.
- `include/octahedral.glsl` (`octahedralEncode`/`octahedralDecode`, Quake axes, folded on −Z so the upper hemisphere is
  the inner diamond). `include/envprobe.glsl` reads everything per probe from the data texture by slot
  (`probeTexel(index, texel)`), samples `sampler2DArray` with `textureLod`; `envprobe-filter.frag` writes one level of a
  layer per draw (`octahedralDecode(vTexCoord)`, no `uFace`).
- **Draws bind slots**: `EnvProbe.texture` → `bake: EnvProbeBake | null` (`{ texture: GLRenderTexture | null, ambient }`,
  `null` texture = the bake sits in its probe's layer). `EnvProbes.bind` binds the atlas (unit 15 `tEnvProbes`, 16
  `tEnvProbeData`) and writes `uProbeSlots` (ivec2, −1 none) plus the per-draw floats; the 14 probe uniforms per program
  (origin, box, max lod, light, ambient, ×2) are gone from all seven programs. `DefaultTextures.blackCube` →
  `blackProbeArray` and `emptyProbeData`. `RenderTarget.attachColorLayer`/`attachColorTexture`.
- **Kept bakes** (`EnvProbeBaker`): the shown bake is the layer; a kept bake that is not shown is a 2D octahedral texture
  of the same size. Showing a kept bake swaps it with the layer by blits through one spare texture
  (`#moveIntoLayer`/`#keepShownBake`); a job for the shown variant filters straight into the layer.
  `EnvProbeVariantCache.contains`. `r_envprobe_list` prints the atlas (edge, levels, layers) and each probe's layer.

**Deviations:** none in substance from Design C. Chosen inside it: blits, not `copyTexSubImage`, for the swaps (float
formats); one global spare texture instead of one per probe; `MAX_PROBE_LAYERS` a constant instead of a query (the
placement runs without a context in tests and on the server); no gutter at the octahedral edges (see Verification).

**Tests:** `shader-programs.test.ts`: the per-uniform copy tests folded into "every program that reflects has the probe
atlas on unit 15, its data on 16 and the probe slots". `env-probes.test.ts`: `bind` rewritten for slots (none → −1 and
strength 0, cached per key, debug), "takes no more env_cubemap entities than the atlas has layers".
`env-probe-baker.test.ts`: the atlas storage (`texStorage3D(TEXTURE_2D_ARRAY, 5, RGBA16F, 128, 128, 1)`), memory
(layer + data row + bake resources), the filter draws into the layer, the data row, a read-back rewrites rows, a kept
variant copied out and swapped in (blit counts 5/15/25, memory 2× and 3× a layer), one variant needs no blit.
`recordingContext.ts`: `TEXTURE_2D_ARRAY`, `RGBA32F`. Octahedral round trip checked in JS (7e-16, upper hemisphere
inside the diamond) and by glslang compile and link of every program (`shader-library.test.ts`). `npm test`: 3727 pass,
0 fail. `npm run typecheck`: 0 errors. ESLint clean on the touched files.

**Measurement** (`ssr-walk`, real GPU (AMD Radeon 890M, radv), production builds of the R1 tree (HEAD, in a separate
worktree) and of the R2 tree, the same materials). The new baseline, taken on the R1 tree before any atlas work, and R2
beside it. Mean / lower half / probe mask / ssr mask (the masks cover 63.6 to 63.9% and 26.3 to 26.8% of the pixels):

| Run | Setting | R1 (baseline) | R2 |
|---|---|---|---|
| quarter, 1 unit, paused | ssr on, probes on | 3.090 / 3.712 / 3.606 / 4.314 | 3.090 / 3.713 / 3.606 / 4.314 |
| | ssr off, probes on | 3.082 / 3.698 / 3.594 / 4.305 | 3.082 / 3.697 / 3.594 / 4.305 |
| | ssr on, probes off | 3.122 / 3.823 / 3.666 / 4.492 | 3.122 / 3.823 / 3.667 / 4.492 |
| | ssr off, probes off | 3.122 / 3.823 / 3.666 / 4.492 | 3.122 / 3.823 / 3.667 / 4.492 |
| quarter, 1 unit, running | ssr on, probes on | 3.093 / 3.713 / 3.612 / 4.325 | 3.093 / 3.713 / 3.610 / 4.323 |
| | ssr off, probes on | 3.086 / 3.698 / 3.600 / 4.318 | 3.086 / 3.698 / 3.599 / 4.318 |
| | ssr on, probes off | 3.126 / 3.824 / 3.672 / 4.502 | 3.126 / 3.824 / 3.671 / 4.503 |
| | ssr off, probes off | 3.135 / 3.824 / 3.680 / 4.501 | 3.167 / 3.824 / 3.703 / 4.502 |
| full, 1 unit, paused | ssr on, probes on | 4.864 / 4.967 / 5.643 / 5.798 | 4.864 / 4.966 / 5.644 / 5.798 |
| | ssr off, probes on | 4.845 / 4.929 / 5.613 / 5.765 | 4.845 / 4.929 / 5.614 / 5.765 |
| | ssr on, probes off | 4.867 / 5.079 / 5.657 / 5.997 | 4.867 / 5.078 / 5.658 / 5.996 |
| | ssr off, probes off | 4.866 / 5.078 / 5.656 / 5.995 | 4.866 / 5.079 / 5.657 / 5.993 |
| full, 0.25 unit, paused (313 frames) | ssr on, probes on | 0.883 / 0.868 / 0.975 / 0.994 | 0.882 / 0.867 / 0.974 / 0.993 |
| | ssr off, probes on | 0.843 / 0.788 / 0.913 / 0.876 | 0.842 / 0.788 / 0.911 / 0.872 |
| | ssr on, probes off | 0.854 / 0.816 / 0.928 / 0.915 | 0.854 / 0.816 / 0.928 / 0.915 |
| | ssr off, probes off | 0.854 / 0.816 / 0.928 / 0.915 | 0.853 / 0.816 / 0.927 / 0.914 |
| full, 3 units, paused (27 frames) | ssr on, probes on | 9.508 / 7.950 / 10.098 / 8.819 | 9.506 / 7.947 / 10.098 / 8.813 |
| | ssr off, probes on | 9.486 / 7.910 / 10.063 / 8.782 | 9.486 / 7.910 / 10.065 / 8.779 |
| | ssr on, probes off | 9.439 / 8.097 / 10.047 / 9.104 | 9.439 / 8.095 / 10.049 / 9.100 |
| | ssr off, probes off | 9.438 / 8.094 / 10.046 / 9.103 | 9.440 / 8.095 / 10.050 / 9.101 |

- **The measure that sees SSR** is the full-size run at 0.25 units per frame: SSR on minus off (probes on) is +0.039
  on the grid mean, +0.080 on the lower half, +0.062 under the probe mask and **+0.118 (+13%) under the ssr mask**
  (R1); at 1 unit per frame it is +0.008 to +0.037, at 3 units +0.022 to +0.040, lost in the step's own change. R3 and
  R5 are judged by **"full, 0.25, ssr mask"** (`MOTION_SCALE=1 MOTION_MODES=paused MOTION_UNITS=0.25`), beside the
  quarter-size run for continuity with R0.
- **R2 against the baseline:** every run within 0.004 but one: the ssr mask of "ssr off, probes on" at 0.25 units is
  0.872 against 0.876 (better), and "ssr off, probes off, running" 3.167 against 3.135 is the drifting-particle outlier
  of R0 and R1 (worst frames 1 to 3, the difference picture shows the particles in the upper right; no probe code runs
  with probes off). SSR's share at 0.25 units: +0.121 under the ssr mask (R1 +0.118). **The atlas does not change the
  flicker on the path**, as expected for a phase that keeps the picture.
- The R2 run at 0.25 units logged three `ERR_INSUFFICIENT_RESOURCES` resource loads during start-up (none in R1's);
  its numbers match R1's, so nothing the path shows was missing.
- Scratch outputs (not kept): `base/r1-*` and `base/r2-*` in the session's scratchpad; worst frames under each run's
  `<setting>-<mode>/worst-*`.

**Verification:**

- **Frozen views** (`capture.mjs`, software GL, `CAPTURE_VIEWS=views/hw_doom-reflections.json CAPTURE_DEBUG=1,5`,
  R1 twice for the noise, R2 once). Mean absolute difference of the right part of each view (left of x = 400 is the
  `r_speeds` text), R1 against R1 / R1 against R2: plain views 0.07–1.03 / 0.07–1.31 (`flat5-floor` 1.03 / 1.31,
  `starg3-wall` 0.45 / 0.91, `support3` 0.85 / 1.09, the rest within 0.5 of the noise); `r_envprobe_debug 1`
  0.05–1.05 / 0.76–13.83; debug 5 0.06–1.07 / 0.78–52.59. So the plain picture changes by about a level, the
  resampling the design expects. The parallax-corrected debug views change much more on walls and ceilings
  (`ssr-walk-ceiling` debug 1 13.8 and debug 5 52.6, `starg3-wall` 9.8 / 29.3, `metal-b` 6.5 / 18.4) and little on
  floors (`flat5-floor` 3.2 / 3.1). Debug 5 draws fract(distance / 128), so a few units of distance are tens of
  levels; on the walls the bands only shift, but the smooth ceiling (`ssr-walk-ceiling`, its plain view does not
  reflect: 0.0 difference) shows vertical "drips" in R2 where R1 draws clean bands.
- **The fold**: no seam on the ceiling. A debug output that marked where the corrected direction reads within 2 texels
  of the octahedral square's border showed the border only in a narrow strip, not where the drips are, so no gutter
  was added (Design C's condition for one).
- **What the drips are not** (each checked, in a separate worktree with the developer's watch build left alone):
  the layer's contents (probe 6, read back from the atlas: colors within 0.03 and distances within 1% of R1's cube read
  back the same way, apart from texels on silhouettes, where the level-0 copy interpolates between near and far: 35552
  between sky 64992 and a wall); the data rows (read back from the GPU, exactly the probe's fields); the probe bound
  (the same slot on the whole ceiling in both trees); the box projection (debug 3, the mirror without parallax, differs
  by 1.3 levels); the normal map (debug 5 with the geometric normal still drips in R2, not in R1); a NEAREST level-0
  copy (drips stay); NEAREST sampling (gives blocks, not drips); precision (both trees run highp). A CPU replay of the
  parallax iteration over the read-back cube and layer gives the same bands for both (3 to 11 levels apart), but did
  not reproduce either GPU picture (the replay's camera does not match the engine's view), so the cause is not found:
  see Left open 1.
- `r_envprobe_list`, a size switch (`r_envprobe_size`) and a kept bake swapped in by a switched light were **not**
  checked in a browser (unit tests cover the swap's blits and memory).

**Docs:** `docs/reflections.md` (what a probe knows, kept bakes, prefiltering, "Storage: the atlas", memory, ambient
cost, `r_envprobe_list`, the variants row, the code list with `EnvProbeAtlas` and `octahedral.glsl`),
`docs/shader-chunks.md` (`envprobe.glsl`, `octahedral.glsl`), `docs/browser-verification.md` (the masks, the step
size, `MOTION_UNITS`, `CAPTURE_VIEWS`/`CAPTURE_DEBUG`, `EnvProbes`/`EnvProbeAtlas` on `window.engine`, the console
retry). `window.engine` gets `EnvProbes` and `EnvProbeAtlas` (`bootstrap/createBrowserClient.ts`) for read-backs.

**Decided without the developer:**

1. The masks come from the four runs (a setting on against off, more than 2 levels apart) instead of a reflectivity
   mask: no engine change, and it measures exactly what probes and SSR touch. The plan's "lower half" is reported
   too. A probe mask alone covered 64% of the picture, so the SSR mask was added.
2. SSR is judged at full size, 0.25 units per frame (the only run where it shows clearly, +13% under its mask).
3. The frames are kept out of the page, packed to 1/64 level and replayed in 48 MB batches, so four settings fit in
   memory at full size; the R0 run order is kept.
4. `MAX_PROBE_LAYERS` = 256, a constant (WebGL 2's guaranteed minimum) instead of `MAX_ARRAY_TEXTURE_LAYERS`: placement
   runs without a context; a map with more `env_cubemap` entities keeps its first 256.
5. One spare texture for all swaps; copies are blits, one per level, which work the same for every format of the
   atlas; the influence texels 9 and 10 hold the projection box with margin 0 until R3.
6. No gutter at the octahedral border (the border check above found nothing there).
7. `capture.mjs` gets `CAPTURE_VIEWS`/`CAPTURE_DEBUG` and the views file a ceiling view, rather than a separate
   script.
8. The R2 frozen-view difference on parallax-corrected debug views is logged, not fixed: the flicker numbers do not
   move, the plain views change by about a level, and every part of the atlas checked equals R1. Stopping R2 for it
   would hold up R3, which replaces how a surface picks probes anyway; pixels are judged by the numbers.

**Left open:**

1. **Parallax-corrected debug views differ from R1's on walls and ceilings** (above). Not explained: layer, rows,
   slots, box projection and normals are ruled out. Next leads: run `ssr-walk-ceiling` with `r_envprobe_parallax 0`
   and 1 at one `PARALLAX_STEPS` against two, or have the shader write the first iteration's distance into the
   picture in both trees, to see which step departs; or replay the iteration on the CPU with the engine's own camera
   (`Camera.refdef` and the projection from the page, not a hand-made one). Watch it in R3, which rebuilds the
   per-pixel probe choice on top of the same lookup.
2. Silhouette texels: the level-0 copy samples the scratch cube linearly, so distances on a silhouette are averages of
   near and far (R1's 1:1 copy had none). Harmless on the path (numbers equal), but a nearest read of the alpha at
   level 0 (a second sampler object on the scratch cube) is the fix if R3's measurements point at it.
3. Not verified in a browser: `r_envprobe_list`, an `r_envprobe_size` switch, a kept bake swapped in by a light.
4. Open question 1 (more paths) unchanged.

### What actually shipped in Phase R3 (2026-12-14)

**Shipped** (committed on branch `reflections`; nothing under `source/game/hellwave` or `data/hellwave`, id1
untouched):

- **Placement** (`EnvProbePlacement.ts`): `AssignLeafs` returns the fallback (`Int16Array`, the old primary); the
  secondary, `SECONDARY_MIN_CLEAR`, `#chooseSecondary` and `EnvProbeLeafPairs` are gone. New: `PROBE_LIST_SIZE` = 8,
  `InfluenceWeight(box, margin, point)` (the shader's weight on the CPU), `InfluenceLists(world, probes, boxes,
  margin)` → `{ leafLists, overflows }` (candidates by `leafsInBox` + PVS + a clear line from a sample point; probes
  taken smallest box first and a leaf skipped once a taken box holds everything it draws; agreement on shared faces to a
  fixed point; sorted, ended at the covering probe, cut at 8), `BatchLists`, `Assign(world, sites, reach, margin)` (the
  steps after placement, for `NewMap` and the script). `EnvProbeWorld` gets `leafsInBox` (the BSP walked with
  `boxOnPlaneSide`, `BrushEnvProbeWorld.#collectLeafs`); `EnvProbeFace` gets `mins`/`maxs`.
- **EnvProbes.ts:** `EnvProbe.blendDistance`; `bind(program, list, fallback)` writes `uProbeList[0]` (`uniform4iv`) and
  `uProbeFallback`, takes unbaked probes out (slot kept), strength 0 only when nothing is left, caches per program by
  the 9 values; `bindLeaf`, `bindBatch`, `bindEntity` call it; `probesOfLeaf`, `probesOfBatch` new, `probeOfEntity`
  removed (unused); `PROJECTION_REACH` exported. `Glints.bind(program, point, list, fallback)`.
  `EnvProbeAtlas.writeRow`: texel 9 w is the blend distance. Cvar `r_envprobe_blend` → `r_envprobe_blend_distance`
  (64, next map).
- **Shaders** (`include/envprobe.glsl`): `uProbeList` (`ivec4[2]`), `uProbeFallback`; `EnvProbeBlend` (9 weights),
  `envProbeBlend(worldPos)` (computed once per fragment), `envProbeNoBlend`, `blendProbe`, `hasEnvProbe`,
  `probeInfluence`, `strongestProbe`; `sampleEnvProbe`, `envProbeOcclusion`, `envProbeIrradiance`,
  `envProbeAmbientRatio`, `envProbeDistanceBands` take the blend (weights under 0.004 not read, the rest scaled up).
  `brush-shading.glsl` computes the blend only when the material reflects, takes environment light or a debug view is
  on (a uniform test); debug 2 sums the probe colors by weight; debug 5 uses the strongest probe.
  `entity-lighting.glsl` and `turbulent.frag` follow. `ShaderPrograms.ts`: the two uniforms in all seven programs,
  `uEnvProbeBlend` out.
- **`scripts/measure-probe-influence.mts`** (dev tool): runs `Assign` on a BSP in Node; prints list sizes, cut leafs,
  shared faces whose listing leafs weigh a probe differently at sample points (split by whether a cut list is
  involved), faces with differing fallbacks, the face area the fallback weighs on and where it can switch.

**Deviations from Design D:**

1. The margin is outside the box (decided with the developer, see Decisions).
2. The plan's invariant ("both lists hold every probe whose box covers the face") does not hold by itself: visibility
   differs between leafs. Added the agreement pass; measured, it is what the invariant test catches (disabling it fails
   "gives both leafs every probe that reaches the face").
3. Lists end at the first probe whose box holds what the leaf draws: without it 476 of 3851 leafs overflowed on
   hw_doom (a hall's grid probes share one box) and 133 shared faces disagreed; with it 34 overflow. A leaf's faces
   reach past its bounds (Quake lists a face whole), so "what it draws" is bounds plus faces: with bounds alone the
   fallback area moved (24.4 → 24.9%), with faces it is exact again.
4. Probes are processed smallest box first and covered leafs skipped: 48 000 → 26 000 traces, 544 → 300 ms in Node on
   hw_doom, same weights (fallback area and agreement unchanged).
5. `uProbeList` as `ivec4[2]` as planned; the leaf boxes by BSP walk, not by overlap with the leaf's bounds (the
   architecture rule). The two box tests that remain (`#boxesOverlap`, `#holds`) test the support of the influence
   weight, which is a box by design, not the map.

**Tests:** `env-probe-placement.test.ts`: the test world gets face bounds, one object per face and `leafsInBox`; the
secondary tests replaced by `InfluenceWeight` (full weight on the box's sides, the falloff and product, no margin),
`InfluenceLists` (no probe through a wall, a margin into an open room, order, ending at a covering box, not ending
when a face reaches past the leaf, overflow keeps the smallest boxes and names the leaf, a shared face gets every probe
that reaches it, a probe that does not reach the face is not handed over), `BatchLists`. `env-probes.test.ts`: `bind`
rewritten for list and fallback (unbaked probes out, fallback or list alone, strength 0, baking, `r_envprobe 0`, caching
of list and fallback, per program), `NewMap` checks `blendDistance` and `probesOfLeaf`/`probesOfBatch`.
`env-probe-baker.test.ts`: the influence texels of the data row. `shader-programs.test.ts`, `renderer-init.test.ts`
follow the uniforms and the cvar. glslang compiles and links every program. `npm test`: 3733 pass, 0 fail.
`npm run typecheck`: 0 errors. ESLint clean on the touched files.

**Measurement:**

- **Influence script on hw_doom** (64 probes, margin 64): 3851 leafs with faces: 809 empty lists, 1982 with one probe,
  ..., 58 with eight; 34 cut. 1910 of 11979 faces listed by two or more leafs: 18 weighed differently, **0 of them
  without a cut list**; 677 with different fallbacks. The fallback weighs on **24.4%** of the face area (mean 0.91
  there); where it does and the listing leafs' fallbacks differ: **1.6%** (what can still switch). No probe at all:
  0.0%. At `--max 128`: 15.5% and 1.5% (56 cut).
- **`ssr-walk`, real GPU (AMD Radeon 890M, radv), production build of the working tree, same materials as R1 and R2**
  (`doom.qsmat.json` last changed 00:33). Mean / lower half / probe mask / ssr mask:

  | Run | Setting | R2 | R3 |
  |---|---|---|---|
  | full, 0.25 unit, paused | ssr on, probes on | 0.882 / 0.867 / 0.974 / 0.993 | 0.882 / 0.869 / 0.976 / 0.991 |
  | | ssr off, probes on | 0.842 / 0.788 / 0.911 / 0.872 | 0.842 / 0.787 / 0.912 / 0.870 |
  | | ssr on, probes off | 0.854 / 0.816 / 0.928 / 0.915 | 0.852 / 0.816 / 0.927 / 0.912 |
  | | ssr off, probes off | 0.853 / 0.816 / 0.927 / 0.914 | 0.853 / 0.816 / 0.928 / 0.913 |
  | quarter, 1 unit, paused | ssr on, probes on | 3.090 / 3.713 / 3.606 / 4.314 | 3.094 / 3.714 / 3.600 / 4.311 |
  | | ssr off, probes on | 3.082 / 3.697 / 3.594 / 4.305 | 3.086 / 3.698 / 3.586 / 4.299 |
  | quarter, 1 unit, running | ssr on, probes on | 3.093 / 3.713 / 3.610 / 4.323 | 3.098 / 3.715 / 3.609 / 4.321 |
  | | ssr off, probes on | 3.086 / 3.698 / 3.599 / 4.318 | 3.095 / 3.698 / 3.600 / 4.322 |
  | | ssr on, probes off | 3.126 / 3.824 / 3.671 / 4.503 | 3.294 / 3.824 / 3.693 / 4.492 |

  SSR's share under its mask at 0.25 units: +0.121 (R2 +0.121). **R3 does not move the flicker on `ssr-walk`**: the walk
  stays in one room, where the old pairs did not switch. The one outlier ("ssr on, probes off, running" 3.294, worst
  frames 20 to 23) is the running-game outlier of R0 to R2 (probes off: no probe code runs). The paths that would show
  R3's change (the floor under the lamp column, the blade) still do not exist (open question 1).
- Placement and lists in Node on hw_doom: 230 ms placement, 350 ms assignment and boxes, 300 ms lists.

**Verification:**

- The GPU runs above are the browser pass for the paths (pages booted hw_doom with all settings; no browser left).
- **Frozen views** (`capture.mjs`, software GL, `CAPTURE_VIEWS=views/hw_doom-reflections.json CAPTURE_DEBUG=1,2,5`, R2
  built in a separate worktree): one full R2 capture, one R3 capture with 39 of 49 views (the rest of the R3 and the
  second R2 capture failed: console timeouts and one page crash, on both trees). **Debug 2 shows the change:** on
  `metal-b` the pillar is a blue and a green band with a hard edge in R2 and a smooth blue-to-green gradient in R3; on
  `flat5-floor` R2 tints the floor in three probes' colors with edges, R3 in one (see open question 7). No pixel
  comparison: R2's "plain" `flat5-floor` came out with debug 5 still on (the `r_envprobe_debug 0` after the previous
  view was swallowed), so that capture's plain views are not trustworthy.
- Not verified: the frozen plain views before and after, `r_envprobe_debug` 1 and 5 on walls and ceilings (R2's open
  difference), models and liquids weighing several probes, the load time in the browser, a probe that bakes while
  others are shown (a slot that turns from -1 to its index).

**Docs:** `docs/reflections.md` ("Which probe a surface takes" and "Blending two probes" → "Influence: which probes a
pixel takes" with the script's numbers; the data row, models, ambient cube, glints, the cvar table, debug 2 and 5,
load time, known limits, code list), `docs/shader-chunks.md` (`envprobe.glsl`'s row).

**Decided without the developer:**

1. The agreement pass, the ending at a covering box and the smallest-first skipping (deviations 2 to 4): each keeps the
   per-pixel weights the plan asked for and was measured.
2. The fallback stays the per-leaf primary, as planned, though it can differ between leafs that list one face (1.6% of
   hw_doom's face area); making it per face would be the "one leaf's pair per face" the developer found worse.
3. Probes that are not baked are -1 in their slot, not compacted: the shader skips -1, and the cache compares slots.
4. The blend is computed in `brush-shading.glsl` only when the material reflects, takes environment light or a debug
   view is on, so matte walls do not read eight data rows.

**Left open:**

1. Open question 7 (one probe per hall), for the developer at the browser: `r_envprobe_debug 2` shows it.
2. `capture.mjs` (`harness.mjs` `enter`) does not check that a cvar took; a swallowed `r_envprobe_debug 0` poisons the
   next plain view. Fix before R4's no-pixel-change proof: read the cvar back after `enter`.
3. The capture harness failed 5 of 7 attempts today on software GL (console timeouts, one crash), on both trees; not
   investigated.
4. Open questions 1 and 6 unchanged.
5. Committed with the developer's go.

### Investigation: reflections flicker while only turning (2026-12-14 to 2026-12-15, done)

**Report:** the reflections flicker when the developer only turns the mouse, standing still. Printout (an edict dump):
`v_angle 3.8 229.4 0`, `origin 16.8 -55.9 24.9`. Seven screenshots of a slow right turn (HUD clock 01:32 to 01:39)
show, on the `FLAT_FLAT5_4` floor, a dark wavy "crack" just left of the lamp column's base in some frames (3, 5, 7) and
not in others (4, 6), and a bright streak under the lamp in the first frame that is fainter in the second. The rule
asked for: find and measure the cause first, no code change until the developer agrees; candidates 1 (SSR), 2 (a face
drawn from another leaf), 3 (uniform caching in `EnvProbes.bind`), 4 (models, the view model), 5 (anything else).

**State: done (2026-12-15).** The investigation changed nothing in the engine; the agreed view-vector fix that came
out of it is logged in "What shipped: the view-vector fix (2026-12-15)" below. New: `scripts/renderer-capture/paths/lamp-turn.json`
(the turn: eye 16.8 -55.9 46.9, yaw 249.4 to 209.4 at 0.25° a frame, pitch 3.8, 40 warm-up frames, 161 measured).

**Where the material is** (outside the repo; delete `/home/cr/.cache/claude-scratch/5164e0f6` when the investigation
is done):

- Scratch scripts, `/home/cr/.cache/claude-scratch/5164e0f6/scripts/`: `turn-capture.mjs` (motion.mjs's replay,
  paused with the clock pinned; reads every cvar back from the console and fails if one did not take; writes every frame
  full size as gzip (luminance, or RGB for `"rgb": true`), per frame the camera, the frustum and the world leafs the
  opaque pass bound (`EnvProbes.bindLeaf` between `R.RenderScene` and `R.DrawEntitiesOnList`), and once `map.json` with
  every leaf's list, fallback and faces, the faces' vertices and materials, and the probes). Usage:
  `node turn-capture.mjs <distDir> <outDir> <pathFile> <settingsFile> [port]`. `leaf-switch.mjs <runDir> <setting>`
  (which leaf drew each face in each frame, changes while in the frustum, the weight difference of the two leafs).
  `stabilized.mjs <runDir> <spec...>` (spec = a setting or `a-minus-b`): the **world-stabilized** second difference.
  A pure turn slides the whole picture, so the screen-space metric of motion.mjs measures mostly sliding texture;
  here every pixel of frame t is reprojected into t-1 and t+1 with the recorded cameras (exact for a rotation) and read
  bilinearly, so the difference is taken at one world direction; it masks the view model (from `default` against
  `noviewmodel`, which run B does not have: give it an empty mask there) and writes heat maps and the worst frame.
  `crop.mjs` tiles crops of frames (rows settings, columns frames).
- Builds: `dist-diag/` (a copy of HEAD's tree in `tree/`, `node_modules` linked, plus a **diagnostic
  `r_envprobe_debug 6`** in `brush-shading.glsl`/`ssr.glsl`: red = the march found a hit, green = the final screen
  weight `ssrHit.a × ssrFade`, blue = `ssrFade`; gamma is applied after, so threshold red at 128). The plain HEAD build
  was in the session scratchpad on `/tmp` (may be gone; rebuild per docs/browser-verification.md section 8).
- **`/tmp` is out of space for frames:** it has a per-user quota and other sessions' scratch already fill it (a run
  failed with EDQUOT after 74 MB). Frames go under `~/.cache/claude-scratch/`.
- Runs: `run-a/` (7 settings, analyzed) and `run-b/` (6 settings, taken, **not analyzed**).

**Position:** the printout is the player entity's origin, so the eye is 22 units higher (z 46.9); `info_player_start`
stands at z 24 on the floor at 0, and the screenshots' far floor line sits well below the screen's center, as from a
higher eye. Run A used z 24.9 as the eye (as `ssr-walk` does, which was taken from the same kind of printout: so
`ssr-walk` probably looks from knee height; to confirm with the developer). Even so the screenshots look closer to the
medkit (`item_health` at -128 -328 0, about 308 units from the printed origin) than any frame here, about 1.7× its
size: the printout may be from another moment than the screenshots. Unconfirmed.

**Run A** (production build of the working tree, real GPU AMD Radeon 890M radv, 960×720, fov 90, eye z 24.9, view
model carried rigidly by the script, all 64 probes baked and shown, every cvar read back):

| Signal (world-stabilized, levels of 255) | mean | lower half |
|---|---:|---:|
| `r_envprobe 0` (no reflections) | 0.999 | 0.810 |
| `r_ssr 0` | 1.023 | 0.828 |
| default (`r_ssr 1`, `r_ssr_temporal 1`) | 1.081 | 0.949 |
| `r_ssr_temporal 0` | 1.082 | 0.950 |
| `r_drawviewmodel 0` | 1.037 | 0.862 |
| probe layer (`r_ssr 0` − `r_envprobe 0`) | 0.552 | 0.710 |
| SSR layer (default − `r_ssr 0`) | 0.359 | 0.705 |
| SSR layer, temporal off | 0.360 | 0.707 |
| `r_envprobe_debug 2` (weights as colors) | 0.491 | 0.478 |

Whole-picture means are dominated by bilinear resampling of normal-mapped detail; what decides is where the signal sits:

- **Candidate 2 ruled out (measured):** over 161 frames, 72 352 face-frames in the frustum, 16 279 of them listed by
  two or more leafs, 554 reflective faces: **0** faces whose drawing leaf changed while they were in the frustum; the
  order of the common leafs never changed (it changes only with the view leaf, `Visibility.#walkMarkedNodes`). Also by
  construction: `_expandLeafBoundsForSurface` grows each leaf's bounds over every face it lists, so a leaf with a face in
  the frustum always passes `Camera.CullBox`; depth is `LESS` and every copy has the same vertices, so the first leaf in
  the order draws the face.
- **Candidate 3 ruled out for the world:** `r_envprobe_debug 2` stays still on the floor while turning (its worst
  stabilized frame shows only geometry edges); the only writer of the probe uniforms is `EnvProbes.bind`, and every
  bake path calls `resetBinds`.
- **Candidate 4:** the view model bound leaf 509 (list 36 33 35 6 42, fallback 35) in all 161 frames: no switch on this
  path. **Side finding, not the flicker:** every entity of the entity pass bound **leaf 0** (no probes): the probe leaf
  of an entity is the leaf of `GetEntityLightSamplePoint`, which is the bare origin, and an item at z 0 stands on the
  floor plane, which resolves to the solid leaf. So items on the floor (and brush entities with origin 0 0 0) get no
  probe at all. To be checked and reported separately.
- **`r_ssr_temporal` changes nothing (0.001)**, explained by the code: the history blends only the color; its alpha
  (the depth the march tests) is always this frame's, half resolution, the **nearest** of four texels, read unfiltered
  (`texelFetch`). Every hit or miss is decided anew each frame against a depth grid fixed to the screen, which a turn
  slides the world across; the floor (roughness 0.6) reads a high mip, already blurry, so smoothing the color shows little.
- **The crack, seen:** `run-a` frames 76 to 81 with `r_drawviewmodel 0` show the dark wavy line on the floor below and
  left of the lamp column's base, changing shape from frame to frame, as in the screenshots 3, 5 and 7 (crop:
  `run-a/analysis/crop-b.png`, bottom row). With the view model drawn the axe covers that spot in this framing (the
  script's weapon offset is not the game's). In the default frames a thin arc also crosses the floor right of the blade
  tip, absent with `r_ssr 0` (`crop-a.png`).
- Also seen, not a reflection: in debug 2's worst frame a soft glow around the lamps changes as a lamp nears the
  screen's edge (coronas, `DynamicLights.RenderCoronas`? bloom is off). Not looked into.
- `traceScreenSpaceReflection`'s `facing` term uses the history camera's forward vector, so it changes with a turn by
  construction; by its numbers (full above 0.3) it should matter only for rays steeply away from the view axis. Not
  measured.

**Leading hypothesis (candidate 1, not proven yet):** SSR hit/miss decisions flip at depth silhouettes (the lamp
column's edges) because the march tests an unfiltered, nearest-of-four, half-resolution depth whose grid is fixed to the
screen. A ray grazing the column hits or misses (or the binary refinement lands deeper than `SSR_THICKNESS`) depending
on where the silhouette falls on that grid, which a turn changes every frame; the miss falls back to the probe, darker
there: the crack. The temporal blend cannot help, as it never touches the decision.

**Run B** (the diagnostic build, eye z 46.9, `r_drawviewmodel 0` in every setting, all probes baked, cvars read back):
`default`, `notemporal`, `ssrdebug` (debug 6, temporal on, RGB), `ssrdebug-nt` (debug 6, temporal off, RGB), `nossr`,
`noprobes`. **Steps planned on 2026-12-14 (1 to 3 done 2026-12-15, 4 is the report: see "Analysis" below):**

1. Look at run B's frames: the crack at the corrected eye height (`crop.mjs` on `default` and `nossr` around the lamp
   column's base), and whether the screenshots' framing is reached.
2. `ssrdebug` against `ssrdebug-nt`: expected **identical** (found, confidence and fade do not read the history's color);
   if so, that proves the temporal blend cannot stabilize the decisions.
3. The decision flips: red of `ssrdebug` thresholded, reprojected to the neighboring frames (nearest), the share of
   pixels whose found flips between frames at one world direction, and where (expected: the reflection of the column's
   silhouettes, where the crack is). Then the SSR layer's stabilized heat (`default-minus-nossr`) against that map: the
   flicker should sit on the flips.
4. Report to the developer: the cause with these numbers, what was ruled out (above), and only then a fix proposal
   (see below), with the in-game checks: `r_ssr 0` (the flicker should stop), `r_ssr_temporal 0` (no change expected),
   `r_envprobe_debug 2` (colors must not change while turning), `r_drawviewmodel 0` (the crack below the lamp column
   shows unobstructed).

**Fix directions (2026-12-14; superseded by the "Fix proposal" the developer agreed to, below):** decisions that do not depend on where the screen's
grid falls. R5 (Design F) already plans this frame's full-resolution Hi-Z and a temporal resolve of the **reflection
result**, which would also stabilize hits and misses; a stop-gap before R5 could be a soft hit (confidence fading with
the refined gap and with the depth step at the silhouette instead of a binary hit), or a depth that is not the nearest
of four. Proof for any of them: `lamp-turn` before and after, the stabilized SSR layer, the crack pixels and the flip
share of step 3, plus the developer at the browser.

#### Analysis (2026-12-15)

Run B analysed, four more GPU runs taken (C, D, F, G below; E failed), every cvar read back, all 64 probes baked in
each; nothing in the engine changed. The developer, on seeing the crack: "that crack I haven't even brought up yet, it
is also an issue": the crack is a problem in itself, not only its flicker.

**Material** (all in `/home/cr/.cache/claude-scratch/5164e0f6/`, about 1 GB; delete once the view-vector fix is
committed):

- New scratch scripts in `scripts/`: `flips.mjs` (step 2: two debug settings against each other; one-frame pops of the
  decision at one world direction), `boundary.mjs` (decision changes per pixel of hit/miss boundary, against the fade
  mask as a control; with `--heat`, how much of a stabilized heat map sits on changing pixels), `stabcrop.mjs` (crops
  warped into one reference frame's camera: exact for a turn, so what changes between tiles changed at one world
  direction), `profile.mjs` (a row's values at one world direction across frames), `strip.mjs` (the run of misses with
  a hit on both sides along the reflected column edge: how often open, width, change per frame), `why.mjs` (classifies
  misses by debug 7 and 8), `trace-strip.mts` and `march-replay.mts` (CPU, the world BSP: trace a pixel's mirror ray;
  replay `traceScreenSpaceReflection` against a nearest-of-four half-resolution depth traced with the history's camera;
  `EMULATE_INTERPOLATION=1` interpolates the view vector and normal as the GPU does; `TRACE_STEPS=1` prints every
  step). `stabilized.mjs` now skips the view-model mask when a run has no `noviewmodel`. Usage is in each file's head.
- The diagnostic tree `tree/` (HEAD 32340c6e + diagnostics) builds into `dist-diag/`: `r_envprobe_debug` 6 (red found,
  green final weight, blue `ssrFade`), 7 (red a candidate rejected by thickness, green by the own plane, blue hidden:
  ≥ `SSR_THICKNESS` behind without being a candidate), 8 (red a point outside the picture, green the step of the first
  candidate, blue found), 9 (red where the history's depth is ≥ 16 units nearer than the fragment: a depth writer the
  picture does not show), 16 and 17 (6 and 7 with the face's flat normal). `dist-fix/` is the same tree **plus the
  view-vector fix** (below). Builds: `VITE_GAME_DIR=hellwave VITE_BASE_DIR=librequake npx vite build --mode production`.
- Runs: `run-b` (eye z 46.9, analysed now), `run-c` (debug 6, 7, 8; full turn), `run-d` (debug 6, 7, 16, 17; the short
  path `scripts/lamp-turn-short.json` = `lamp-turn` frames 66 to 90, frame j there is frame 66 + j), `run-f` (debug 9
  with and without entities, debug 16 without entities; short path), `run-g` (`dist-fix`: default, `r_ssr 0`, debug 6,
  debug 16; full turn). Runs B, C and D agree exactly where they overlap (0 of 11.8 M and 16.6 M decisions differ): the
  capture is deterministic.
- **`/tmp` is over its per-user quota** (other projects' sessions hold 12 GB there): a page then never finishes `map`
  (run E failed twice so, at `cls.signon`). Run captures with `TMPDIR=/home/cr/.cache/claude-scratch/5164e0f6/tmp`, where
  Playwright puts the browser profile.

**Step 2, `r_ssr_temporal` cannot help (proven):** debug 6 with temporal on against off: 0.0004% of pixels differ by
more than 2 levels, 487 of 51.0 M considered decisions (0.001%). World-stabilized flicker (`stabilized.mjs`, run B, mean
/ lower half): default 0.971 / 1.124, temporal off 0.972 / 1.126, `r_ssr 0` 0.940 / 1.062, `r_envprobe 0` 0.927 / 1.051;
the SSR layer 0.303 / 0.592 (temporal off 0.304 / 0.594), the probe layer 0.465 / 0.675. The probe layer cannot change
under a pure turn (position, normal and view direction fixed), so its 0.465 is the measure's floor of resampled detail:
the SSR layer's mean is not above it; its excess sits on the decision edges (next).

**Step 3, where the flicker sits:** the decision map (hit or miss) at one world direction, frame against frame:

| Map | changed per frame | on a boundary | changes per boundary pixel |
|---|---:|---:|---:|
| SSR hit/miss (considered pixels) | 1.733% | 7.190% | 0.241 |
| control: the fade mask (weight above the march threshold) | 0.133% | 0.464% | 0.286 |

Per pixel of edge the decision is no less stable than a mask fixed to the world (0.24 against 0.29: what any binary
pattern does on a moving grid); the hit map has 15 times the edge, because the bumped floor scatters the rays across
silhouettes into a pattern a pixel fine. The pixels whose decision changes in ≥ 5% of their frames (5.4% of the picture)
carry 3.4 times the SSR layer's flicker of the others (0.86 against 0.26), 16% of its total. A hit and the probe there
differ by 7 to 15 levels, so every flip shows. (The first version of the step-3 measure required a 3 × 3 agreement in the
neighboring frames and found 0.032% "pops": it threw away exactly the thin streaks, so it is not used.)

**The crack, measured:** at eye height 46.9 the stabilized frames show a line from the lamp's base down to the left. A row
across it (row 450 of frame 78): a run of 4 to 6 px of misses between hits on both sides (the column on the right, the
hall behind it on the left); the probe there is 67 to 73 levels, the hits 82 to 85. Along the edge (rows 420 to 480,
frames 70 to 86): the run is open in 72% of row-frames, 4.0 px wide, changes 0.75 px per frame and opens or closes in
10% of steps. Debug 7: **all** 3092 strip pixel-frames are "thickness + hidden" (a candidate whose refined point lay ≥ 32
units behind the depth read there, then more than 32 behind until the march ended); the hits beside it had no rejection.
With the face's flat normal (debug 16) the strip stays (59%, 4.5 px) but moves half as much (0.37 px, 3.2%); with
entities hidden it stays (62%, 4.5 px): neither the normal map nor the medkits on the rays' path cause it.

**Cause of the crack: the interpolated view vector.** On the CPU every strip ray's true landing point (the underside of
a ceiling at z 72, about 530 units off) is visible from the eye (205 of 205), and the march replayed with the exact view
direction hits there; with debug 9 the history's depth holds nothing the picture does not show. The GPU's ray differs:
`brush-vertex.glsl` writes `vViewVec = normalize(-worldToView)` per vertex and the fragment normalizes the interpolated
vector again. Interpolating unit vectors weighs every vertex alike, whatever its distance; on hw_doom's face 136 (the
floor there, a hexagon (16 −256) (−96 −256) (−96 −240) (−72 −144) (128 −144) (88 −256), z 0) the fragment's view
direction is off by **2.26°**. The reflected ray turns with it, drifts about 10 px to the right on screen while it
climbs, passes behind the column's edge, is rejected there by the thickness test and stays "hidden". Replayed with the
interpolated vector, the march agrees with the GPU on **29 of 29** pixels of row 460 (with the exact vector 21 of 29:
there only one pixel at the column's real edge misses). `entity-vertex.glsl` and `turbulent.vert` do the same (models:
small triangles, small error; liquids: large faces). It bends every reflection and specular term on a large face, the
probe's parallax lookup included, not only SSR; it does not flicker by itself (fixed for a fixed eye), it puts the crack
where it is.

**The fix, measured** (`dist-fix`: `vViewVec = -worldToView` / `uViewOrigin - worldPos`, unnormalized, in the three
vertex stages; every reader normalizes already; exact, since the vector is linear in the position; glslang compiles and
links every program). Run G against B, C and D:

| | before | with the fix |
|---|---|---|
| strip, flat normal (open / width / change per frame / toggles) | 59% / 4.5 px / 0.37 / 3.2% | 23% / 2.7 px / 0.22 / 10.5% |
| strip, bumped (what the player sees) | 72% / 4.0 px / 0.75 / 9.9% | 63% / 3.7 px / 0.81 / 15.8% |
| SSR layer, stabilized (mean / lower half) | 0.303 / 0.592 | 0.303 / 0.592 |
| hit/miss changed per frame / on a boundary | 1.73% / 7.19% | 1.95% / 7.74% |

In the stabilized crops the diagonal crack is gone: the edge between the two reflections runs straight down under the
column's edge, where a mirror puts a vertical edge. A thin vertical line stays there in some frames: rays that graze the
silhouette within the half-resolution nearest-of-four band, and on the bumped floor rays the normal map turns behind the
column; it still flips with the grid. So the fix corrects the crack's place and most of its width; **it does not reduce
the flicker** (the numbers do not move).

**Leading hypothesis, revised:** confirmed in part. The flicker while turning is SSR's per-pixel binary decision at
silhouettes, changing with where the screen's grid falls, never averaged (temporal blends only the picture the march
reads). But the silhouette band of the nearest-of-four depth is one pixel; the crack's width came from the view-vector
bug, and the pattern's density from the bumped normals.

**Fix proposal (agreed by the developer 2026-12-15, all three as proposed; see Decisions):**

1. **The view-vector fix now**, on `reflections` as its own commit before R4 (it changes pixels on every large face, and
   R4 must prove that it changes none): the three vertex stages, a shader test that no vertex stage normalizes
   `vViewVec` (a vertex normalize is exactly the regression), `docs/shader-chunks.md` if it describes the varying, and
   a GPU run of `lamp-turn` (the numbers above) plus frozen views before and after.
2. **The flicker: R5 as designed**, no stop-gap: this frame's full-resolution Hi-Z (no nearest-of-four band), rays from
   the GGX lobe and a temporal resolve of the **result** (decisions averaged over frames instead of flipping), a soft
   composite. R5's acceptance adds `lamp-turn`: the stabilized SSR layer (0.303 / 0.592 now), `boundary.mjs`'s changes
   per frame (1.95%) and the strip along the column (63% open). A soft hit before R5 would fade hits but misses would
   still pop, and R5 replaces the march anyway.
3. **In-game checks for the developer:** `r_ssr 0` (flicker and crack gone, the probe alone), `r_ssr_temporal 0` (no
   change), `r_envprobe_debug 2` (colors still while turning).

**Also found:**

- `ssr-walk` looks from knee height: its z 24.9 is the player's origin from the same kind of printout (the eye is 22
  higher). Confirmed by the developer (2026-12-15): R4 moves its eye to z 46.9 and takes a new baseline.
- The soft glow around the lamps (a gradient over the wall, also over debug output) is drawn after the picture: debug 9
  shows no depth there. Not looked into further.
- `RenderCoronas` (`gl_flashblend 1` only, default 0) turns blending on but leaves depth writes on, so a corona's whole
  fan would write depth; and its program writes one output while two draw buffers are bound. Not the cause here.
- From the earlier half of the investigation: items on the floor bind leaf 0 (no probes), still to report separately.

### What shipped: the view-vector fix (2026-12-15)

Out of the turn-flicker investigation (cause and measurements in its "Analysis (2026-12-15)"), agreed by the developer
as its own commit before R4.

- **Shipped, committed on `reflections`** (its own commit, before R4): `shaders/include/brush-vertex.glsl` writes
  `vViewVec = -worldToView` (the comment says why), `shaders/include/entity-vertex.glsl` and `shaders/turbulent.vert`
  write `vViewVec = uViewOrigin - worldPos`; all three normalized it before. The vector is linear in the position, so
  it interpolates exactly; every reader normalizes already (`brush-shading.glsl` twice, `entity-lighting.glsl`,
  `turbulent.frag`). No other vertex stage hands the fragment a view vector. The commit is to hold these three, the
  test, `scripts/renderer-capture/paths/lamp-turn.json` (the turn path of the investigation) and this plan.
- **Tests:** `test/renderer/shader-library.test.ts`, "no vertex stage normalizes the view vector it hands to the
  fragment": expands every program and fails on a `normalize(` in an assignment to `vViewVec` (against HEAD's shaders
  it fails and lists alias, brush, brush-refract, mesh and the rest). The file's glslang test compiles and links every
  program. Last runs: `npm test` 3734 pass, 0 fail; `npm run typecheck` 0 errors; ESLint clean on the test file.
- **Docs:** none. No doc names the varying (`docs/shader-chunks.md` and `docs/reflections.md` checked).
- **Verification so far:** run G (the diagnostic tree plus the fix) is measured in the Analysis: the diagonal crack
  is gone, the flicker numbers do not move. Builds for the rest, in `/home/cr/.cache/claude-scratch/5164e0f6/`:
  `dist-after` (a production build of this working tree, no diagnostics) and `dist-before` (the same with the three
  shaders taken from HEAD, built from `before-tree/`). **Run H** (`dist-after`, `lamp-turn`, `default` and `nossr`,
  161 frames each, every cvar read back, every probe baked): taken in `run-h/`, **not analysed**.
- **Verification, finished (2026-12-15):**
  1. **Run H analysed** (`stabilized.mjs run-h default nossr default-minus-nossr`): `default` 0.973 mean / 1.126 lower
     half (worst frame 137), `nossr` 0.941 / 1.064, the SSR layer (`default-minus-nossr`) 0.304 / 0.594; run B (no
     fix) 0.971 / 1.124, 0.940 / 1.062, 0.303 / 0.592, run G 0.303 / 0.592. The flicker does not move, as expected.
     Stabilized crops of the lamp column's base (`stabcrop.mjs`, reference frame 78, rect 320,410,140,80, 3×, frames 70
     to 86, rows `default` and `nossr`): run B shows the diagonal dark crack from the base down to the left, run H only
     a faint vertical edge straight under the column; the `nossr` rows are the same in both.
  2. **Frozen views, before and after** (`capture.mjs` on `dist-before` and `dist-after`, `hw_doom-reflections.json`
     with `CAPTURE_DEBUG=1`, every cvar read back, the new `CAPTURE_GPU=1` on the Radeon 890M, two captures per build,
     `compare.mjs`): only the ten mirror debug views (`r_envprobe_debug 1`) differ beyond the noise, all on large
     reflecting faces (blocks up to 177.6 against a noise of 0.6 on `flat5-grazing`, where the floor's mirror lost a
     colored patch that was the bent view vector); every plain view and the nine fixed views stay within the noise,
     and the `r_speeds` lines are identical. One software-GL capture per build (`before-a`, `after-a`) agrees by eye.
     Folders and `compare-before-after.txt` in `/home/cr/.cache/claude-scratch/5164e0f6/frozen/`.
  3. **The developer's smoke test** at the lamp column (2026-12-15): "no longer weird zigzag borders, but still
     flickering", as the analysis expected: the crack was the view vector, the flicker is R5's.
  4. Committed with the developer's go (2026-12-15: "once confirmed to be working, do not wait for my approval"):
     the three stages, the test, `paths/lamp-turn.json` and this plan; not `plans/plan-file-sync.md`, never
     `source/game/hellwave`. The scratch directory is kept until R5 is measured (its `scripts/` are R5's acceptance:
     `stabilized.mjs`, `boundary.mjs`, `strip.mjs`, `turn-capture.mjs`).

### What actually shipped in Phase R4 (2026-12-15)

Design E as revised with the developer's answers (the color keeps the reflection, four draw buffers in the opaque pass
only, `surface` multisampled and averaged), then made cheaper after the first measurement (see Deviations 5 and the
Cost). No pixel changes, by construction and by measurement.

- **Shipped, committed on `reflections`** (the developer's standing go of 2026-12-15):
  - **`RenderTarget`** (`renderer/frame/RenderTarget.ts`): a color descriptor can be `optional` (they come last). An
    optional attachment has no storage and is not attached until `attachOptional(true)`, which allocates it at the
    target's size and sample count (`attachOptional(false)` frees it again); `optionalAttached` says which.
    `drawToOptional(enabled)` picks the draw buffers of the bound target (all, or the required ones only);
    `reattach()` puts the attachments back after a resolve that attached single textures one at a time. `resize` and
    `isAttached` skip what is absent; `free` resets the state.
  - **`PostProcess`**: `scene` and `scene-msaa` get two optional attachments, `reflection` (`rgba8`, linear) and
    `surface` (`rgba8`, nearest); renderbuffers in `scene-msaa`. `requestSurfaceOutputs(required)` (called by
    `R.PreRenderScene` with `ReflectionHistory.wanted()`: `r_ssr`, `r_envprobe` and HDR probes) attaches or frees them
    at the next `resize`/`begin`; `beginSurfaceOutputs()`/`endSurfaceOutputs()` bracket the sky and the opaque pass.
    Nothing clears them: `begin()` clears color and emissive only.
    `resolveMSAA()` blit-resolves four attachments when they are there (`_resolveMSAAColorAttachment` gained the
    attachment count: it empties every draw-buffer slot but the one it blits), then `reattach()`. Getters
    `reflectionTexture`, `surfaceTexture` (null while off).
  - **`R.ts`**: `RenderWorld` is split into `RenderOpaque` (world, brush entities, opaque models) and `RenderBlended`
    (the rest), so `RenderScene` is: `beginSurfaceOutputs`, the sky, the view model, `RenderOpaque`,
    `endSurfaceOutputs`, `RenderBlended`, the blended view model.
  - **Shaders**: `include/surface-encoding.glsl` (new: `encodeSurfaceNormal`/`decodeSurfaceNormal`, world-space full
    octahedral, signed around 128/255; the decode is R5's) and `include/reflection-outputs.glsl` (new: the outputs at
    locations 2 and 3 and `writeReflectionOutputs(reflection, weight, normal, roughness, fog)`).
    `shadeBrushSurface` (`brush-shading.glsl`) and `computeEntityLighting` (`entity-lighting.glsl`) hand out the
    reflection they added and its weight (zero in the debug views); `brush.frag`, `alias.frag`, `mesh.frag`,
    `player.frag`, `skeletal.frag` write the outputs, `sky.frag` writes a weight of 0 (the sky box draws with `mesh`),
    `brush-refract.frag` (blended) passes dummies and declares none.
  - **Capture harness** (`scripts/renderer-capture/`): `createConsole` returns `enter`, `readCvar`, `setCvar`,
    `applySetting`; `enter` looks for the command's echo only among the lines printed since it typed (an older echo of
    the same line passed before), and every setting of `capture.mjs`, `motion.mjs` and `gpu-bench.mjs` is read back and
    fails on a mismatch. `capture.mjs` gained `CAPTURE_GPU=1` (ANGLE Vulkan, as `MOTION_GPU`), records the renderer in
    `views.json` and warns when it asked for the GPU and got software GL. `compare.mjs` opens a page per view (one
    page for 30 views of four captures ran out of memory and crashed). `paths/ssr-walk.json`: the eye at z 46.9 (it
    was the player's origin), as decided.
- **Deviations:**
  1. The normal is **world space, full octahedral** instead of view space, hemisphere-octahedral (why: Decisions, R4's
     forks, 3).
  2. `surface.a` holds the **fog factor** (R5's composite undoes fog with it) instead of free; Design E and F say so.
  3. The encoding is a chunk of its own (`surface-encoding.glsl`) so R5's passes can decode without the outputs.
  4. Not in the plan: the `RenderWorld` split (the draw-buffer switch needs the opaque pass to end before the blended
     one starts), the harness read-back (found while measuring: a mangled setting could pass unnoticed), `CAPTURE_GPU`.
  5. **Cost, decided without the developer** (the first measurement: +10.5 ms a frame at MSAA 4, 1080p): `reflection`
     is **`rgba8`** instead of `rgba16f` (the color it is taken out of is `rgba8` and clamps at 1 as well, so the half
     floats kept nothing the swap could use), and the two outputs are **not cleared**: the sky moved into the bracket
     and writes a weight of 0, so every pixel but the void outside the map is written each frame; R5's passes skip
     pixels at the far plane. The draw-buffer switches were measured and cost nothing (below).
  6. R5's shaders (`ssr-*.frag`/`.vert`, `include/display-color.glsl`) were written next to R4 and stay **out of R4's
     commit**; R5 commits them.
- **Tests:** `render-target.test.ts`, "optional attachments" (7: not attached, drawn into or given storage until
  asked for; attached at the target's size with the binding kept; follow a resize; taken off, storage released and no
  longer drawn into; multisampled renderbuffers at the target's sample count; drawn into only while asked for; put back
  after a pass attached other images, only while attached). `post-process-surface-outputs.test.ts` (new, 7: storage
  while a frame asks (`rgba8` multisampled), none multisampled without MSAA, released when no longer asked; `begin`
  clears color and emissive only and draws into two; the opaque pass draws into four, the rest into two, nothing
  changes without them; `resolveMSAA` resolves four into their own textures and attaches them again, two without
  them). `shader-programs.test.ts`: the programs of the sky and the opaque pass, and no other, write the outputs. `renderer-init.test.ts` and
  `post-process.test.ts` adjusted. Last runs: `npm test` 3750 pass, 0 fail; `npm run typecheck` 0 errors; ESLint clean
  on every changed file.
- **Verification** (all on the GPU: AMD Radeon 890M, RADV, ANGLE Vulkan, headless Chromium; production builds in
  `/home/cr/.cache/claude-scratch/5164e0f6/`, `dist-after` = the committed view-vector fix, `dist-r4` = the first
  version, `dist-r4b` = this tree):
  1. **Frozen views, first version** (`capture.mjs`, `hw_doom-reflections.json`, `CAPTURE_DEBUG=1`, `CAPTURE_GPU=1`, two captures per
     build, `compare.mjs`): every view within the noise of its own pair but `07-water-above` (pixels 328 865 against
     251 362, blocks 12.9 against 3.3), animated slime whose blocks noise on `dist-after`'s own pair was 13.4; R4 does
     not touch the liquid path. `r_speeds` identical, no console message but the known 404s.
     `frozen/compare-after-r4.txt`. **This tree** (`g-r4b-1`/`-2` against `g-after-1`/`-2`): every view
     within the noise, `07-water-above` too this time; `r_speeds` identical. `frozen/compare-after-r4b.txt`.
  2. **Targets read back, first version** (`scripts/readback-targets.mjs`, the 10 views, 960×720, MSAA 4, gamma 0.8, `r_ssr 1`):
     `glError` 0, attachments attached; rgb 0 wherever the weight is 0; `r_envprobe_strength 0` gives weight 0
     everywhere; normals as expected (`startan3-wall` mean 0, 0.971, 0); roughness codes match the materials; fog 255
     (hw_doom has none). The color minus the same view at `r_envprobe_strength 0`, in linear light, against the stored
     reflection: mean error 0.002 to 0.004 on metal and glass (8-bit rounding of the color); 0.009 to 0.012 on `flat5`,
     0.024 on `startan3`, whose materials carry `environmentLight`, which the strength scales too and which is not part
     of the reflection. `readback-r4/` (report.json, a `-targets.png` per view). **This tree** (`rgba8`, not
     cleared, `readback-r4b/`): the same, every pixel of weight 0 has rgb 0 with no clear, the mean error up by at
     most 0.0006 (8-bit rounding of the reflection: metal-a 0.0018 → 0.0021, startan3 0.0242 → 0.0238).
  3. **Cost** (`gpu-bench.mjs`, 1920×1080, `bench-r4.json`: five views, scene GPU ms, two rounds; `ssr on` runs the old
     march as well, `ssr off` has no outputs):

     | View | `dist-after` on / off | first version on / off | this tree on / off |
     |---|---|---|---|
     | flat5-floor | 8.91 / 8.59 | 19.24 / 8.69 | 13.85 / 8.63 |
     | flat5-grazing | 8.93 / 8.69 | 19.08 / 8.59 | 13.63 / 8.55 |
     | metal-a | 10.36 / 9.52 | 21.34 / 9.43 | 15.59 / 9.51 |
     | startan3-wall | 8.57 / 8.50 | 18.77 / 8.53 | 13.41 / 8.55 |
     | support3 | 10.46 / 10.14 | 21.37 / 10.17 | 15.95 / 10.07 |

     (MSAA 4, middle of each range.) Where the first version's 10.5 ms went (`r4-cost.mjs`, the page patched, MSAA 4,
     flat5-floor / metal-a, means of four and two samples): without the opaque pass drawing into them −3.5 / −4.5
     ms, without the clear −2.9 / −2.9, without their resolve −3.2 / −3.0; four draw buffers all frame, or the clear left in the render pass, within the
     noise (`r4-clear.mjs`). So every full pass over a multisampled 1080p target is milliseconds on this GPU, by bytes,
     not by ANGLE's render-pass breaks. This tree: **+4.9 to 6.1 ms** at MSAA 4 (the opaque writes and the resolve;
     less the old march's own cost, `dist-after`'s on − off, +4.8 to 5.6). Without MSAA (same bench, `BENCH_MSAA=0`), this tree's `ssr on`
     against `dist-after`'s: flat5-floor 3.13 / 2.82, flat5-grazing 3.11 / 2.86, metal-a 4.02 / 3.75, startan3-wall
     3.12 / 2.85, support3 3.53 / 3.09: **+0.25 to 0.44 ms**.
  4. **`ssr-walk` baseline** with the corrected eye (`dist-r4b`, z 46.9; R0 to R3 looked from z 24.9, so their numbers
     do not compare). Mean / lower half / probe mask / ssr mask (the masks cover 55.5% and 17.2% of the frame):

     | Run | Setting | R4 |
     |---|---|---|
     | full, 0.25 unit, paused | ssr on, probes on | 0.853 / 0.965 / 1.041 / 1.122 |
     | | ssr off, probes on | 0.819 / 0.897 / 0.979 / 0.959 |
     | | ssr on, probes off | 0.822 / 0.908 / 0.982 / 0.976 |
     | | ssr off, probes off | 0.822 / 0.909 / 0.983 / 0.976 |
     | quarter, 1 unit, paused | ssr on, probes on | 2.769 / 3.417 / 3.387 / 3.710 |
     | | ssr off, probes on | 2.763 / 3.403 / 3.375 / 3.676 |
     | quarter, 1 unit, running | ssr on, probes on | 2.781 / 3.431 / 3.403 / 3.741 |
     | | ssr off, probes on | 2.770 / 3.415 / 3.389 / 3.695 |

     SSR's share under its mask at 0.25 units: **+0.163** (at the old eye R3 had +0.121): R5's target on this path.
     Folders `walk-r4b-full/`, `walk-r4b-quarter/`.
- **Docs:** `docs/reflections.md` ("What the opaque pass writes for a screen pass", with the cost),
  `docs/shader-chunks.md` (the two new chunks, `sky` among the writers; who includes `octahedral.glsl`), `docs/browser-verification.md` (console read-back, `CAPTURE_GPU`).
  `docs/frame-profiling.md` unchanged: R4 adds no `r_speeds` section.
- **Left open:**
  1. **The cost under MSAA, for the developer:** about 5 ms a frame at MSAA 4, 1080p, on the Radeon 890M, for writing
     and resolving two more multisampled targets. What is left to cut, each a decision: fewer bytes (one `rgba8`
     target: recompute the fog factor from depth, pack roughness and the weight), SSR only without MSAA or at MSAA 2,
     or accept it as the price of `gl_msaa 4` with SSR. R5 resolves them once mid-frame instead of at the end (no
     more cost). Memory while on: 8.3 MB a target single sampled at 1080p, four times that multisampled, about 83 MB
     together.
  2. Open question 6 (R2's debug views) and 8 (the probes' sky) untouched.

### What actually shipped in Phase R5 (2026-12-15)

Design F as built (its "As built in R5" list), decided without the developer (away; the standing go of 2026-12-15 to
continue and commit what is confirmed to work). Opaque surfaces reflect this frame's screen; liquids and glass keep
the old march until R6. The turn flicker's large jumps are gone (measured below); the pass costs 1.6 to 3.4 ms at
1080p on the Radeon 890M, plus a resolve of 2.5 to 4.1 ms at MSAA 4, for the developer to weigh (Left open 1).

- **Shipped, committed on `reflections`:**
  - **`ScreenSpaceReflections`** (`renderer/postprocess/ScreenSpaceReflections.ts`, new): `Run()` (from
    `R.RenderScene` after `PostProcess.endSurfaceOutputs()`, under the `r_speeds` section `screen-space reflections`)
    flushes the stream, resolves a multisampled scene (`PostProcess.resolveSurfaceOutputs()`) and draws five
    full-screen passes, each a section of its own: `depth pyramid` (`ssr-hiz`, R32F with every level, the view model
    as far; a level drawn while `TEXTURE_BASE_LEVEL`/`MAX_LEVEL` show the one below), `march` (`ssr-march`, half
    resolution, two `rgba16f` targets: light × confidence and confidence, the ray), `temporal` (`ssr-resolve`, two
    `rgba16f` targets that take turns, history weight 0.95), `composite` (`ssr-composite`, an `rgba8` target of its
    own) and `write-back` (`ssr-writeback`, into the first draw buffer of the target the frame draws into, rgb only,
    where the composite changed a pixel). `invalidate()` (from `R.NewMap` and `R.ClearAll`), `Forget()`
    (`gl.shutdown`), `Shutdown()`, `applicable`.
  - **`PostProcess`**: `resolveSurfaceOutputs()` resolves color, emissive, the two outputs and depth mid-frame and
    binds the multisampled target again; `resolveMSAA()` then resolves the two outputs only if that did not happen
    (`#surfaceOutputsResolved`, reset in `begin()`); both through `#resolveInto(pass, attachments)`.
    **`RenderTarget.drawIntoFirst(count)`**: draw into the first `count` attachments of the bound target.
  - **Shaders**: `ssr-{hiz,march,resolve,composite,writeback}.{vert,frag}` and `include/display-color.glsl` (new:
    `displayToLit`/`litToDisplay`, gamma and fog taken out and put back). `entity-lighting.glsl` no longer marches
    (the four model programs lose their history uniforms and unit 17); `shadeBrushSurface` takes `marchHistory`
    (`brush.frag` false, `brush-refract.frag` true until R6); `SSR_MIN_WEIGHT_ENTITY` gone from `ssr.glsl`.
  - **Cvars**: `r_ssr_debug` (cheat; 1 confidence, 2 the screen's reflection alone, 3 the hit points);
    `r_ssr` and `r_ssr_temporal` descriptions say what they now cover.
  - **`gpu-bench.mjs`** counts the screen-space reflection passes per frame (`Frame.beginPass('ssr-march')`, the `s`
    in its table) and warns only when a view has neither a color copy nor that pass (R5's opaque surfaces copy
    nothing, so every SSR view warned).
- **Deviations:**
  1. **No spatial filter** (Design F: "then a small spatial filter weighted by roughness"). Built as a variant
     (`ssr-resolve` reads `tSurface`; this frame's result becomes the plain mean of its 3 × 3 neighbors on the same
     surface, depth within 5%, blended in from roughness 0.15 to 0.4; every hellwave material is 0.33 to 0.67) and
     measured worse on every path: the turn's SSR layer 0.295 / 0.582 against 0.272 / 0.539, the still view 0.349
     against 0.317, its jumps of 4 or more in the turn twice as frequent. Why it is worse was not found; the variant
     is in the scratch directory (`scripts/variant-spatial-ssr-resolve.frag`).
  2. **History weight 0.95** instead of 0.9 (Design F), from measurement: with the camera still, 0.9 left 13.8% of
     pixel-frames changing by a level (1.9% without SSR), 0.95 8.8%; no clip at all changed little (13.4%), so the one
     ray a frame was the noise, not the clip. No smear seen at the turn's speed.
  3. The pyramid holds window depth, the composite goes into a texture of its own and is written back, the view model
     keeps its probe, translucent models lose the march (Design F, as built 1, 4, 5).
  4. **The resolve under MSAA:** R4 expected R5's mid-frame resolve to cost nothing more. It does: the passes read
     color, emissive and depth as well, which the end of the frame resolves again (the blended passes draw into the
     multisampled target after the pass). Measured as the `resolve` section, 2.5 to 4.1 ms at MSAA 4.
  5. Not in the plan: the `r_speeds` sections of the pass, `gpu-bench`'s count.
- **Tests:** `screen-space-reflections.test.ts` (new, 7: nothing drawn and the last result forgotten without the
  outputs; every pyramid level drawn from the one below, never sampling the level it draws into; march and temporal
  at half the scene size rounded up, composite at full size; the history weight 0 in the first frame, 0.95 in the
  next, 0 after a resize; reprojection with the previous frame's camera; the write-back into the target the frame
  draws into, keeping emissive and alpha, and drawing goes on there; a multisampled scene resolved before it is read).
  `post-process-surface-outputs.test.ts`: `resolveSurfaceOutputs` (3: four attachments and depth resolved, the
  multisampled target bound again; the end of the frame resolves two after it, four in the next frame; nothing
  without MSAA). `shader-programs.test.ts`: the programs that march the last frame (and declare its history) are
  `brush`, `brush-refract`, `turbulent`, each listing it on unit 17. `renderer-init.test.ts` (cvar order),
  `test/support/recordingContext.ts` (three constants). Last runs: `npm test` 3760 pass, 0 fail; `npm run typecheck`
  0 errors; ESLint clean on every changed file; glslang compiles and links every program.
- **Verification** (all on the GPU: Radeon 890M, RADV, ANGLE Vulkan, headless Chromium, one run at a time, every
  browser checked gone; builds in `/home/cr/.cache/claude-scratch/5164e0f6/`: `dist-r5` this pass at weight 0.9,
  `dist-r5p` with the sections, `dist-r5s` the spatial variant, `dist-v1` without the clip, `dist-v3` the shipped
  code, `dist-dbg` a scratch debug 4 that writes the old decision encoding):
  1. **Smoke** (`r5-smoke.mjs`, 4 views × `r_ssr` 0/1 and `r_ssr_debug` 1 to 3, MSAA 4, game running): `glError` 0, no
     console message but ANGLE's performance notes and the known 404s.
  2. **Frozen views** (`g-r5-1`/`-2` against `g-r4b-1`/`-2`, `frozen/compare-r4b-r5.txt`): `r_speeds` identical. Beyond
     the noise where opaque surfaces reflect (chase, bloom, the glass, metal, starg3, startan3, ceiling views) and in
     the sky view; inspected: the `r_speeds` overlay (its new section line) and softer reflections on floors and walls
     where the screen replaces the probe, nothing else. The fog, water, spawn, flat5-floor and support3 views within
     the noise.
  3. **The lamp turn** (`turn-capture.mjs`, `lamp-turn`, settings `default`/`nossr`; `stabilized.mjs`, which now also
     counts the second differences of 4, 8 and 16 levels or more, what can be seen; one level of chatter gives at most 2):

     | | run H (old march) | R5 at 0.9 | spatial variant | **R5 at 0.95 (shipped)** |
     |---|---|---|---|---|
     | `default` mean / lower half | 0.973 / 1.126 | 1.066 / 1.312 | 1.089 / 1.356 | **1.004 / 1.188** |
     | SSR layer mean / lower half | 0.304 / 0.594 | 0.272 / 0.539 | 0.295 / 0.582 | **0.165 / 0.328** |
     | SSR layer ≥ 4 / ≥ 8 / ≥ 16 | 0.289 / 0.037 / 0.0034% | 0.346 / 0.018 / 0.0005% | 0.695 / 0.088 / 0.0057% | **0.042 / 0.002 / 0.0001%** |

     (`nossr` 0.941 / 1.064 in every run.) The old march's decisions in the old encoding against R5's confidence
     (≥ 0.5 counted as a hit; `boundary.mjs`, `strip.mjs` as in run G): hit/miss changed per frame 1.95% → 1.17%, on a
     boundary 7.74% → 2.75%; the strip along the column open in 62.5% → 40.2% of row-frames, but its width changes
     more (0.81 → 1.52 px per frame): a threshold on an averaged value flips with small changes. A montage of frames 70
     to 86 shows the difference those counts miss: the old march's hit/miss noise under the column, R5's confidence a
     smooth gradient that stays put (`run-dbg`).
  4. **Still camera** (`lamp-still.json`, the turn's middle view, 0.1° over 100 frames; `still-hist.mjs`): `default`
     0.317 at 0.9, 0.302 without the clip, 0.198 at 0.95, 0.349 with the spatial filter (`nossr` 0.057).
  5. **`ssr-walk`, full, 0.25 unit, paused**, SSR minus no SSR with probes on (mean / lower half / probe mask; the SSR
     mask is made per build and covers 11 to 16% instead of R4's 17.2%, so it does not compare): R4 0.034 / 0.068 /
     0.061, R5 at 0.9 0.092 / 0.180 / 0.166, spatial 0.099 / 0.192 / 0.178, **at 0.95 0.046 / 0.089 / 0.083**: the one
     level of chatter the mean counts. With probes off SSR adds nothing (0.000 to 0.002). Quarter walk at 0.9: paused
     0.012 (R4 0.007); its running runs are not usable: a burst of particles comes at a different time in each (frames
     19 to 42, in the SSR-off run too).
  6. **Cost** (`gpu-bench.mjs`, `bench-r4.json`, 1920 × 1080, scene GPU ms, `ssr on` / `ssr off`, against R4's `ssr on`):

     | View | MSAA 4: R5 | R4 | MSAA 0: R5 | R4 |
     |---|---|---|---|---|
     | flat5-floor | 21.10–21.16 / 8.76–8.85 | 13.72–13.97 | 7.09–7.17 / 2.44–2.60 | 3.08–3.17 |
     | flat5-grazing | 21.26–21.38 / 8.62–8.79 | 13.58–13.67 | 7.36–7.61 / 2.44–2.45 | 3.07–3.15 |
     | metal-a | 20.85–20.95 / 9.60–9.61 | 15.56–15.62 | 6.19–6.29 / 3.12–3.26 | 4.00–4.04 |
     | startan3-wall | 19.89–20.23 / 8.53–8.57 | 13.38–13.44 | 6.50–6.57 / 2.78–2.79 | 3.10–3.13 |
     | support3 | 21.31–21.37 / 10.21–10.24 | 15.87–16.02 | 5.76–5.90 / 2.81–2.86 | 3.49–3.57 |

     R5 over R4: **+5.3 to 7.7 ms at MSAA 4, +2.2 to 4.3 ms at MSAA 0** (weight 0.95 costs the same: metal-a 20.93).
     Where it goes (`r5-sections.mjs`, `r_speeds 2`, flat5-floor / metal-a / support3, GPU ms, two rounds): at MSAA 4
     `resolve` 3.50 / 4.14 / 2.48, `depth pyramid` 0.65 / 0.74 / 0.47, `march` 1.13 / 0.78 / 0.38, `temporal` 0.32 /
     0.30 / 0.20, `composite` 0.60 / 0.50 / 0.30, `write-back` 0.71 / 0.41 / 0.26, and the opaque pass's outputs (R4's
     cost: `world` 5.79 / 8.39 / 3.65 against 1.96 / 3.34 / 2.05 without); at MSAA 0 the five draws 3.34 / 2.70 /
     1.80, the march up to 1.51. `reflection history` (the old march's copy for liquids and glass) still 0.2 to 0.5.
- **Docs:** `docs/reflections.md` (the SSR section split into "The screen pass (opaque surfaces)", with its cost and
  `r_speeds` sections, and "The march of the last frame (liquids and glass)"; the cvar table: `r_ssr`,
  `r_ssr_temporal`, `r_ssr_debug`), `docs/shader-chunks.md` (the `ssr-*` includers, `display-color.glsl`,
  `shadeBrushSurface`'s `marchHistory`, and rows for `specular`, `glints`, `shadow-topdown` and `cube-face`, which had
  none), `docs/browser-verification.md` (the bench's count). `docs/frame-profiling.md` has no list of sections, so
  the new ones are in `reflections.md`; `docs/console.md` has nothing to add (`r_ssr_debug` follows `r_envprobe_debug`).
- **Left open:**
  1. **The cost, for the developer:** SSR on costs 20 to 21 ms of scene GPU time at MSAA 4 (8.5 to 10.2 off) and 5.8
     to 7.6 at MSAA 0 (2.4 to 3.3 off) at 1080p on the Radeon 890M. What could go, each a decision for R7 or the
     developer: compose straight into the multisampled target (no composite texture and write-back there, about
     0.5 ms); the pyramid from half resolution (the march is at half resolution; part of 0.5 to 0.7 ms); no second
     depth resolve at the end when nothing blended writes depth; **the blended passes into the resolved scene while SSR
     is on** (no second resolve at all, 2.5 to 4 ms, but blended edges lose MSAA: the developer's fork); R4's fewer
     bytes for the outputs.
  2. **A shimmer of one level** stays on rough floors (still view: 8.8% of pixel-frames change by one level, 1.9%
     without SSR; the jumps that can be seen are below R4's). If the developer sees it: a clip box from a filtered
     neighborhood, blue noise instead of interleaved gradient noise, or more than one ray where the lobe is wide (open
     question 4). Why the spatial filter made it worse is not understood.
  3. **The developer's look** at the lamp column while turning (the measures say the large jumps are gone), and at
     reflections of things that move: weight 0.95 lags more where the clip does not catch it; no path has a moving object.
  4. `ReflectionHistory` still copies the frame every frame while SSR is on, liquid or glass in view or not (0.2 to
     0.5 ms): R6 removes it.
  5. Translucent models reflect the probe only (the blended pass drew them with the march before).
  6. Open questions 6 (R2's debug views) and 8 (the probes' sky) untouched.
  7. The scratch directory keeps the builds and runs above until the developer has seen this; its `scripts/`
     (`turn-capture.mjs`, `stabilized.mjs`, `boundary.mjs`, `strip.mjs`, `still-hist.mjs`, `r5-sections.mjs`,
     `lamp-still.json`, the settings files, the spatial variant's shader) are copied to
     `/home/cr/.cache/quakeshack-reflections-scripts/` for R6 and R7.

### What actually shipped in Phase R6 (2026-12-15)

Design G: liquids and glass march this frame instead of the last one, and the last frame's history is gone.
**Verified on the GPU** (with the developer's go, "ok, you have my go with GPU", after the session's permission
classifier had refused the first run) and **committed on `reflections`** under the standing go. The GPU turned up a bug
older than R6 (brush entities took the probes of the map's origin, deviation 6) and two costs (the march of glass seen
head-on, deviation 7; the picture made for things that do not march, deviation 8), all fixed in the phase. What stays
is the picture's own cost, about 2 ms at 1080p without MSAA on the Radeon 890M: Left open 1, for tuning (R9).

- **Shipped (uncommitted):**
  - **`include/ssr-trace.glsl`** (new): the screen-space ray of both marches, moved out of `ssr-march.frag`: it owns
    `tHiZ`, `uHiZLevels`, `uViewOrigin`, `uViewAngles` and the limits (`SSR_MAX_ITERATIONS` 64, `SSR_MAX_LEVEL` 7,
    `SSR_MAX_DISTANCE` 2048, `SSR_THICKNESS` 32, `SSR_EDGE_FADE` 0.1, `SSR_PLANE_TEXELS` 2); `viewToScreen`,
    `screenRay(origin, direction, size, start, delta)` (the ray clipped to the screen, the near and far planes and its
    length; it was inline in `ssr-march`), `traceDepthPyramid` (verbatim), `screenRayFacing(direction)` (the facing
    term: 0 for a ray whose dot product with the view's forward axis is 0 or less, 1 from 0.3 on) and
    `screenHitConfidence(hitUV, hitDistance, direction, gap)` (edge × ending × facing × solid; `ssr-march` multiplies
    its fog term on top). `ssr-march.frag` includes it; its output is unchanged.
  - **`include/ssr.glsl`** (rewritten): the forward march. `tScreenReflection`, `uScreenReflectionMaxLod`, `uSSR`;
    `ssrWeightFade(weight, threshold)` (no roughness: the cap is gone), `ssrPixelSpread`,
    `traceScreenSpaceReflection` (the pyramid trace, then the level of the picture from the cone, a picture texel being
    two pixels; `rgb / a`, confidence × `a`) and the entry point `marchScreenReflection(origin, direction, roughness,
    planeNormal, weight)`, which takes the derivatives before it branches and does not trace a ray toward the eye
    (deviation 7).
  - **`ssr-source.{vert,frag}`** (new, the `r_speeds` section `reflected picture` under `transparent`): the picture
    the forward march reads. Half resolution, RGBA16F, mipmapped after the draw; per 2 × 2 the composite over the
    resolved color (`mix(color, composite, composite.a)`), gamma and fog taken out, the glow added at
    `r_envprobe_emissive`, Karis-weighted; in alpha the trust (drawn: not the view model, not the far plane; fog
    smoothstep from `DISPLAY_COLOR_MIN_FOG` to twice it), the color premultiplied by it.
  - **`ScreenSpaceReflections`**: `wanted()` (from `ReflectionHistory`: `r_ssr`, `r_envprobe`, a float context);
    `PrepareForwardMarch()` (makes the picture once a frame, only after `Run()` ran this frame; keeps the bound target,
    viewport, depth test and culling as it found them; the draw is `#makePicture()`); `bindForwardMarch(program)`
    (`uSSR` 1, the pyramid on `tHiZ`,
    the picture on `tScreenReflection`, their levels; `uSSR` 0 and the empty texture on both units when there is no
    picture this frame) and `unbindForwardMarch(program)`. `invalidate()`, `Forget()` and `Shutdown()` cover the
    picture's target.
  - **`TransparentPass.MayMarchScreen(item, brushRenderer, worldmodel)`**: a liquid of the world that reflects
    (`BrushModelRenderer.reflectionOfWorldTurbulentChain`, new), a refracting world surface, or a brush entity whose
    glass refracts at its distance or whose liquid reflects (`BrushModelRenderer.entityMarchesScreen`, new, after
    `setRefractionDistance(item.dist)`). `Render()` asks for the picture before it draws anything when an item may
    march, so nothing blended is in it (deviation 8).
  - **`BrushModelRenderer`**: `#bindRefractionInputs` and `_bindTurbulentSceneInputs` bind the forward march (the
    latter before its early return when `PostProcess` is inactive), `_unbindSceneInputs` unbinds it.
  - **Shaders**: `brush-shading.glsl` no longer includes `ssr.glsl`; `shadeBrushSurface(shadow, pointDlight, color,
    emissive, alpha, reflection, reflectionNormal)` returns color and emissive lit (before gamma and fog), and
    `brushDisplayColor(lit)` applies those. `brush.frag` calls it on both; `brush-refract.frag` first swaps the probe's
    part for the screen's as `ssr-composite` does, `lit + confidence × (screen × weight − reflection)`, on color and on
    emissive (× `uBloomSpecularScale`), the march direction lifted above the face (`HORIZON_MARCH_LIFT`), and only
    with a probe (`hasEnvProbe()`, as the old march: without one the weight still holds the Fresnel of a black
    reflection). `turbulent.frag`: `mix(reflection, screen, confidence)` before its Fresnel, as before.
  - **Removed:** `ReflectionHistory.ts`, `reflection-history.{vert,frag}`, the `reflection-history` program,
    `r_ssr_temporal` (`RendererCvars.ssrTemporal`), the history uniforms and `tReflectionHistory` of `brush`,
    `brush-refract` and `turbulent`, the `ssr` override and the `uSSR`/`uHistory*` uploads of `FrameUniforms`, the
    capture in `ScreenFrame.#resolve`, R's `bindForFrame` and `invalidate` calls (R asks
    `ScreenSpaceReflections.wanted()` for the capture and the outputs).
  - **Programs**: `brush-refract` and `turbulent` take `tScreenReflection` and `tHiZ` on units 17 and 18 and
    `uHiZLevels`, `uScreenReflectionMaxLod`, `uSSR`; `brush` declares none of them (15 samplers, was 16). `ssr-source`
    registered after `ssr-writeback`.
  - **`EnvProbes.leafOfBrushEntity(clmodel, entity)`** replaces `leafOfEntity` (only the three brush entity draws of
    `BrushModelRenderer` used it): the leaf at the middle of the entity's bounds moved by its `worldOrigin`, not the
    leaf at its origin. See deviation 6.
- **Deviations:**
  1. **The march left `shadeBrushSurface`.** With the pyramid and the picture `brush` would declare 17 samplers (the
     test "no fragment shader samples more than 16 textures": WebGL 2 guarantees 16), since a chunk owns its uniforms
     and there is no `#ifdef`. So `shadeBrushSurface` stops before gamma and fog, `brush` never includes `ssr.glsl`, and
     glass swaps in its own `main`. A hook the program defines (a prototype in the chunk) was rejected: one function
     defined in two files, which the chunks have no precedent for.
  2. **A picture of its own, made lazily** (Design G said "this frame's opaque color"): the color is in display units
     at full resolution, without mips, and with the view model and the void in it; the march needs lit units, a cone
     of levels and a trust. It is made only in a frame that draws something that may march.
  3. **The trace is shared** (`ssr-trace.glsl`), not in the design: one pyramid traversal for both marches.
  4. **Glass swaps at its weight** (`screen × weight − reflection`, as the composite) where the old march mixed
     `mix(probe × occlusion, screen, confidence)`: glass and opaque surfaces now agree on what the screen replaces.
  5. The bloom test of `brush-model-renderer.test.ts` keeps its assertion, renamed: the last frame's picture is gone,
     but `ssr-march` and `ssr-source` add the emissive output back too.
  6. **A bug older than R6, fixed in it: brush entities took the probes of the map's origin.** Found on the GPU when
     the glass did not reflect even at `r_envprobe_strength 4`. `leafOfEntity` looked the leaf up at the entity's light
     sample point, its origin; an inline submodel keeps world coordinates, so every `func_wall` and every door that has
     not moved has the origin 0 0 0, and on hw_doom 0 0 0 is rock (leaf 0, `CONTENT_SOLID`): no probe list, no
     fallback. Every glass pane of hw_doom (all are `func_wall`s or a `func_door`) reflected nothing, and since its
     march needed a probe (R5's and R6's), no screen either; reflective doors and walls the same (but the screen pass
     still gave opaque ones a screen reflection, Left open 6). Fixed in R6 because the phase's glass cannot be seen to
     work without it; it changes every brush entity that reflects. Since Phase 7 at least (`git log -S leafOfEntity`).
  7. **A ray toward the eye is not traced** (`screenRayFacing` in `marchScreenReflection`): its hit would have no
     confidence. Glass seen head-on traced every fragment for nothing: 0.9 to 1.1 ms at `glass-pane` (MSAA 0).
  8. **Only what marches asks for the picture.** The first build asked for any liquid (hw_doom's slime, which does not
     reflect: the map has no `_qs_waterreflection`) and any brush entity (every door); `MayMarchScreen` now asks the
     renderer the questions its draw answers.
- **Tests:** `screen-space-reflections.test.ts` (4 new, 11 in all: the picture made once a frame at half the scene's
  size rounded up, with mips, and bound with the pyramid; the scene's target, viewport, depth test and culling back
  afterwards; nothing marched until the transparent pass asked for this frame's picture, the empty texture on both
  units; no picture in a frame the screen pass did not run).
  `transparent-sorting.test.ts` (4 new, `MayMarchScreen`: a reflecting liquid and refracting glass ask; a liquid that
  does not reflect does not, unless its material does; a brush entity's glass asks within the refraction distance and
  not beyond it, an entity without marching surfaces not; what does not march). `brush-model-renderer.test.ts` (1 new,
  `entityMarchesScreen`). `shader-programs.test.ts`: "only the programs drawn after the screen pass march what is on
  screen" (the programs outside `ssr-*` that declare `tHiZ` are `brush-refract` and `turbulent`) replaces the history
  test. `frame-uniforms.test.ts` loses its three SSR and history tests, `reflection-history.test.ts` is gone,
  `renderer-init.test.ts` loses `r_ssr_temporal`. `env-probes.test.ts` (2 new, `leafOfBrushEntity`: an unmoved
  entity whose origin is in rock takes the probe of the leaf its geometry is in; the bounds move with its origin).
  Last runs: `npm test` 3756 pass, 0 fail; `npm run typecheck` 0 errors; ESLint clean on every changed file; glslang
  compiles and links every program.
- **Verification** (Radeon 890M, ANGLE on Vulkan, headless Chromium, 1920 × 1080, hellwave; scripts, views and
  results in `/home/cr/.cache/claude-scratch/5164e0f6/`: `scripts/r6-smoke.mjs`, `scripts/views-r6-*.json`,
  `bench-r6*.json`). Every run: `glError` 0, no console errors (ANGLE's performance warnings only), no browser left
  afterwards.
  - **Smoke** (hw_doom; `ssr0`, `ssr1`, `speeds` with `r_speeds 2`): draws; the `ssr0`/`ssr1` difference at
    `flat5-floor` was a monster walking in and a damage tint, not SSR; `reflected picture` shows under `transparent`.
  - **Glass.** The glass reflected nothing, in R5 as in R6, even at `r_envprobe_strength 4`: deviation 6. Facts for
    the views: all of hw_doom's glass (DEV_GLASS, `test.qsmat.json`: transparent, refracting, reflectivity 0.6,
    roughness 0.1; its specular mask about 0.59, alpha 0.33) is in brush entities: `func_wall` 219 (a pane at x 244 to
    252, y −1152 to −896, z 16 to 144, and more), a small `func_door` window at x −1015 to −969, y −415 to −409, z
    169 to 199. (The earlier note here, a DEV_GLASS box at x −1024 to −976 and `glass-pane`/`glass-spot` beyond the
    refraction distance, was wrong: that box is the door's window, and `glass-pane` stands 48 units from the pane.)
    After the fix, at `pane-graze-near` (300 −870 72, yaw 250, along the pane) SSR on against off changes 124,732
    pixels by more than 6 (18,000 before the fix, the frame's noise): a streaky reflection of the room in the upper
    pane. At `glass-pane` (300 −1000 70, yaw 180, head-on) the probe changes 135,000 pixels and SSR 1,011, as it
    should: a ray toward the eye has no confidence.
  - **Water** (hw_e1m2, which opts in with `_qs_waterreflection`; `water-graze-east` 420 0 220 pitch 10,
    `water-graze-north` 1200 −700 220 pitch 8 yaw 90), R6 against R5 (`dist-v3`) and again on the final build: SSR
    darkens the far edge of the water by the base of the wall behind it. R5's bright ellipses on the water (in its SSR
    only: ripple rings reflecting themselves through the last frame's picture, likely) are gone. The difference
    between the builds is mostly the water's animation.
  - **Frozen views** (hw_doom, `CAPTURE_DEBUG=1`, two captures each of R6 and R5): apart from the `r_speeds` overlay
    (about 4,500 pixels, whose section names changed) only the glass views differ (deviation 6). `compare.mjs` was
    not run.
  - **Cost** (`gpu-bench`, `bench-r6-attr.json`, scene GPU ms with SSR on, two rounds; SSR off is the same in every
    build). The variants were built from a copy of the tree (`variant-tree/`), one line changed each:

    | Build (MSAA 0) | flat5-floor | metal-a | pane-graze-near | glass-pane |
    |---|---:|---:|---:|---:|
    | R5 (`dist-v3`) | 7.35–7.79 | 6.31–6.46 | 9.36–9.70 | 11.35–11.62 |
    | R6, first build | 9.39–9.54 | 8.35–8.61 | 12.48–12.60 | 14.67–14.87 |
    | R6 with deviation 7 | 9.51–9.74 | 8.37–8.40 | 12.40–12.42 | 13.73–13.79 |
    | R6 final (deviations 7, 8) | 9.53–9.65 | 6.40–6.50 | 12.50–12.51 | |
    | variant: the picture, no march | 9.47–9.72 | 6.41–6.54 | 11.83 | |
    | variant: the picture without its mips | 9.26–9.34 | | | |
    | variant: no picture (so no march) | 7.54–7.56 | 6.43–6.64 | 9.65–9.68 | |

    With MSAA 4: R5 21.47–21.76, 21.40–21.71, 25.93–25.99; R6 (deviation 8, picture made as below) 22.67–22.79,
    21.50–21.51, 27.67–27.78. So, without MSAA: **the picture's draw 1.7 ms, its mips 0.3 ms, the glass march 0.7 ms**
    at `pane-graze-near` and nothing measurable at `flat5-floor` (glass in its pass has the picture made, and the left
    40% of the view looks refracted, but its march costs nothing the bench sees; why was not looked into). `metal-a`
    has no glass and no reflecting liquid in view: since deviation 8 it makes no picture. **Tried and taken out
    again:** making the picture inside `Run()` (between the composite and the write-back, in the frame after one that
    asked), on the guess that leaving and re-entering the scene's targets in the transparent pass was the cost:
    9.51–9.53 at `flat5-floor`, 12.36–12.49 at the pane, no gain at MSAA 0 or 4, so the simpler lazy path stays.
    The draw reads five full-resolution textures (color, composite, emissive, surface, depth: about 66 MB a frame at
    1080p), likely bandwidth on an integrated GPU; not profiled further.
  - **Not seen:** the developer's look at the glass and the water, and whether glass at roughness 0.1 shimmers in
    motion (Left open 4).
  - **Rules broken, and what happened:** a one-second unit test run (`transparent-sorting.test.ts`) ran while a
    `gpu-bench` run was going, against "no test run next to a GPU run". The first chain of the final benches ran in
    zsh, which does not split `set -- $run`: its runs got wrong arguments and were stopped by PID within two minutes,
    nothing left running; the chains run as `sh` scripts since.
- **Docs:** `docs/reflections.md` (the SSR introduction; "The forward march (liquids and glass)" replaces "The march
  of the last frame"; "Glow and bloom" replaces the history's over-brightening paragraph; the outputs paragraph moved to
  the screen pass; the cvar table without `r_ssr_temporal`; known limits; the code list, which also had no entry for
  `ScreenSpaceReflections`; which leaf's probes a brush entity takes; the measured cost), `docs/shader-chunks.md`
  (`ssr-trace.glsl` new with `screenRayFacing`, `ssr.glsl`, `brush-shading.glsl`, and the includers of `depth`,
  `display-color`, `luminance`, `view-projection`), `docs/refraction.md`, `README.md` (no longer "from the last
  frame").
- **Left open:**
  1. **The picture's cost** (Verification, "Cost"): about 2 ms at 1080p without MSAA (1.7 draw, 0.3 mips), in every
     frame with glass that refracts or a liquid that reflects in view; R6 in all is 2 to 3 ms over R5 there. Ways in,
     for tuning (R9) with the developer: read fewer textures (without MSAA the scene's color already holds the
     composite after the write-back, so `tComposite` is read for nothing there); a quarter-resolution picture for the
     blurrier levels; one bilinear tap per 2 × 2 instead of four fetches (loses the Karis weights and the per-pixel
     trust); make the emissive part of the composite. Profile first (`r_speeds 2` and a variant per idea, as above).
  2. **Glass beyond `r_refraction_distance`, and translucent surfaces that do not refract, do not march**: `brush`
     draws them, and it no longer marches (since R5, which gave `brush` `marchHistory` false and did not log that
     non-refracting translucent surfaces lost their screen reflection). A refracting pane's reflection changes from
     the screen's to the probe's where it crosses the distance (1024 by default). A fork for the developer (open
     question 9).
  3. Liquids and glass reflect only the opaque scene: other liquids, glass, sprites and particles were in the last
     frame's picture and are not in this one. The coronas are in it without MSAA only (drawn into the scene's color
     before the transparent pass; with MSAA the picture reads the copy resolved before them).
  4. One ray per fragment and frame with no temporal pass: whether glass at roughness 0.1 shimmers where hits come and
     go is for the developer's look in motion (frozen views cannot show it).
  5. The glass march is at full resolution, one ray per fragment (0.7 ms for a pane at a grazing angle); the screen
     pass marches one ray per 2 × 2. Cheaper glass would trace at half resolution and upsample, which a blended draw
     cannot do in its own fragments. For tuning (R9) if a scene with much glass shows it.
  6. **Found while writing this log, R5's and not changed here:** `brush.frag` writes its reflection weight to the
     outputs with or without a probe (black probe × Fresnel), so the screen pass gives an opaque brush surface a screen
     reflection where no probe is bound (a leaf with none and no fallback, a probe not baked yet). Models and liquids
     gate on `hasEnvProbe()`, and R6's glass does now. Whether opaque brush surfaces should too (the docs say the
     screen only refines the probe) is a pixel change for tuning (R9) or the developer.
  7. R5's Left open 1 (the cost, and its fork), open questions 6 and 8, untouched.

### What actually shipped in Phase R7 (2026-12-15)

Design I for the world's liquids: a liquid reflects a picture of the scene mirrored about its plane, rendered this frame,
as the base under the forward march (probe, then planar, then SSR). **Verified on the GPU** (Radeon 890M) under the
standing GPU approval; **committed on `reflections`** with the developer's go. The GPU turned up a bug from R2 (every copy of a
probe's bake into or out of the atlas failed, deviation 7), fixed in the phase.

- **Shipped (committed on `reflections`):**
  - **Planes** (`BrushModelRenderer._buildWorldModelDisplayLists`, `#groupFacesByLeafs`, `#facingPlane`): the world's
    liquid batches are grouped by BSP plane and side as well as by leafs; `WorldSurfaceBatch` has `plane` (the plane
    facing the way the batch's faces do, one object per side of a BSP plane, shared by the batches on it; `null` for
    glass) and `leafs` (the leafs that list it). The BSP's own `Plane` objects are not changed: the facing planes are
    new objects.
  - **`Camera`**: `BeginMirror(normal, dist)` / `EndMirror()` / `mirrored` / `clipPlane`: the eye, the view vectors and
    the rows of the rotation reflected (determinant −1), the frustum rebuilt from them, the projection's third row
    replaced by Lengyel's oblique near plane (`#clipNearTo`, as FTE's `R_ObliqueNearClip`), and the plane as a fifth
    culling plane in `CullBox`; `EndMirror` puts back the eye, the vectors, the matrices and the depth row
    (`DEPTH_SCALE`, `DEPTH_OFFSET`). `SetFrustum` takes its sign bits from `#signbitsOf` (the old check of a fourth
    component of the normal was dead). `UpdateMatrices` takes a rotation through `#takeRotation`.
  - **`PlanarReflections`** (new, `renderer/scene/`): `Budget(value)`, `GatherCandidates(batches, eye, reflectanceOf,
    boundsOf)` (by plane; the eye more than a unit in front; reflectance above 0; area of the union of the batches'
    screen rectangles; reflectance the strongest), `SelectPlanes(candidates, budget)` (area × reflectance, nothing that
    covers no screen), `Render(sceneWidth, sceneHeight)`, `bind(program, plane)`, `unbind`, `invalidate`, `Forget`,
    `Shutdown`, `rendering`. Per chosen plane: `Camera.BeginMirror`, `Visibility.MarkRevealed` with the union of the PVS
    of the batches' leafs, the scene target (two colors, nearest, RGBA16F with HDR probes, depth texture) cleared,
    `gl.frontFace(gl.CW)`, `FrameUniforms.Upload(PLANAR_REFLECTION_UNIFORMS)` (gamma 1, no fog, shadows, point lights and
    static highlights on), `R.RenderMirroredScene`, then `planar-compose` into the plane's picture (linear, one color).
    Afterwards the view's leafs are marked again (`oldviewleaf = null`, `MarkLeafs`), the probe binds reset, the target
    and viewport put back. Pictures are kept across frames and freed when the budget drops (the scene target at 0).
    No planes while `r_drawturbulents` or `r_envprobe` is 0, or while the view leaf is a liquid (`#viewUnderLiquid`:
    from under the water the surface keeps its probe, Design I.1; the underside's own plane faces the eye there, and
    the mirrored view would show the water's inside without its fog).
  - **`R`**: `RenderScene` runs `PlanarReflections.Render` after the shadow maps and the dynamic lightmap and before
    `SetupGL`, when the scene is captured (`r_speeds` section `planar reflections`, with `mirrored view` and `compose`).
    `RenderMirroredScene(entities)`: the sky (with depth writes, as the frame draws it) and
    `#drawOpaqueWorldAndEntities`, which `RenderProbeScene` now shares. `#sceneWidth()`/`#sceneHeight()`.
    `NewMap`/`ClearAll` call `PlanarReflections.invalidate()`.
  - **`Visibility.MarkRevealed(vis)`**: marks what a view of its own sees (the leafs listed front to back from the
    mirrored eye, area portals checked from the real view leaf) and forgets the view leaf's marking.
  - **The liquid shader**: `include/planar-reflection.glsl` (new; `tPlanarReflection` on unit 19, `uPlanarReflection`,
    `uPlanarReflectionDebug`, `samplePlanarReflection(origin, direction, planeNormal)`, `PLANAR_REFLECTION_LOOKUP_DISTANCE`
    64); `turbulent.frag` reflects when it has a probe or a picture: `mix(probe, planar, planar.a)`, the Fresnel weight
    scaled by the coverage where no probe is bound, then the march with the same reflected direction;
    `r_planar_reflections_debug 1` shows the picture alone. `planar-compose.{vert,frag}` (new): color + emissive ×
    `r_envprobe_emissive` (HDR only), alpha 1 where depth is below 1.
  - **`BrushModelRenderer`**: `brushBloomTermsWritten()` is false while a mirrored view is drawn (its picture adds the
    glow back like a probe); `renderWorldTurbulentChain` binds its plane's picture, `_bindTurbulentSceneInputs` none
    (entities), `_unbindSceneInputs` takes it off.
  - **Cvars** (`RendererCvars`): `r_planar_reflections` 1 (archived), `r_refractreflect_scale` 0.5 (archived, FTE's
    name), `r_planar_reflections_debug` 0 (cheat).
  - **Entity light smoothing** (`EntityLighting.SmoothLightValues`, `ClientEdict.smoothedLightFrame`): advances once per
    host frame (`Host.framecount`) instead of once per draw; an entity drawn in a mirrored view as well eased twice as
    fast before.
  - **`RenderTarget.attachColorCubeFace`/`attachColorLayer`/`attachColorTexture`** read from what they attach
    (`#useOnlyColor`: draw and read buffer `COLOR_ATTACHMENT0`): deviation 7.
  - **`scripts/renderer-capture/capture.mjs`**: `CAPTURE_COMMANDS`, console commands for the whole capture (a feature
    switched off to compare a build with the one before it). **`gpu-bench.mjs`**: a second timer query for the
    mirrored views (from `Frame.beginPass('planar-reflection')` to `PostProcess.begin`, where the scene's starts), shown
    as `+ … mirrored` in its table and kept as `planar` in `results.json`.
- **Deviations from Design I:**
  1. **Visibility** (I.3): the union of the PVS of every leaf that lists one of the plane's visible batches (the leafs on
     both sides of the surface), not the fat PVS of a point a little toward the eye: no point to choose, and a large
     pool's far end is in leafs a single point does not see.
  2. **The lookup** (I.6) clamps at the picture's edges instead of taking the probe outside it: a probe/picture seam
     where waves push a lookup off screen would move with every wave. Nothing drawn still takes the probe (alpha 0).
  3. **The picture is not scaled by `r_envprobe_strength`**, like the screen's reflection: it is not a probe.
  4. **Without a probe** a liquid reflects where its picture has something, its Fresnel weight scaled by the coverage
     (Design I.6 assumed a probe under it; the docs said nothing reflects without one).
  5. **`R.RenderMirroredScene`** instead of `R.RenderProbeScene` (I.4): the bake draws the sky with depth writes off,
     which a mirrored view cannot use (finding for open question 8 below). **Depth texture** instead of a renderbuffer
     (I.5): the compose reads it for the picture's coverage.
  6. **Shadows, point lights and static highlights are on** in the mirrored view (open question 10, measured below); the
     bloom terms are off.
  7. **A bug from R2, fixed:** `EnvProbeAtlas.copy` blits between two targets made without colors, which
     `RenderTarget`'s constructor sets to `readBuffer(NONE)`, and `attachColorLayer`/`attachColorTexture` set the draw
     buffer only. WebGL 2 fails a color blit from a read buffer of `NONE` (`INVALID_OPERATION`, "Attempt to read from a
     missing color attachment of a complete framebuffer"), so since R2 no bake of a light state was saved out of its
     layer or put back into it (`EnvProbeBaker.#keepShownBake`, `#moveIntoLayer`, `r_envprobe_variants`): a probe whose
     light went back to a state it had kept a bake of swapped its ambient cube and went on showing the other state's
     bake. Found by R7's first smoke run (glError 1282 and that warning, repeated, at `water-graze-east` once the run
     had been there a while); why it showed there and not in R6's runs was not looked into. Gone after the fix.
  8. **Entity light smoothing once per frame** (above): not in the design; found by reading what a second draw of an
     entity per frame does.
- **Tests:** `brush-model-renderer.test.ts` (the liquid fixture's faces get BSP planes; 2 new: two heights are two
  planes and one height in two rooms one; top and underside two batches on planes facing apart, the BSP plane
  untouched; the bloom tests stub `r_planar_reflections_debug`). `camera.test.ts` (5 new, `Camera.BeginMirror`: a point
  of the mirror on the same pixel and on the near plane; what is behind the mirror clipped, what is in front kept, as far
  as the far sky; the eye under the mirror and the determinant −1; `CullBox` culls a box behind the mirror the mirrored
  frustum holds; `EndMirror` gives everything back; and a fix: `UpdateProjection`'s `afterEach` restored entry 5 from
  index 5 of a two-element array). `planar-reflections.test.ts` (new, 5: the eye behind or on the plane; batches on one
  plane joined; glass and non-reflecting batches left out; the budget's order; `Budget`). `visibility.test.ts` (1 new,
  `MarkRevealed`: what the mirror sees, and the view's own marking afterwards). `shader-programs.test.ts` (1 new: no
  program declares more samplers in a stage than WebGL 2 guarantees; brush is at 15, turbulent at 11).
  `render-target.test.ts` (1 new, deviation 7; the cube face test expects the read buffer). `entity-lighting.test.ts`
  (1 new: once per frame; two tests advance the frame between their calls). `renderer-init.test.ts` (the three cvars).
  Last runs (2026-12-15, after every change): `npm test` 3772 pass, 0 fail (glslang links every program);
  `npm run typecheck` clean; ESLint clean on every changed file, `scripts/renderer-capture/*.mjs` included.
- **Verification** (Radeon 890M, ANGLE on Vulkan, headless Chromium, hellwave on hw_e1m2; scripts, builds and results in
  `/home/cr/.cache/claude-scratch/c3df9dae/`: `scripts/r7-smoke.mjs`, `scripts/r7-sections.mjs`,
  `scripts/r7-verify*.sh`, `scripts/hw_e1m2-water.json` (the bench file: `water-graze-east` 420 0 220 pitch 10,
  `water-graze-north` 1200 −700 220 pitch 8 yaw 90), `frozen/`, `bench*`; R6 is `HEAD` built from `tree-r6/`, a copy of
  the tree). Every run after the fix of deviation 7: `glError` 0, no console errors (ANGLE's performance warnings only),
  no browser left afterwards. No build or test ran next to a GPU run.
  - **Smoke** (1280 × 720; planar off, on, on without SSR, `r_planar_reflections_debug 1`, `r_speeds 2`): the debug view
    shows the mirrored room under the water at `water-graze-north` (the walls going on downward, the ceiling's dark
    beams, the torch), black where the picture has nothing: in spots along the waterline, where the waves push the
    lookup above it (Left open). With planar on, the far water darkens with the room's dark walls and ceiling where
    the probe gave a flat brightness; the difference is subtle at these grazing views, the water's own texture
    dominates. The `r_speeds 2` table shows `planar reflections` > `mirrored view` (with its model sections) and
    `compose`.
  - **Frozen views** (`capture.mjs`, 960 × 600, `CAPTURE_MAP=hw_e1m2`, the two water views added; R6 twice, R7 with
    `CAPTURE_COMMANDS="r_planar_reflections 0"`, R7): hw_e1m2 does not freeze as hw_doom does: its sky scrolls with
    `Host.realtime`, which the capture does not pin, so the sky and what reflects it differ between any two captures
    (R6's own two differ by 253,000 pixels at `water-above`). **R7 with planar off is R6** outside the `r_speeds`
    overlay (a row more), the sky, the particles and the HUD clock: the spawn view's world differs by a mean of 0.004
    levels. **R7 with planar on**: the views whose camera the capture sets (the sky, the water, the two grazing views)
    put every wall on the same pixel as R6 (a sub-pixel search finds no shift, mean difference 0.005), so the mirrored
    view gives the camera back exactly. The views from the game's own eye (spawn, effects, fog, spawn again) had the world
    about 0.2 units lower (a parallax shift of 1.5 to 2 pixels on the near floor, 0.25 on the far wall), the view
    model the same. That eye is the game's at the moment the capture pauses (`capture.mjs` takes `refdef.vieworg`
    then), so it depends on the frames run before it. A second pair with `CAPTURE_COMMANDS="cl_bob 0"` shows that R6
    renders the same with and without bob (its player stood still at the pause), but R7 does not (the floor moves
    1.1 pixels): R7's player was still moving. Without bob, R7 against R6 is left with a 0.25-pixel shift on the floor
    and the floor's reflections (SSR's per-pixel hits on the bumped floor follow the eye), no shift on the walls. So
    it is not a camera the mirrored view leaves behind: the views with a set camera match exactly.
    At the spawn the mirrored view ran although no water is on screen (809 draw calls against 494; the water is in
    the frustum behind walls): Left open 2. **The underwater rule:** `08-water-below` (the eye under the water) draws
    83 calls, as R6 does; 116 before the rule.
  - **Cost** (`gpu-bench`, 1920 × 1080, MSAA 4, two rounds; `gpu-bench.mjs` now times the mirrored views apart, since
    they are drawn before its scene timer starts): on the two grazing views, **the mirrored view and its compose take
    0.90 to 0.97 ms of GPU per frame** (one plane, its picture at half of 1920 × 1080, `bench2-dist-r7`); the scene
    itself with planar on was 0.15 to 0.5 ms above planar off in the same rounds (east 23.60–23.88 against
    23.34–23.37, north 24.10–24.38 against 23.75–23.96), which the first bench did not show (east on 23.52–23.56,
    off 23.28–24.54): the liquid's extra lookup is within the noise. About 1 to 1.4 ms of GPU a plane in all.
    `r_profile` (`r7-sections.mjs`) was too noisy for the GPU (the paused page ran at 18 fps, `world` read 0.7 to
    6.7 ms between rounds of one setting), but its CPU column held: **the mirrored view 2.3 to 2.8 ms of CPU, the
    section's own 0.6 to 0.9 ms** (its visibility: the union of the PVS, `MarkRevealed`, `MarkLeafs` again) per plane,
    against 0.02 off.
  - **Open question 10** (shadows and point lights in the mirrored view): a build of R7 with both off in
    `PLANAR_REFLECTION_UNIFORMS` (`tree-r7-dark/`, `bench2-dist-r7-dark`) gives 0.87 to 0.88 ms at the east view and
    0.95 to 0.97 at the north view, against 0.90 to 0.91 and 0.95 to 0.97 with them: **no measurable cost** (the shadow
    maps are drawn for the view anyway, the mirrored view only samples them), and the `r_profile` CPU column was the same
    within its noise. Kept on, as designed; the developer's call (Left open 4).
  - **Not seen:** the developer's look in motion (the waterline spots, whether the reflection swims with the waves);
    the player's own body in a reflection (no view had it near the water); a reflection from under the water (now
    off); two planes competing for a budget of 1.
- **Docs:** `docs/reflections.md` (new "Planar reflections": the layers, the planes, the choice, the mirrored view, the
  lookup, the cost; the intro, which still pointed at `plans/reflections.md`; "without a probe" in the liquids section
  and the forward march; the cvar table; known limits; the code list), `docs/frame-profiling.md` (the `planar
  reflections` section, and that `gpu-bench` times it apart), `docs/browser-verification.md` (section 9, the same),
  `docs/shader-chunks.md` (`planar-reflection.glsl`, an includer of `ssr-trace.glsl`), `README.md` (the rendering
  line). JSDoc on the new APIs.
- **Left open:**
  1. **The cost of a plane** (Verification, "Cost"): about 3 to 3.5 ms of CPU (the mirrored view's draw calls and its
     visibility) and 1 to 1.4 ms of GPU at 1080p (the mirrored view and its compose 0.9 to 0.97 ms). The CPU is the
     larger share on this notebook. Ways in, for tuning (R9): the mirrored view's visibility cached while the eye
     stays in its leaf, fewer entities in it, a smaller picture (`r_refractreflect_scale`) for the GPU.
  2. **Hidden water costs a mirrored view**: the planes are chosen by what the view's PVS and frustum hold, not by what is
     on screen (hw_e1m2's spawn: the water behind the walls cost 315 draw calls for a picture nobody sees). An
     occlusion query on the liquid's batches (a frame late), or the screen rectangle cut by the depth pyramid, would
     tell. For R9.
  3. **The waterline spots**: where the waves push the lookup above the waterline, the picture has nothing and the probe
     shows through in small spots (visible in the debug view, faint in the normal one). `PLANAR_REFLECTION_LOOKUP_DISTANCE`
     (64) and `WAVE_NORMAL_TILT` decide how far; untuned, for R9.
  4. **Open question 10** (shadows and point lights in the mirrored view): measured, no cost on the GPU or CPU worth
     naming on hw_e1m2's water; on, as designed. The developer may still want them off for another reason.
  5. **Open question 11** (mips for the picture): not done. Liquids read the picture at their own pixel with a fixed
     roughness of 0.2 and no cone; mips matter for glass with a material roughness, so R8 measures them with its panes
     (R6's picture: about 0.3 ms for its mips at half resolution).
  6. **Open question 8, a finding:** `R.RenderProbeScene` turns depth writes off before `SkyBox.Draw()` (so the bake's
     sky texels keep the cleared depth, its "infinitely far"), but the sky renderers draw the sky polygons as a
     depth-only mask (`colorMask` off) and then the dome with `depthFunc(GREATER)`: with depth writes off the mask
     writes nothing, the dome fails against the cleared 1.0 everywhere, and **a probe never gets the sky**. Very likely
     the cause of the developer's report. Not changed in R7 (the bake is not its subject, and the fix has to keep the
     sky's texels infinitely far for the parallax: e.g. draw the mask with depth, the dome, then clear the depth of the
     sky's texels, or let `envprobe-compose` take the sky's mask as infinite). For the developer: R9 or a fix of its own.
  7. Brush entities' liquids and glass keep the probe and SSR (R8). The mirrored view shows only what the view's entity
     list holds; an entity only the reflection would show is missing.
  8. The underwater rule has no unit test (the only observable difference would be a mocked collaborator not being
     called); the capture's `water-below` view checks it (Verification).
  9. Open questions 5, 6, 7, 9 and 12 untouched.

### What actually shipped in Phase R8 (2026-12-15)

Design I.7 and brush entities: a brush surface whose material has the `reflect` key (glass, mirrors, an opaque floor)
reflects the picture of its plane, of the world or of a brush entity, and brush entities' liquids get theirs too.
**Verified on the GPU** (Radeon 890M) under the standing approval; **committed on `reflections`** with the
developer's go (2026-12-15), the plan with it. The GPU found two bugs of the first version, both fixed in the phase
(deviation 6).

- **Shipped (committed, branch `reflections`):**
  - **The key** (the developer's forks, decisions above): `BaseMaterial.reflect` (`number | null`), read by
    `QSMatLoader.applySurfaceParameters` (`MaterialDefinition.reflect`; clamped to 0 or more, not a finite number:
    left out); `MaterialBinder` writes `uReflectDistort` (the key, 0 without it).
  - **Shaders:** `include/screen-projection.glsl` (new: `uViewOrigin`, `uViewAngles`, `viewToScreen`, split out of
    `ssr-trace.glsl`, which includes it, so that `brush` takes the camera without the depth pyramid);
    `planar-reflection.glsl` includes it, and `samplePlanarReflection(origin, direction, planeNormal, lookupDistance)`
    (0 reads the fragment's own pixel); `brush-shading.glsl` includes it and puts the picture under every brush
    surface's reflection where the draw has one (`mix(probe, picture, coverage)`, the Fresnel weight scaled by the
    coverage without a probe, `r_planar_reflections_debug 1`), the lookup distance 64 × `uReflectDistort`;
    `brush-refract.frag` marches where it has a probe or a picture; `turbulent.frag` passes its distance (64).
    `ShaderPrograms`: `brush` and `brush-refract` take `uReflectDistort`, `uPlanarReflection`,
    `uPlanarReflectionDebug` and `tPlanarReflection` on unit 19. **`brush` has 16 samplers, WebGL 2's limit**;
    `brush-refract` 15.
  - **Planes at load** (`BrushModelRenderer`): `_buildWorldModelDisplayLists` shares one map of facing planes between
    liquids, glass with the key and mirrors; glass with the key is batched per plane (`WorldSurfaceBatch.plane`); an
    opaque surface with the key gets a chain per plane and leaf with the plane's index as its fourth entry, and a batch
    in `WorldRenderState.mirrorBatches` (bounds, plane, leaf) for the planes in view to be found by.
    `_buildBrushModelDisplayLists` splits a brush entity's liquids and its surfaces with the key by plane, the same
    fourth entry. `BrushModel.chainPlanes` (the planes, model space) and `BrushModel.chainPlaneBounds` (the box of
    each plane's faces). Helpers `#facesOfTexture`, `#groupFacesByPlane`, `#addChain`, `#chainPlaneIndex`,
    `#pushTurbulentVertices` (the world's and the entities' liquids pack their vertices with it).
  - **Draws:** `renderWorld` binds a mirror chain's picture (and takes it off after the loop),
    `renderWorldTransparentBatch` its batch's, `_renderOpaqueSurfaces`, `_renderTransparentSurfaces` and
    `_renderTurbulentSurfaces` the picture of the chain's plane moved with the entity (`#bindEntityChainPlane`), only
    when the plane changes. `BrushModelRenderer.EntityPlane(plane, origin, rotation, out)` moves a model's plane as
    the vertex stage moves its vertices.
  - **Choosing:** `BrushModelRenderer.collectPlanarSurfaces(worldmodel, entities, liquids, out)` hands
    `PlanarReflections` every surface in view that may have a picture (`PlanarSurface`: plane, reflectance, leafs,
    screen rectangle): the world's liquid, glass and mirror batches in the visible leafs and the frustum, and every
    chain with a plane of the brush entities the view draws, its plane, rectangle and leafs where the entity is
    (`#placeEntityBox`: the plane's box turned and moved, put on screen, and sent down the map's tree a unit wider).
    `BrushModel.collectLeafsOfBox(mins, maxs, out)` (new, a module function behind it: see deviation 6).
  - **`PlanarReflections`**: `GatherCandidates(surfaces, eye)` (by plane, the leafs joined),
    `SamePlane(a, b)` (normals within 1e-4, distances within 0.25); the pictures are kept per plane equation
    (`#picturePlanes`, index-aligned with the targets), so `bind` finds a moved plane's picture; the underwater rule
    applies to liquids only.
  - **Test data:** `"reflect": 1.0` added to `DEV_GLASS` in `data/hellwave/materials/test.qsmat.json` (the developer's
    uncommitted file: that key only, no other value changed; **not committed**). 1.0 because its normal map is gentle
    (median tilt 1.6°, 90th percentile 3.2°): a few units of wobble.
- **Deviations from Design I:**
  1. **Every brush surface** with the key gets the picture (the developer's fork 2), not only `brush-refract`
     (Design I.6): `brush` draws opaque mirrors, translucent surfaces that do not refract and glass beyond
     `r_refraction_distance`. Under an opaque mirror the screen pass swaps the reflection for the screen's, as for any
     opaque surface. It also eases open question 9: past the distance a pane keeps its picture.
  2. **Planes are matched by their equation**, not by object: a brush entity's plane is moved each frame, and a
     `func_wall`'s pane on the same plane as world surfaces shares their picture.
  3. **The underwater rule** (R7) now covers liquids only: glass and mirrors are still chosen from under water.
  4. **The key is the distortion alone** (fork 1): DarkPlaces' tint and alpha are not read; its distortion is a share
     of the screen, ours a distance (`PLANAR_REFLECTION_LOOKUP_DISTANCE` × the key).
  5. **`r_envprobe_strength` scales the picture on brush surfaces** (it is in the brush reflection's weight, which
     also scales the screen pass's swap since R5), not on liquids (R7 deviation 3). Kept so as not to change R5's
     opaque reflections; R9 can settle it.
  6. **A brush entity's plane takes its rectangle and leafs from its own faces** (`chainPlaneBounds`,
     `collectLeafsOfBox`), not from the entity. Both found by the first GPU run at hw_doom's panes, where all the glass
     is in `func_wall`s: (a) with the entity's rectangle, every plane of a glass box covered the same area, and the
     first won the budget, not the pane in front; (b) **the client links no static brush entity into the tree**
     (`ClientEdict.leafs` was empty for every `func_wall` there), so the union of their PVS was empty and the mirrored
     view drew the entities without the world. Then (c) `collectLeafsOfBox` as a private method threw on the client's
     map ("Receiver must be an instance of class"): the client renders a scoped view (`createScopedView`,
     `Object.create` and `Object.assign`), which fails a private brand check; a module function now, and a test on a
     scoped view.
  7. Brush entities' liquids are split by plane always (all liquids may reflect a picture), not as an option.
- **Tests:** `qsmat-surface-parameters.test.ts` (2 new: the key opts in, 0 kept; clamped, non-finite left out);
  `material-binder.test.ts` (1 new: `uReflectDistort` of a material with the key, then 0 for one without);
  `planar-reflections.test.ts` (rewritten for surfaces: 4 on `GatherCandidates`, among them an entity's plane joined
  to the world's by its equation but not to its other side or to a plane a unit away; `SelectPlanes` and `Budget`
  unchanged); `brush-model-renderer.test.ts` (10 new: a world mirror's chains per plane with their fourth entry and
  `mirrorBatches`, other opaque surfaces unsplit; world glass batched per plane and side with the key, without it no
  plane; a brush entity's glass and liquids split by plane, the rest not; `EntityPlane` at yaw 90 and at arbitrary
  angles against the vertex stage's transform; `collectPlanarSurfaces`: the plane moved with the entity, each plane
  measured by its own faces, the box turned with the entity, the leafs from the map (regression of deviation 6b),
  liquids left out under water but not glass); `bsp-visibility.test.ts` (3 new, `BrushModel.collectLeafsOfBox`: both
  sides of a plane the box lies across, solid leafs left out, a scoped view); `shader-programs.test.ts` (the sampler
  note: `brush` at 16). Last runs (2026-12-15): `npm run typecheck` clean, ESLint clean on every changed file;
  `npm test` 3787 of 3789: the two that fail are the glslang tests, which could not write their temporary files
  (`EDQUOT`: the `/tmp` tmpfs quota was used up, mostly by other projects' sessions in `/tmp/claude-1000`); they
  passed in the renderer run after the last code change (1944 pass, 0 fail), and no shader changed since. **Rerun
  before the commit (2026-12-15, the tmpfs freed):** `npm test` 3789 of 3789, the glslang tests among them;
  `npm run typecheck` clean; ESLint clean on every changed file.
- **Verification** (Radeon 890M, ANGLE on Vulkan, headless Chromium, hellwave on hw_doom; scripts, builds and results in
  `/home/cr/.cache/claude-scratch/f1e59f35/`: `scripts/r8-smoke.mjs` (R7's smoke with `SMOKE_SETTINGS`,
  `SMOKE_MIRROR=<material>`, which hands the page `doom.qsmat.json` with `"reflect": 0` on that material through a
  Playwright route, the file untouched, and `SMOKE_PAUSE=1`), `scripts/run-lib.sh` (one browser at a time, every
  browser PID recorded and checked gone by exact PID), `scripts/r8-chain-*.sh`, `scripts/panes*.json`,
  `scripts/mirror.json`, `scripts/bench-panes.json`; R7 is `HEAD` built from `tree-r7/`, a copy of the tree; the mips
  variant `tree-r8-mips/`). Every run after the fixes: `glError` 0, no console errors (ANGLE's performance warnings
  only), no browser left. No build or test ran next to a GPU run.
  - **Smoke at the panes** (1280 × 720, planar off, on, on without SSR, debug, `r_speeds 2`): at `pane-graze-near`
    (300 −870 72, yaw 250) the near pane reflects the courtyard: the sky at its top, the hill and the trees mirrored
    across it, in the normal view and in the debug view; `glass-pane` (head-on) is a strong mirror of the courtyard
    behind the camera with the player's own body in it. The first version showed neither (deviation 6).
  - **An opaque mirror** (`FLAT_FLAT5_4`, reflectivity 0.15, roughness 0.6, given the key in the page only): in the
    debug view the floor mirrors the room, the walls meeting their image at the floor line, monsters standing on their
    reflections (`flat5-grazing`): the oblique near plane and the flipped culling work for a floor. In the normal view
    the difference is subtle: the screen pass covers most of it.
  - **Before and after, paused** (`SMOKE_PAUSE=1`, the player placed on the server, the game paused as `gpu-bench`
    does): R8 with planar off draws R7: 0 pixels differ at `glass-pane` and `two-panes`, 5,872 at `pane-graze-near`, all
    in the sky and hills, which animate with real time. R8 with planar on changes 173,891 pixels at
    `pane-graze-near` (mean 10.6 levels) and 675,401 at `glass-pane` (37.3). At `two-panes` nothing changes: a plane
    was rendered (`r_speeds`), but not the visible pane's (Left open 2).
  - **Frozen views** (`capture.mjs`, `CAPTURE_GPU=1`, hw_doom, the panes, `flat5-floor` and `startan3-wall` added,
    `cl_bob 0`; R7 twice, R8, R8 with planar off, R8 with mips): every view of R8, on or off, is as far from R7 as R7's
    two captures are from each other. **They cannot show the panes:** `capture.mjs` moves the client's camera only, so
    the server does not send the brush entities around it and the glass is not there (its `glass-pane` shows the room
    without the pane, `planar reflections` drew nothing). The paused smoke above stands in for them.
  - **Cost** (`gpu-bench`, 1920 × 1080, MSAA 4, two rounds, scene GPU ms; R7 / R8 / R8 with mips):
    | View | R7 on | R7 off | R8 on | R8 off | R8 mips on | R8 mips off |
    |---|---:|---:|---:|---:|---:|---:|
    | `pane-graze-near` | 27.82–27.85 | 28.08–28.10 | 28.61–28.98 + 1.14–1.19 | 28.06–28.14 | 28.56–28.95 + 1.34–1.35 | 28.04–28.08 |
    | `glass-pane` | 29.75–30.84 | 29.65–29.66 | 29.86–30.07 + 1.41–1.42 | 30.26–31.02 | 29.86–30.56 + 1.57–1.59 | 29.69–31.39 |

    (+ the mirrored views.) **A pane's plane costs 1.14 to 1.42 ms of GPU** for its mirrored view and compose, a little
    above a liquid's (0.9 to 1.0, R7: more is drawn around hw_doom's panes); the scene itself 0.5 to 0.9 ms more at the
    grazing view, within the noise head-on. **R8 with planar off costs what R7 does** (`brush` at 16 samplers and its
    branch: nothing measurable).
  - **Open question 11 (mips), measured:** a variant (`tree-r8-mips/`) mips the picture after the compose
    (`generateMipmap`, as the SSR picture) and reads it in `brush` at SSR's cone: `log2(roughness × 0.5 × P[1][1] ×
    picture height / 4)`, the reflected thing taken as far behind the mirror as the eye is in front (then the level
    does not depend on the distance); liquids unchanged. **Cost: 0.16 to 0.20 ms** a plane (1.34 against 1.14–1.19,
    1.57 against 1.41–1.42). **Look:** at DEV_GLASS's roughness 0.1 the pane's picture is read at about level 2 to 3:
    clearly glossy instead of a sharp mirror (the paused pair: 15,194 pixels differ head-on); the rough floor (0.6)
    becomes a soft wash with the light panel's streak, where without mips it mirrors sharply, which a surface that
    rough should not. Not shipped: the choice is the developer's (Left open 1).
  - **Not seen:** a brush entity that turns or moves while its plane has a picture (hw_doom's door slides along its
    pane's plane, which does not change it; covered by the unit tests of `EntityPlane` and the box); the developer's
    look in motion; two pictures at once (`r_planar_reflections` 2 or more).
- **Docs:** `docs/qsmat-format.md` (the `reflect` row: `dp_reflect`'s first parameter, the distortion, no tint or alpha,
  `reflectivity` above 0; the example's glass), `docs/reflections.md` ("Planar reflections" rewritten for glass,
  mirrors and brush entities: the planes, matching by equation, the choice, the lookup, who draws it, the cost; the
  intro, "without a probe", the cvar rows, the known limits, the code list), `docs/shader-chunks.md`
  (`screen-projection.glsl`; `planar-reflection.glsl` and its includers; `ssr-trace.glsl`; `brush-shading.glsl` at 16
  samplers), `docs/frame-profiling.md` (the `planar reflections` section's planes), `README.md` (the rendering line).
  JSDoc on the new and changed APIs.
- **Left open:**
  1. **Open question 11, for the developer:** mips cost 0.2 ms a plane. Options: (a) none, as shipped (a rough surface
     with the key mirrors sharply; glass at roughness 0.1 stays a sharp mirror); (b) mips at SSR's cone, as measured
     (the picture blurs as the screen's reflection on top of it does, no seam where SSR fades; glass at 0.1 turns
     glossy, and even the lowest roughness, 0.05, reads level 1 to 2, as SSR blurs it already); (c) a narrower cone
     (GGX's `roughness²`: glass at 0.1 stays sharp, 0.6 still blurs) that no longer matches SSR's blur. Recommendation:
     (b), with the developer's look at DEV_GLASS's roughness. **Settled (2026-12-15): (b)**, built in Phase R8b.
  2. **Hidden planes win the budget** (R7 Left open 2, now for glass too): at `two-panes` the picture went to a pane
     behind a wall, not the one in view. For R9: an occlusion test (last frame's depth pyramid, or a query a frame
     late).
  3. **The client never links static brush entities** (`ClientEdict.leafs` empty for hw_doom's `func_wall`s): R8 no
     longer depends on it, but the client's PVS culling of entities treats an entity without leafs as visible, so such
     entities are culled by the frustum only. Not R8's subject; for the developer.
  4. **`capture.mjs` cannot capture brush entities away from the spawn** (it moves the client's camera only): a views
     file with glass needs the server-side placement that `gpu-bench` and the smoke use. A fix for the script, R9 or
     later.
  5. Four copies of the box-to-leafs walk remain (`ClientEntities`, `EnvProbes`, `ServerArea`, `BSP38Loader`) beside
     the new `BrushModel.collectLeafsOfBox`; moving them onto it is a tidy-up for later.
  6. `PLANAR_REFLECTION_LOOKUP_DISTANCE` × `reflect` is untuned (R9), as the waterline spots of R7.
  7. Open questions 5, 6, 7, 9 (eased, deviation 1) and 12 untouched.

### What actually shipped in Phase R8b (2026-12-15)

- **Shipped** (committed on `reflections` with the developer's go):
  1. **A brush entity's planes take the probes of their own leafs** (the fallback). `BrushModelRenderer` keeps, per
     brush entity, for each plane of its model the box of its faces moved with the entity, the leafs that box touches
     (`BrushModel.collectLeafsOfBox`, R8's walk) and their probes (`#entityReach`, a `WeakMap` of `EntityReach`, found
     again when the model, the lerped origin or rotation, or `EnvProbes.generation` change; R8 walked the tree for
     every plane in every frame). `#bindEntityChainPlane` binds a chain's plane with the probes of that plane
     (`EnvProbes.bind`), for opaque, translucent and liquid chains alike; a chain on no plane keeps
     `EnvProbes.leafOfBrushEntity`. New: `EnvProbes.probesOfLeafs(leafs, out)` (the union of the leafs' lists, at
     most eight, smallest boxes first, and the fallback of the lowest leaf that has one), `EnvProbes.generation`,
     `EnvProbePlacement.MergeLists` (what `BatchLists` now builds its lists with, allocation-free) and
     `EnvProbePlacement.RankBySize` (was private).
  2. **A brush entity's plane is a candidate only where its faces are in the frustum** (decision "R8b's forks" 1):
     `#collectEntityPlanarSurfaces` culls the box of a plane's faces (`Camera.CullBox`) before its screen rectangle.
  3. **The blur** (open question 11 (b), "R8b's forks" 2). `RenderTarget` owns mip chains:
     `TextureAttachmentDescriptor.mipmapped` (minified `LINEAR_MIPMAP_LINEAR`, or `NEAREST_MIPMAP_NEAREST` for a
     nearest texture), `generateMipmaps(index)`, `maxMipLevel`. SSR's picture (`ssr-source`) moved onto it (its
     hand-set filter and `#sourceMaxLod` are gone); the planar pictures are mipmapped and `#compose` fills their
     levels. `planar-compose.frag` premultiplies the color by what was drawn; `include/planar-reflection.glsl` has
     `planarReflectionLevel(roughness)`, `log2(max(roughness × REFLECTION_CONE_SPREAD × P[1][1] × picture height / 4,
     1))`, and `samplePlanarReflection(…, roughness)` reads that level and divides the color by alpha. `brush` passes
     the material's `uRoughness`, `turbulent` its `LIQUID_ROUGHNESS` (0.2). SSR's `SSR_CONE_SPREAD` is now
     `REFLECTION_CONE_SPREAD` in a new chunk, `include/reflection-cone.glsl`, which `ssr.glsl` and
     `planar-reflection.glsl` include. **A running `vite build --watch` has to be restarted to find the new chunk.**
- **The cause, confirmed** before any change (offline: `scripts/entity-probes.mts` over hw_doom's BSP; on the GPU: R8's
  build at four views, `repro-r8/`, `candidates-r8/`). Of hw_doom's 11 brush entities with `DEV_GLASS`, three (`*32`,
  `*33`, `*39`) have the middle of their bounds in the solid leaf 0, which has no list and no fallback; every one of
  the 74 glass planes has probes in the leafs of its own faces. `*39` is two panes, one above the other (z 16 to 56
  and 96 to 136, x 480 to 672, y −860 to −852), its middle in the wall between them: the client bound leaf 0, an empty
  list and fallback −1, and both windows reflected nothing unless they had the picture. **A second cause, found in the
  same runs:** the planes that took the budget were mostly ones behind the camera. `Camera.ScreenBounds` counts a box
  with a corner behind the eye as the whole screen, and R8 tested a brush entity's planes only by the entity's box:
  `*31` holds pane A (x 244 to 252) and pane B 700 units away (y about −1600), so with pane A in view, pane B's planes
  scored an area of 1, and so did `*35`'s and `*39`'s from wherever the entity's box reached into the view. At
  `corner-panes`, `window-39`, `two-panes` and `pane-graze-near` the first six candidates were all outside the frustum.
  R8's "Left open" 2 (the picture went to a pane behind a wall at `two-panes`) was this: the pane was behind the
  camera.
- **Deviations:**
  1. The second cause (above) is fixed in R8b with the developer's go ("R8b's forks" 1); Phase R8b did not plan it.
  2. Liquids blur too, at their fixed roughness ("R8b's forks" 2): the plan had them at level 0 unless that said
     otherwise.
  3. **Premultiplied:** R8's measured variant mipmapped a picture whose color was 0 where nothing was drawn and then
     mixed by alpha, which darkens every blurred edge twice. The compose now multiplies the color by the coverage
     (it was 0 there only because the scene target is cleared to 0) and the lookup divides by it, as `ssr.glsl` does
     with its picture.
  4. The plan said the mip chain belongs to the picture's `RenderTarget` "as the SSR picture's does": SSR set its
     filter and levels by hand. Both go through `RenderTarget` now.
  5. **No blur without a mip chain was tried.** The level runs from 0 to about 4.6 (24 texels of radius at 1080p) by
     the material's roughness per fragment; a chain costs one `generateMipmap` a plane (measured below) and one
     trilinear read, where a blur of the picture itself needs a radius per roughness and several passes at the larger
     ones.
  6. The leafs a brush entity's plane lies in come from the cache for the candidates as well (R8 found them every
     frame), and `EnvProbePlacement.BatchLists` shares the merge with them, so the world's batches and the entities'
     planes order and cut their lists alike.
- **Tests:** `brush-model-renderer.test.ts` (a plane whose faces are out of the view is left out though its entity is
  in it; a plane's leafs are found again once the entity has moved, not before; a chain on a plane binds the probes of
  the leafs its faces lie in, the others those of the middle, in one entity's opaque draw), `env-probes.test.ts`
  (`probesOfLeafs`: several leafs' probes and the fallback of the lowest that has one; nothing after `Clear`),
  `env-probe-placement.test.ts` (`MergeLists`: the eight smallest boxes of several leafs in order, a shared probe
  once, leafs beyond the lists skipped), `render-target.test.ts` (a mipmapped texture's filters, the mips made from
  the attachment asked for, `maxMipLevel` with and without a size). Last runs: `npm test` 3798 pass, 0 fail (glslang
  compiles and links every program); `npm run typecheck` clean; ESLint clean on every changed file.
- **Verification** (Radeon 890M, ANGLE on Vulkan, headless Chromium, hellwave; scripts, builds and results in
  `/home/cr/.cache/claude-scratch/r8b/`: `scripts/r8b-smoke.mjs` (R8's smoke, a view may name its own map, with a
  report of the brush entities' planes), `scripts/paused.json`, `scripts/bench.json`, `scripts/r8b-measure.sh`,
  `scripts/pairs.py` and `scripts/sheet.py` (the comparisons, `sheets/`); R8 is `HEAD` built from `tree-r8/`, a copy
  of the tree, into `dist-r8/`; R8b the working tree built into `dist-r8b/`). Every run: `glError` 0 (40 of 40
  screenshots per build), no console errors (ANGLE's performance warnings only), no browser left (each PID seen
  checked by number). No build, test or source edit next to a GPU run.
  - **Paused pairs** (`SMOKE_PAUSE=1`, 1280 × 720, R8 and R8b; planar off, on, `r_planar_reflections_debug 1`,
    `r_envprobe_debug 1` with planar on and off), hw_doom's `pane-graze-near`, `glass-pane`, `two-panes`,
    `through-glass`, `corner-panes` (620 −1140 72 yaw 130: `*31`'s pane A and `*39`'s windows), `window-39` (576 −980
    72 yaw 90), and hw_e1m2's `water-graze-east` and `water-graze-north`:
    - **`*39`'s windows without the picture** (planar off, and at `corner-panes` and `window-39` in R8 with planar
      on): R8 nothing but the room behind them; R8b the probe, a blue tint over the lower window, which the probe
      debug view shows there and R8's does not.
    - **The picture goes to a pane in view:** with planar on, R8 gave none of the panes in view a picture at
      `two-panes`, `corner-panes`, `window-39`, `through-glass` and `pane-graze-near` (the debug view equals planar
      on). R8b gives it to the pane in view: `*39`'s windows at `corner-panes` and `window-39`, the pane at
      `two-panes`, `*31`'s pane A at `pane-graze-near` and, from inside (`through-glass`), its back side, where the
      room's light panels show as soft streaks. `glass-pane` had the picture in both.
    - **The blur:** at `glass-pane` the pane mirrors sharply in R8 (the player's body, the mountains) and is glossy in
      R8b (level about 3 at 720p for `DEV_GLASS`'s 0.1); the screen's reflection on top keeps the sharp bits where it
      hits. hw_e1m2's water: the debug view's mirrored room is soft in R8b (level about 4) and R7's black spots along
      the waterline are filled (the blurred levels' partial coverage); with planar on the difference is subtle, the
      water's own texture dominates.
    - **Planar off:** R8 and R8b differ only on the panes (their probes changed), the view model, the rotating item,
      the water's animation and the HUD's clock; walls and floors are the same, so the SSR picture's move onto
      `RenderTarget` changed nothing visible.
    - **Each pane with and without the picture:** `*39`'s windows with it at `corner-panes` and `window-39`, without
      it with planar off; `*31`'s pane A with it at `glass-pane`, `pane-graze-near` and `through-glass`, without it at
      `corner-panes`, where `*39` has the budget: the probe and the screen on top, as with planar off. `*31`'s pane B
      and `*35` were in none of the views.
  - **Cost** (`gpu-bench`, 1920 × 1080, MSAA 4, two rounds, scene GPU ms + the mirrored views; R8 / R8b, one after
    the other in one session):
    | View | R8 on | R8 off | R8b on | R8b off |
    |---|---:|---:|---:|---:|
    | `pane-graze-near` | 28.71–29.21 + 1.18–1.19 | 28.38–28.41 | 27.98–28.04 + 1.31–1.34 | 27.92–28.21 |
    | `glass-pane` | 30.46–30.60 + 1.39–1.41 | 30.07–30.13 | 30.06–30.32 + 1.58–1.61 | 29.52–30.05 |
    | `two-panes` | 25.11–25.36 + 0.64 | 25.19–25.35 | 24.89–25.01 + 1.20–1.21 | 24.93–25.00 |

    **The mips cost 0.13 to 0.20 ms a plane**, as R8's variant measured (0.16 to 0.20). At `two-panes` the mirrored
    view costs 1.2 ms instead of 0.64: R8's went to a plane behind the camera, R8b's to the pane in view, whose
    mirrored room draws more. The scene itself is within the noise (R8b on lower than R8 on at both pane views).
  - **Not seen:** motion and the developer's look; a brush entity that moves or turns while its plane has a picture
    (the cache is found again then: unit test only); two pictures at once (`r_planar_reflections` 2).
- **Docs:** `docs/reflections.md` (the probes of a brush entity's planes in "Influence"; in "Planar reflections" a
  plane over the budget, the frustum test of a brush entity's planes, the blur; the forward march's cone; the known
  limits; the code list), `docs/shader-chunks.md` (`reflection-cone.glsl`, `planar-reflection.glsl`'s level and
  lookup, `ssr.glsl`'s include), `docs/frame-profiling.md` (`compose` fills the mips). JSDoc on the new and changed
  APIs (`EnvProbes.probesOfLeafs`, `generation`, `leafOfBrushEntity`; `EnvProbePlacement.MergeLists`, `RankBySize`;
  `RenderTarget`'s mip chain; `PlanarReflections`).
- **Left open:**
  1. **For the developer:** the look of the blur in motion. Glass at `DEV_GLASS`'s roughness 0.1 is glossy now
     (level about 3.6 at 1080p), the water's mirror image soft (4.6); the roughness is theirs to tune in
     `data/hellwave` (not touched).
  2. **Hidden panes still win the budget** when they are in the frustum behind a wall (R8 "Left open" 2, now only
     those): R9's occlusion test.
  3. A brush entity's surfaces on no plane (opaque ones without the `reflect` key) still take the leaf at the middle
     of its bounds: a `func_wall`'s reflecting walls with that middle in rock reflect nothing. Not checked on hw_doom
     (`scripts/entity-probes.mts` lists the glass planes only); the same per-plane leafs would need a box per chain.
  4. A world batch takes the fallback of its lowest leaf even where that leaf has none, a brush entity's plane that of
     its lowest leaf that has one (`EnvProbes.probesOfLeafs`): the leafs around a plane's faces include rock. The
     batches could take the same rule; not changed, it would change the world's pixels.
  5. The level takes what the picture shows to be as far behind the mirror as the eye is in front: something touching
     the mirror blurs as much as the far wall (documented under the known limits).
  6. R8's "Left open" 3 to 7 untouched.

### What actually shipped in Phase R9a (2026-12-15)

R9 was split in three with the developer (decisions, "R9's scope"); R9a is the costs. Two cuts that change no pixel,
the MSAA fork measured and declined, open question 12 measured and settled (no screen-space reflection over a planar
picture), and, at the developer's request during the phase, the planar blur switched off behind a cvar.
**Verified on the GPU** (Radeon 890M); **committed on `reflections`** with the developer's go (2026-12-15).

- **Shipped (committed on `reflections`):**
  1. **The end of a multisampled frame resolves the depth only for an effect that samples it**
     (`PostProcess.resolveMSAA`, `#effectsSampleDepth`: an active effect of the renderer, or a stackable one while the
     game has a stack, whose `sampledTextures` lists `PostProcess.depthTexture`; today only the underwater fog).
     `#resolveInto(pass, attachments, depth)`; the opaque pass's resolve for SSR still takes the depth. Nothing else
     reads the resolved depth after the scene (every pass while drawing reads `depthCopy` or a target of its own).
     Every MSAA frame, SSR or not. The end's resolve is a section of its own, `msaa resolve` under `post-process`.
  2. **The SSR picture reads the composite only under MSAA** (`ssr-source.frag`'s `uCompositeInColor`, set by
     `#makePicture` from `PostProcess.msaaSamples`): without MSAA the write-back has put it into the scene's color
     already. Only pixel difference: without MSAA the coronas (drawn into the color before the transparent pass) are
     now in the picture where they overlap a reflecting pixel too, as they already were everywhere else.
  3. **No screen-space reflection over a planar picture** (decisions, "R9a's forks" 2). `PlanarReflections.hasPicture
     (plane)`; `TransparentPass.MayMarchScreen` leaves out a world liquid or glass batch whose plane has a picture,
     `BrushModelRenderer.entityMarchesScreen` an entity whose every marching chain lies on one (its plane moved with the
     entity, `#chainHasPicture`), so the forward march's picture is made only for something that marches. Shaders:
     `shadeBrushSurface`'s `reflection` out is now the part the screen may swap, none for a draw with a picture
     (`brush` writes a weight of 0, so the screen pass leaves an opaque mirror's picture alone; `brush-refract` does not
     march, its `marchWeight` no longer counts the picture as a base); `turbulent` gives the march no weight over a
     picture. Per draw (`uPlanarReflection`), not per pixel: the spots where a picture has nothing keep the probe
     without the screen, whatever else is in view.
  4. **`r_planar_reflections_blur`** (archived, default 0; decisions, "R9's scope" 4): 0 reads the picture at level 0
     and skips its mips (`PlanarReflections.#blurred`, `uPlanarReflectionBlur` in `planarReflectionLevel`), 1 is R8b's
     blur. R7's spots along the waterline are back with it off (the blur's partial coverage had filled them).
- **Deviations:** the plan's other cost ideas were looked at and not built: composing straight into the multisampled
  target (R5 "Left open" 1) would take the composite away from the forward march's picture under MSAA, which needs it,
  and whether a frame needs that picture is only known in the transparent pass; the pyramid from half resolution
  changes pixels (the forward march traces from level 0 at full resolution) for part of 0.5 to 0.7 ms; R4's outputs
  are 4 bytes each already, no format with fewer holds what they carry; a quarter-resolution picture or one bilinear
  tap per 2 × 2 change pixels and lose the Karis weights. The shipped cut 2 took most of the picture's draw anyway
  (about 1 ms of the 1.7).
- **Tests:** `post-process-depth-sampling.test.ts` (the end resolves no depth without an effect that samples it; new:
  with the underwater fog active it does, inactive it does not), `post-process-surface-outputs.test.ts` (the frame
  after the opaque resolve resolves color and emissive only), `screen-space-reflections.test.ts` (new: the composite is
  read apart from the color only under MSAA), `transparent-sorting.test.ts` (new: a world liquid or glass on a plane
  with a picture does not ask for the forward march's picture, one on another plane or none does),
  `brush-model-renderer.test.ts` (new: an entity's glass on a plane with a picture does not march, the plane taken
  where the entity puts it; more glass on no plane does; the blur cvar stubbed), `renderer-init.test.ts` (the cvar).
  Last runs: `npm test` 3802 pass, 0 fail (glslang compiles and links every program); `npm run typecheck` clean;
  ESLint clean on every changed file.
- **Verification** (Radeon 890M, ANGLE on Vulkan, headless Chromium, hellwave, 1920 × 1080 for the benches, 1280 × 720
  for the paused screenshots; scripts, builds and results in `/home/cr/.cache/claude-scratch/r9a/`:
  `scripts/r9a-measure.sh`, `scripts/r9a-final.sh`, `scripts/run-lib.sh`, `scripts/bench-*.json`, `scripts/shots.json`,
  `scripts/r9a-smoke.mjs` (R8b's smoke), `scripts/pairs.py`, `sheets/`; builds `dist-b0` (the tree before the cuts, blur
  cvar in), `dist-b1` (cuts 1 and 2), `dist-fork` and `dist-oq12` (variants from `tree-fork/` and `tree-oq12/`, copies
  of the tree with one change each), `dist-final` (the shipped tree)). One browser at a time, every PID checked gone,
  no build, test or source edit next to a run (the developer used the notebook meanwhile). Every run `glError` 0, no
  console errors (ANGLE's performance warnings only).
  - **Cost** (`gpu-bench`, scene GPU ms + the mirrored views, two rounds; views `flat5-floor` / `metal-a` /
    `pane-graze-near` on hw_doom):

    | Build | MSAA 4, SSR off | MSAA 4, SSR on | MSAA 0, SSR on | MSAA 0, SSR off |
    |---|---|---|---|---|
    | b0 | 9.33–9.36 / 10.12–10.59 / 12.92–13.13 | 23.01–23.23 / 22.28–22.34 / 28.84–29.62 | 9.76–9.85 / 6.52–6.65 / 12.60–12.70 | 3.08–3.13 / 3.32–3.36 / 4.06–4.08 |
    | b1 (cuts 1, 2) | 8.49–9.12 / 9.56–9.70 / 12.23–12.32 | 22.59–22.68 / 21.58–21.71 / 28.35–28.61 | 8.73–9.00 / 6.52–6.59 / 11.55–11.57 | 2.49–3.68 / 3.25–3.42 / 3.96–4.24 |
    | fork (on b1) | 8.43–8.86 / 9.76–10.15 / 12.08–12.14 | 20.42–21.74 / 20.38–21.47 / 23.41–23.46 | | |
    | oq12 (on b1, march only) | | – / – / 26.92–28.05 | – / – / 11.01–11.25 | |
    | final (shipped) | | – / – / 26.97–26.98 | – / – / 10.90–10.94 | |

    hw_e1m2's water (`water-graze-east` / `-north`, SSR on): b1 22.42–22.61 / 22.89–23.25 at MSAA 4, 7.42–7.61 /
    7.62–7.82 at MSAA 0; oq12 22.11–22.41 / 22.18–22.37, 6.94–7.23 / 7.14–7.15; final 22.25–22.48 / 22.53–23.05,
    7.03–7.12 / 6.92–7.07. The mirrored views are unchanged (0.7 to 1.2 ms). So: **cut 1 saves 0.5 to 0.8 ms on every
    MSAA frame; cut 2 about 1 ms in frames that make the SSR picture without MSAA** (flat5-floor and the pane have
    glass in view; metal-a makes none); **no march over the picture 0.3 to 0.6 ms more at the pane and the water**, up
    to 1.6 ms at the pane with MSAA. At the grazing pane in all: 28.84–29.62 → 26.97–26.98 ms at MSAA 4, 12.60–12.70 →
    10.90–10.94 at MSAA 0.
  - **The fork** (paused pairs, b1 against the fork, `sheets/fork-*`): the whole-frame differences are the scene (a
    shutter of the building left of `pane-graze-near` stood at another moment, the water animates on real time), but
    the crops show what the fork costs: the view model's edge over the water (`fork-water-viewmodel.png`) and in front
    of the pane (`fork-glass-pane-zoom.png`) is stair-stepped in the fork, smooth in b1. A blended surface drawn into
    the resolved scene tests depth per pixel against one sample, so every opaque silhouette against water or glass
    loses its MSAA, not only the blended surfaces' own edges. Its 5 ms at the pane are the end's resolve, the
    picture's composite read and the refraction copies (2 color, 2 depth) blitting from a single-sampled target.
    Declined by the developer.
  - **Open question 12** (paused pairs, b1 against oq12, `sheets/oq12-*`): at `pane-graze-near` the march replaced the
    picture's mirror image of the overhang and the room with stretched white streaks over most of the pane (113,589
    pixels by more than 8); `glass-pane` (head-on, no ray marches) 124 pixels; the water's differences cannot be told
    from its animation. The shipped build against oq12: 62 pixels at the pane (the HUD clock), 1 head-on.
  - **Not seen:** an opaque mirror (`brush` with the key) under the new rule on the GPU (no map has one; R8's
    `SMOKE_MIRROR` would show it); the blur cvar's look in motion, which is the developer's; R7's waterline spots with
    the blur off (expected back, not looked at).
- **Docs:** `docs/reflections.md` (the layers of "Planar reflections": the screen refines the probe only; "Who draws
  it"; the blur's cvar, paragraph and table row; the forward march's picture: asked for only off planes with a
  picture, the composite read under MSAA only, its cost), `docs/post-process-effects.md` (`sampledTextures` decides
  whether a multisampled frame resolves the depth), `docs/frame-profiling.md` (`msaa resolve`), `docs/shader-chunks.md`
  (`brush-shading.glsl`'s `reflection`), `README.md` (the rendering line: SSR on everything else that reflects).
  JSDoc: `PostProcess.resolveMSAA`, `depthTexture`, `#effectsSampleDepth`; `PlanarReflections.hasPicture`, `#blurred`,
  the class; `TransparentPass.MayMarchScreen`; `BrushModelRenderer.entityMarchesScreen`; `shadeBrushSurface`,
  `writeReflectionOutputs`.
- **Left open:**
  1. **Answered after the commit (2026-12-15):** the planar flicker is the blur's, the developer: with it off "that
     cured it". R9c tries a Karis-weighted first level for the planar picture (as `ssr-source` does) before the blur
     comes back on, or leaves it off.
  2. **The refraction copies under MSAA** (found with the fork): two color and two depth copies blit from the
     multisampled target at the pane, about 2 to 3 ms of the fork's 5. Not SSR's cost; for R9b, R9c or later.
  3. The opaque pass's outputs under MSAA (R4's +4 to 5 ms) and the mid-frame resolve (2.5 to 4 ms) are still the bulk
     of SSR's cost at MSAA 4; nothing in R9a touches them. SSR on is about 22 ms against 9 off there.
  4. R5's other "Left open" (the one-level shimmer, the developer's look at moving reflections) and R6's 2 to 6
     untouched; R7's, R8's and R8b's go to R9b and R9c as planned.
  5. The scratch builds and variant trees stay in `/home/cr/.cache/claude-scratch/r9a/` until the developer has seen
     this.

#### Fix after the commit (2026-12-15)

- **The bug (the developer):** "the reflection only gets rendered once I toggle the new blur cvar". R9a's `#compose`
  skips `generateMipmaps()` while the blur is off, but the picture's texture keeps its mipmapped minifying filter
  (`LINEAR_MIPMAP_LINEAR`) with only level 0 allocated: WebGL 2 counts it incomplete and samples it as black. Turning
  the blur on once filled the levels, and the picture then showed with it off too, until a resize changed the size
  of level 0.
- **Fix, in `RenderTarget` (`source/engine/client/renderer/frame/RenderTarget.ts`), for every mipmapped target:**
  `#allocate` sets `TEXTURE_MAX_LEVEL` 0 on a mipmapped texture, so it reads level 0 alone until its levels are filled
  at its size; `generateMipmaps` raises it to `maxMipLevel` before `generateMipmap` (which fills the levels up to it
  only). SSR's picture, which fills its levels every frame, reads as before. JSDoc of `mipmapped`, `generateMipmaps`.
- **Tests:** `test/renderer/render-target.test.ts`, "mip levels": a mipmapped texture reads level 0 alone after a
  resize, the range is raised before the levels are made and set back by the next resize; a texture without levels
  keeps the default range. `npm test` 3804/3804, `npm run typecheck` clean, ESLint clean.
- **What it means for R9a's evidence:** every R9a build (b0, b1, the fork, the open question 12 variant, final) had
  the cvar at 0, so in every R9a shot the planar pictures were black. The costs stand (the mirrored views were drawn
  and composed all the same). The fork's verdict stands (it is about the anti-aliasing of opaque silhouettes). Open
  question 12's does not rest on what the shots show: the pane without the march showed no mirror image at all
  (decisions "R9a's forks" 2).
- **Verification:** the developer, in their game on the GPU (2026-12-15): "confirmed working", the pictures show with
  the blur off. **Committed on `reflections`** with the developer's go.

### What actually shipped in Phase R9b (2026-12-15)

- **Shipped, committed on `reflections`** with the developer's go:
  - **The tree walk of a marking** (`Visibility.#walkMarkedNodes`, `source/engine/client/renderer/scene/Visibility.ts`):
    it walked every node of the map and looked at the marks only at the leafs; it now enters only the nodes the
    marking marked (every ancestor of a marked leaf is). It was the largest CPU part of a plane, in each mirrored view's
    `MarkRevealed` and again in the view's re-mark after them, and it runs in every marking of the view as well
    (whenever the view leaf changes).
  - **The view's marking kept aside** (`Visibility.SaveMarking`, `RestoreMarking`, `VisibilityMarking`):
    `PlanarReflections.Render` saves the view's marking before the mirrored views and gives it back after them, instead
    of marking the map again (`oldviewleaf = null; MarkLeafs()`). The restore stamps the listed leafs with a new count,
    so `visibleLeafs` stays the leafs of the current marking, and puts `oldviewleaf` back, so the next frame in the
    same leaf keeps it.
  - **Hidden planes** (`PlanarOcclusion`, new in `renderer/scene/`; `shaders/occlusion-box.vert/.frag`, the program
    `occlusion-box` in `ShaderPrograms.ts`): `PlanarSurface` gains `mins`/`maxs`, the box of its faces
    (`BrushModelRenderer.collectPlanarSurfaces`: a world batch's bounds, a brush entity's placed box of the plane's
    faces); `PlanarCandidate` extends `OcclusionSubject` with the boxes of its surfaces; `#choosePlanes` keeps every
    candidate that covers some of the screen, reads the answers (`PlanarOcclusion.Collect`) and leaves out the hidden
    ones (`SelectPlanes(candidates, budget, isHidden)`); `PlanarReflections.TestOcclusion()` runs in `R.RenderScene`
    after the opaque pass (`PostProcess.endSurfaceOutputs()`), in the profiler section `planar occlusion`. The boxes,
    2 units larger, are drawn without color or depth writes, one `ANY_SAMPLES_PASSED_CONSERVATIVE` query per plane and
    frame, read in order, the newest answer counting. `invalidate` and `Shutdown` forward to it; it forgets its
    queries on `gl.shutdown`.
  - **The waterline fill** (`include/planar-reflection.glsl`, `samplePlanarReflection`): where a tilted lookup
    (`lookupDistance` > 0) reads less than all of the picture, the picture at the fragment's own pixel fills in the
    rest, premultiplied under it. An `if` skips that read where the tilted one is covered: it changes side only along
    the edges of what the mirrored view drew.
  - **Test kit:** `test/support/recordingContext.ts` hands out queries and answers them from `queryResults`.
- **Deviations:**
  1. **The queries were first asked once per answer** (one out per plane). The GPU showed the answers arriving 25 to
     31 frames late in headless Chromium (the GPU 20 to 35 ms a frame behind the frames asked for), and the guard for
     a query that never answers (30 frames) gave the plane up as in view just before its answer came: at the lowered
     spawn the mirrored view kept running. Now a query per plane and frame, the newest answer read counts, and the
     guard is 240 frames. A plane that comes into view waits for one answer, not for the one out and then its own.
  2. **R7's hidden water at hw_e1m2's spawn is in view:** at the spawn's own view (1496 1664 318, yaw 270) a strip of
     the water shows in front of the stairs (y 470 to 515 at 1280 × 720; the planar and the debug shot differ there), so
     its picture is drawn rightly. The hidden case was made by lowering the eye to 276, 4 units above the floor, whose
     edge then hides the strip (`spawn-low`); at 284 a little of it shows again.
  3. **R7's ideas for the CPU were not what the profile showed** (decisions "R9b, settled along the way" 3).
  4. **Not done:** R9a "Left open" 2 (the refraction copies under MSAA), which was optional.
- **Measurements** (headless Chromium on the developer's notebook, Radeon 890M, ANGLE Vulkan, 1920 × 1080, MSAA 4, the
  game paused; a CDP sampling profile at 100 µs over 5 s per setting from a build with readable names, and `r_profile`
  with `r_speeds 2`; scratch `cpu-profile.mjs`):
  - **Where a plane's CPU went at HEAD** (ms per frame, one plane): on hw_e1m2's water the mirrored view's
    `MarkRevealed` 0.67 to 0.76 (`#walkMarkedNodes` 0.62 to 0.71 of it), the view's re-mark 0.43 to 0.54,
    `FrameUniforms.Upload` 0.32 to 0.37, its draws 0.68 to 1.31, the PVS union 0.04 to 0.16; at hw_doom's panes
    `MarkRevealed` 1.34 to 1.45 and the re-mark 0.91 to 1.05 (4108 leafs), the draws 1.9 to 3.1.
  - **A plane's CPU** (`r_profile`: `planar reflections`' own time, `mirrored view` and `compose`):

    | View | HEAD | walk fixed | + marking kept |
    |---|---|---|---|
    | hw_e1m2 `water-graze-east` | 3.85 | 2.55 | |
    | hw_e1m2 `water-graze-north` | 2.94 | 2.41 | |
    | hw_e1m2 `spawn` | 2.82 | 2.03 | 1.86 |
    | hw_doom `pane-graze-near` | 7.81 | 5.18 | about 4.6 (a 146 ms hitch spoiled the table's window; from the profile) |
    | hw_doom `two-panes` | 6.37 | 4.77 | 3.86 |

    After both, `MarkRevealed` is 0.12 to 0.56 ms (the PVS union of a pane marks much of hw_doom) and the re-mark is
    gone (`MarkLeafs` 0.001).
  - **Hidden water:** at `spawn-low` HEAD runs the mirrored view (1.8 to 2.0 ms of CPU); R9b runs none, `planar
    reflections` is 0.19 ms (choosing) and `planar occlusion` 0.04 ms of CPU and 0.11 of GPU. Where water is in view
    (`spawn`, `spawn-low2`) the picture is drawn as before. The queries cost 0.01 to 0.07 ms of CPU and 0 to 0.16 of
    GPU at every view measured. A scratch debug build logged the answers: hidden (0) at `spawn-low` once the eye was
    there, in view (1) at `spawn` and `spawn-low2`.
- **Open question 12 again** (paused shots, HEAD against the variant that marches over the picture, R9a's): 30,374
  pixels by more than 8 at `pane-graze-near`, 2,640 at `glass-pane` (head-on); the water cannot be told from its
  animation. Decision stands (decisions "R9a's forks" 2).
- **The waterline** (`water-graze-north`, debug view, HEAD against R9b; the water animates in real time, so the pair
  differs everywhere): the black ellipses along the far waterline are gone; near-black pixels (below 6) in the lower
  part of the picture 4,252 → 1,411, the rest along the reflection of a dark pillar standing in the water. In the
  normal view the water's texture dominates. Panes (`reflect` 1, a lookup at 64 units): `pane-graze-near` 1,351
  pixels by more than 8, 1 by more than 24; `glass-pane` 83.
- **Panes:** at `two-panes` HEAD and R9b give the picture to the pane in view (179 pixels differ, the HUD clock): since
  R8b's frustum test this view does not show a hidden pane winning, and nothing changed there.
- **The developer's spots** (run 5, HEAD against R9b): the window spot differs only by the spinning power-up (21
  pixels right of it, 47 in the left window beside it); the light-grid spot is identical. All four of the developer's
  items are older than R9b (Phase R9b2).
- **Tests:** see Testing's R9b entry. `npm test` 3816/3816, `npm run typecheck` clean, ESLint clean on every changed
  file.
- **Verification (GPU):** five runs, one at a time, every browser checked gone by exact PID, no build or test next to
  one: R9a's shots again with the picture (open question 12), CPU profiles at the water and the panes before and after,
  shots of the water, the panes and the spawn, the hidden water, the scratch debug build of the queries, the
  developer's two spots. **Not seen:** the queries' latency in a real browser with vsync (expected a few frames, not 25
  to 31); anything in motion; an opaque mirror with the key (no map has one).
- **Docs:** `docs/reflections.md` ("Hidden planes", the waterline in "The lookup", the cost of a plane, the known limits,
  the code list), `docs/frame-profiling.md` (`planar occlusion`), `docs/shader-chunks.md` (`planar-reflection.glsl`'s
  lookup, `view-projection.glsl`'s users). `README.md` unchanged.
- **Left open:**
  1. **`FrameUniforms.Upload` writes ~30 uniforms to all ~41 programs**, 0.28 to 0.38 ms per mirrored view and as much
     in every frame's `SetupGL`. A lazy upload (a program takes the frame's values when it is next used) would save
     most of it everywhere; a renderer-wide change touching `GL.UseProgram`, not R9b's.
  2. **The queries' latency in a real browser** is not measured: a plane coming into view shows its probe until the
     answer to a query drawn after it did arrives (25 to 31 frames headless). R9b2's fade would soften the switch; the
     developer's look decides whether it needs more.
  3. A world batch's box spans all its faces on the plane in its leafs (hw_e1m2's water at z 148: 20 boxes); where a
     box reaches past a wall that hides the faces themselves, the plane stays in view. Not seen.
  4. The rest of the visibility: `MarkRevealed` 0.12 to 0.56 ms; the PVS union per plane is not cached (0.01 to
     0.16 ms).
  5. R9a "Left open" 2 (the refraction copies under MSAA) untouched.
  6. Scratch builds, trees, scripts and shots in `/home/cr/.cache/claude-scratch/r9b/` (`sheets/` for the pairs).

### What actually shipped in Phase R9b2 (2026-12-16)

- **Shipped, committed on `reflections`** with the developer's go:
  - **Item 1, the sky in the probes** (open question 8, moved from R9c: "R9b2's forks" 1). `R.RenderProbeScene`
    (used by `EnvProbeBaker`) drew the sky with `depthMask(false)`: the sky renderers draw the sky's surfaces into the
    depth only and then the dome where they wrote one (`Sky.ts`, `depthFunc(GREATER)`), so in a bake the dome never
    drew and every probe was black where the sky is. Now the bake draws the sky as the frame does (its surfaces write
    their depth, which also hides the world behind them), then clears the alpha alone to −1 (`PROBE_FAR_MARK`; a
    clear obeys the color mask), then draws the world and the entities over it. `envprobe-compose.frag` gives a texel
    whose alpha is still negative (the sky at any depth, the void) the infinite distance, where the depth of a sky
    surface would have given its wall's. An LDR bake clamps the mark to 0 and keeps no distances anyway.
  - **Item 2, the distance** (`r_planar_reflections_distance`, archived, 1024; 0 = no limit; "R9b2's forks" 3).
    Per fragment: `samplePlanarReflection` multiplies the picture's alpha by `1 − smoothstep(start, end, distance from
    the eye)`, `uPlanarReflectionFade` = (0.75 × distance, distance) (`PlanarReflections.FadeRange`; 1e6/2e6 for 0).
    Per plane: `GatherCandidates(surfaces, eye, maxDistance)` leaves out a surface whose box's nearest point is beyond
    the fade's end (no area, leafs, box or reflectance from it) and a plane all of whose surfaces are, and gives each
    candidate `farthest`, the farthest box corner of any of its surfaces, far ones included.
  - **Item 3, the fades and the crossfade** ("R9b2's forks" 4). `PlanarFade` (candidate, weight, chosen) replaces the
    list of planes with a picture; `PlanarReflections.AdvanceFades(fades, chosen, inView, seconds, limit)` moves them
    on each frame: a chosen plane fades in over `PLANAR_FADE_SECONDS` (0.3), one no longer chosen fades out over as
    long while it is still in view (not hidden, in the frustum, nearer than the distance) and keeps its picture
    meanwhile, one that left the view goes at once; at most `budget + 1` (the chosen first, then the brightest fading).
    The step is `Host.realtime`'s, at most 0.1 s, none the first frame. `SelectPlanes` takes `isHeld`: a plane chosen
    last frame scores `PLANAR_HOLD_ADVANTAGE` (1.5) times its area × reflectance. `Render` draws a picture per fade;
    `bind` sets `uPlanarReflection` to the fade's weight (was 1 or 0) and `uPlanarReflectionFade`.
  - **The screen march under a fading or far picture.** `PlanarReflections.hasPicture` became `pictureCovers` (true
    only once the picture has faded in and the candidate's `farthest` is within the fade's start; the rule in the pure
    `PlanarReflections.Covers`), used by `TransparentPass.MayMarchScreen` and `BrushModelRenderer.entityMarchesScreen`
    (`#chainPictureCovers`). In the shaders the screen refines the probe's share: `shadeBrushSurface`'s `reflection`
    output is `vec4(probe, 1) × weight × (1 − planar.a)` (was the whole probe reflection, zeroed under any picture),
    the color keeps `mix(probe, picture, planar.a)`; `turbulent.frag` marches with `fresnel × (1 − planar.a)` (was 0
    under any picture) and puts the picture over the probe and the screen; `brush-refract.frag` unchanged (it swaps
    what `shadeBrushSurface` hands it). The special case "without a probe, the weight × planar.a" in
    `shadeBrushSurface` is gone: without a probe its share is black, as on a surface without a picture.
  - **Item 4: no code** ("R9b2's forks" 2; open question 13, for R9c).
- **The causes (GPU run 1, HEAD, paused, 1280 × 720, MSAA 4; `scripts/investigate.mjs` in the scratch folder):**
  - **Item 1.** The left window is `*31`'s pane A (plane x 252 facing +x, its faces in leaf 1845, probes [51 7 57 61 8]
    fallback 9). It did take its probe: in its region (x 280 to 460, y 200 to 410) `r_planar_reflections 0` and
    `r_ssr 0` change nothing (no picture; its rays go east, behind the camera), `r_envprobe 0` 67.3 → 65.3 (the probe
    added about 2 levels), `r_envprobe_occlusion 0` 67.3 → 72.1 (occlusion took two thirds of it), and its mirror
    image (`r_envprobe_debug 1`) is a dark room, mean 48.8. Probe #7 (560 −1936 120, a covered room 850 units south,
    whose grown box is the smallest holding the courtyard) takes all the weight there, and no probe had the sky.
  - **Item 4.** The light grid is right: all eight corners at both spots are style 0 at 255 255 255 (offline,
    `scripts/grid-points.mts`, reading the BSPX lump with `Lightgrid.parse`). `r_envprobe_ambient 0` takes the blue off
    the axe and most of it off the quad. The blue is the probes' ambient cube as a color ratio: #7's at the window
    (−z 0.00 0.00 0.54, −x 0.21 0.17 0.39), and at −138.4 −1266.4 (leaf 1972, an empty list) the blind fallback #46
    (−360 −876 37), blue on every face (−z 0.20 0.20 0.56); its mirror image is a blue-lit room.
- **Deviations:**
  1. Item 1's fix is the sky, not the fallback (the fallback worked); the developer moved open question 8 here.
     Specular occlusion on surfaces with the `reflect` key is unchanged (offered, not chosen).
  2. The per-plane distance uses the surfaces' boxes and the eye's distance, not the BSP: a level of detail the
     developer asked for, on the boxes the occlusion queries already draw, not a spatial query of the map.
  3. The limit is the budget plus one (the decision's "one mirrored view over the budget"), not one fade per chosen
     plane: when two planes fade out at once, the fainter goes at once.
  4. `r_planar_reflections 0`, `r_envprobe 0`, no world: every fade goes at once.
- **Tests:** see Testing's R9b2 entry. `npm test` 3824/3824, `npm run typecheck` clean, ESLint clean on every changed
  file; glslang compiles and links every program (`shader-library.test.ts`, `shader-programs.test.ts`).
- **Verification (GPU):** three runs, one at a time, every browser checked gone by exact PID, no build or test next to
  one (a fourth start stopped at its setup: the key binds went through `applySetting`, no shot taken). Paused,
  1280 × 720, MSAA 4.
  - **Item 1** (run 2, HEAD with the sky fix against run 1's HEAD; left window region): 67.3 → 90.8; `r_envprobe 0`
    stays 65.3, so the probe now adds 25 levels where it added 2; `r_envprobe_occlusion 0` 72.1 → 107.9; its mirror
    image (`r_envprobe_debug 1`) 48.8 → 142.4, the sky white over the walls. The right windows (with the picture)
    137.7 → 134.4. The courtyard probes' ambient cubes have the sky now (#8 +z 0.00 → 1.52 1.51 1.67, #51, #57, #61
    alike); #7's is unchanged (a covered room).
  - **Item 2** (run 3, the R9b2 build; `r_planar_reflections_distance` 0, 1024, 512, 256): at the window spot the
    right windows in the normal view differ from no limit by 127 pixels (more than 8) at 1024, 10,555 at 512 and
    94,338 at 256 (mean 125.1 → 115.3, the probe instead); the debug view shows the picture going black from the far
    end of the upper window in, the near lower window keeping it at 256. hw_e1m2's water (`water-north`,
    `water-east`, from R9b's views): the debug view darkens the far water at 512 and shows a black band along the far
    waterline at 256; the water's own texture dominates the normal view (it animates, so no pixel counts). R9b2 at
    its defaults against run 2 over the right windows: 30 pixels by more than 24, the left window identical.
  - **Item 3** (run 3, debug view, a key bound to `r_planar_reflections 2` and one to `1`, the shots 0.55 to 0.65 s
    apart): raising the budget gives the left window a picture; the first shot, 654 ms after the key, has it partly
    faded in (region mean 68.9: the debug view shows the picture times its weight), the next at full (96.3; 90.8
    before, the glass without a picture). Lowering it back, the shot 663 ms after the key still has the left window's
    picture, dimmer (91.0), and the next the glass without one: the plane that lost its picture in view kept it while
    it faded. The right windows kept theirs throughout (144 to 149). The headless frames are slow while shots are
    taken, and a frame moves a fade by at most 0.1 s, so a fade spans several shots' time there.
  - **Not seen:** anything in motion (a swap between two planes while turning, the holder's advantage at work, the
    switch at the distance as the eye walks), and a real browser's frame rate, where a fade takes its 0.3 s; the
    developer's look decides whether 0.3 s and 1.5 are right.
  - **The developer's smoke test** (2026-12-16, in their browser, after the GPU runs): "I like it a lot so far".
- **Docs:** `docs/reflections.md` (a bake draws the sky with its depth, its known limit removed; the layering of the
  picture, the probe's share and the screen; "The distance", "Fades", the holder's advantage, the cost of a fade, the
  cvar table, the "Without a probe" line of the screen-space section), `docs/shader-chunks.md`. `README.md` unchanged.
- **Left open:**
  1. **Item 4 is R9c's**: models take the ambient cube of a probe from another place (open question 13; R9c's probe
     choice, open questions 5 and 7).
  2. **The probe at the left window is still #7**, a covered room 850 units south (open question 7): with the sky in
     it the window brightens, but it reflects that room, not the courtyard. R9c's probe choice.
  3. An LDR bake (`RGBA8`) clamps the far mark to 0 and keeps no distances: unchanged, as before.
  4. The fade constants (0.3 s, 1.5, the last quarter of the distance) are first guesses, not tuned in motion.
  5. R9b "Left open" 2 (the occlusion answers' latency): a plane that comes into view now fades its picture in, which
     softens the switch; not seen in a real browser.
  6. Scratch builds (`dist-head`, `dist-sky`, `dist-r9b2`), scripts (`scripts/investigate.mjs`, `fade.mjs`,
     `grid-points.mts`, `leaf-probes.mts`) and shots (`investigate-head/`, `investigate-sky/`, `fade/`, the
     `compare-*.png` sheets) in `/home/cr/.cache/claude-scratch/r9b2/`.

### What actually shipped in Phase R9c (2026-12-16)

- **Shipped, committed on `reflections`** with the developer's go (2026-12-16), after their look (decisions "The
  developer's look at R9c"):
  - **Glass behind glass** (decisions "The developer's item for R9c", "R9c's forks" 1). `TransparentPass`:
    `PlanItemRects` (the screen rectangle of each refracting item) and `PlanSceneCopies` give an item a new copy of the
    scene when its rectangle overlaps one drawn earlier with the current copy; `SharesCopy` says when two may share it:
    coplanar world batches (the same `Plane`), rectangles that do not overlap (touching ones count as apart), and items
    each of which lies wholly behind the other's plane (`#liesBehind`: the farthest corner of its faces' box at most
    `PLANE_SIDE_EPSILON`, 0.5, in front). A new kind, `TransparentKind.EntityGlass` ('entity glass'), is a brush
    entity's refracting glass on one plane, sorted by distance with the other items: `BrushModelRenderer`'s
    `collectEntityGlassPlanes` (an `EntityGlassPlane` per plane of a refracting material: its chains, the placed
    `worldPlane`, the box of its faces, its own distance; back-facing and edge-on planes left out),
    `refractionOfEntityGlassPlane`, `entityGlassPlaneMarchesScreen` (by the plane's own picture),
    `getEntityGlassPlaneScreenBounds` and `renderEntityGlassPlane`. The entity's own item draws the rest
    (`#hasTransparentSurfaces`, `#isPlaneGlass`); a chain binds its plane's picture only where its material reflects one
    (`#reflectsPicture`, part of the chain-plane key).
  - **`r_envprobe_strength` over the whole reflection** ("R9c's forks" 2; R8 deviation 5, R6 "Left open" 6).
    `EnvProbes.bind` writes the strength always (without a usable probe it sets debug 0 and returns). `shadeBrushSurface`
    (`brush-shading.glsl`): the probe's share is `(1 − planar.a) × hasEnvProbe()`, the strength stays in
    `reflectionWeight`, which now weighs the picture too, and the `reflection` output (the screen pass's weight) is the
    probe's share alone, so 0 without a probe. `turbulent.frag`: the Fresnel term × the strength (picture, probe and
    march alike).
  - **128 probes** ("R9c's forks" 3; open questions 5 and 13): `r_envprobe_max` '128';
    `scripts/measure-probe-influence.mts` defaults to it.
  - **Far glass's march fades with its refraction** ("R9c's forks" 4; open question 9): `brush-refract.frag` takes
    `uRefractionFade` (`#setGlassDrawUniforms`, `BrushModelRenderer.RefractionFade`): the swap is
    `screen.a × uRefractionFade × (screen × reflection.a − reflection)`, the march's weight `reflection.a`.
  - **The planar picture's level 1 weighted by brightness** (decisions "R9's scope" 4). `planar-compose.frag` reads by
    `texelFetch`; `uHalve` 1 composes a 2 × 2 block (clamped at the last texel), each texel weighted by drawn ÷
    (1 + luma), the share the mean of drawn. `PlanarReflections.#composeLevel` draws it into level 1 through a colorless
    target (`planar-picture-level`, freed with the others), then `generateMipmaps(0, 1)` fills the levels above from it.
    `RenderTarget`: a mipmapped slot gets every level allocated at its size, `openMipLevels` makes a level above 0
    attachable (MAX_LEVEL), `generateMipmaps(index, baseLevel)` starts at a level. `planar-compose.vert` lost
    `vTexCoord`. **The default stays 0** (decisions "R9c, settled along the way" 1).
  - **`GLRenderTexture.bindForUpdate`** (decisions "R9c, settled along the way" 4), used by `RenderTarget` wherever it
    changes a texture.
- **Deviations:**
  1. **Fork 1 as first built made far more copies** (GPU run 1: 16, 11 and 15 a frame at hw_doom's three views; HEAD 2
     at the two it was counted at): every face of a window overlapped the next. Back-facing entity planes are no items, and items
     that lie behind each other's plane share (decisions "R9c, settled along the way" 2): 3, 2 and 3 after.
  2. A model without a draw chain is no transparent item ("settled along the way" 3); `transparent-collect.test.ts`'s
     fixtures got a chain.
  3. `bindForUpdate` fixes a bug no one had reported, in `RenderTarget` only; its other places are left (`GLTexture.upload`,
     `_setTextureMode`, SSR's `#buildPyramid`).
  4. The docs got the "Tuning reflections" section in `docs/qsmat-format.md` the Documentation entry named for R9.
- **Tests:** see Testing's R9c entry. `npm test` 3841/3841, `npm run typecheck` clean, ESLint clean on every changed
  file; glslang compiles and links every program. The bind-cache test fails on HEAD (checked in a worktree).
- **Offline (`scripts/measure-probe-influence.mts` on hw_doom):** 64 probes: 809 empty lists, 34 cut, the fallback on
  24.4% of the face area, 1.6% where it can switch; 128: 373, 68, 14.7%, 0.9%. A cell around each probe (its box ∩
  origin ± cell, scratch `cell-influence.mts`) did worse: at 64, cells of 256, 320 and 384 give 54.4% (6.3%
  switching), 46.7% and 40.5%; at 128, 256 and 320 give 29.9% (3.2%) and 23.2% (2.4%). Open question 7 is a follow-up
  plan.
- **Verification (GPU):** headless Chromium on the real GPU, one run at a time, every browser checked gone by exact PID,
  no build or test next to one; HEAD (9bf4ec94, a worktree) against R9c, both built for hellwave. Stills paused at
  1280 × 720, MSAA 4.
  - **Glass behind glass** (hw_doom, eye 180 −960 110, angles −2.1 −63.4 0: `*31`'s far window, x 416 to 576 at
    y ≈ −1600, seen through pane A at x 244 to 252): in the far window's region (590 340 to 670 385) R9c against its
    own `r_refraction 0` differs by more than 8 in 23 of 3600 pixels, so the far window is drawn; HEAD against its
    `r_refraction 0` in 1289 (mean 78.3 → 83.0), the far window missing. Copies a frame: HEAD 2, R9c 3.
  - **Probes** (open question 13): 64 → 128 on hw_doom (hw_e1m2 81). The corridor spot (−138.4 −1266.4 88.4): HEAD an
    empty list and the fallback #46, blue on every face (−z 0.20 0.20 0.56); R9c lists #71 (−196 −1279 136), warm
    (−z 0.46 0.35 0.22). The window spot: HEAD [51 7 57 61 8] fallback 9, R9c [7 72] fallback 9; the axe's handle mean
    rgb 109 81 96 (purple) → 126 97 87 (warm).
  - **Water** (hw_e1m2's views): no copy in R9c.
  - **The blur in motion** (`scripts/motion-blur.mjs` in the scratch folder: a paused strafe at 1 unit a frame,
    960 × 600 read at half size, 96 frame triples, the flicker metric of R0 per cell; masks: where planar pictures show,
    where the blur changes the still): blur 1 minus blur 0 at the window path, HEAD planar mask −3.514, blur mask
    −0.411; R9c −0.790, −0.503. At the water path, HEAD −0.130, −0.128; R9c −0.287, −0.079. The blur adds no flicker
    in either build, so the developer's flicker did not show and the level cannot be shown to cure it.
  - **One HEAD run stopped** on its switch to hw_e1m2 (a main-loop crash, then `GL.Shutdown` and a null
    `deleteFramebuffer`); the first error was not captured. R9c made the same switch every time; the script now
    captures crash lines.
  - **Not seen:** glass behind glass and the march's fade in motion, the blur in a real browser at its frame rate.
- **Docs:** as Documentation's R9 entry ("Done in R9c").
- **Left open:**
  1. **The blur's default stays 0** (the developer's look, decisions "The developer's look at R9c" 1): a strong
     flicker walking toward a hw_doom window (origin 610 −670.6 24, yaw 269.9), with the blur and, less, without it.
     Its cause is not looked at.
  2. **The developer's config**: set to `r_envprobe_max 128` (2026-12-16). With it, models are still lit in a wrong
     color at three hw_doom spots, and the developer suggests the probe's cubemap on models (decisions "The
     developer's look at R9c" 2).
  3. **Open question 7** (the first box that holds a leaf takes it): a follow-up plan after the PR.
  4. HEAD's one crash on a map switch, cause not captured (R9c did not crash).
  5. Copies were counted at three hw_doom views and hw_e1m2's water only: wherever panes overlap on screen, the nearer
     one costs a copy of its rectangle (the price fork 1 chose).
  6. R2's open question 6 is still open.
  7. Scratch builds (`dist-head`, `dist-r9c`), scripts and shots in `/home/cr/.cache/claude-scratch/r9c/`.

### Phase R9e, step 1: what a model takes (measured 2026-12-16, no change)

HEAD (1703525b) built for hellwave; GPU run 1 at the five spots (`spots.mjs`), GPU run 2 dumps every probe's cube
(`dump-cubes.mjs`; hw_doom 128, hw_e1m2 81, the same origins as the offline placement), then offline
(`spots.mts`, `model-light.mts`, a copy of `EnvProbePlacement` with the list cut removed). One run at a time, every
browser checked gone by exact PID. Scripts, logs, cubes and shots in `/home/cr/.cache/claude-scratch/r9e/`.
- **The grid is neutral at all five spots** (offline, lightstyles at `m`: A 203 204 199, B 130 129 122, C 169 171 163,
  the corridor and the window 264 263 263); the axe's `uAmbientLight` on the GPU is 0.95 to 1.0 per channel. hw_doom
  is lit with `bounce 1` and surface lights for its lamp textures, `*slime0`, `EXITSIGN` and others
  (`hw_doom-light.log`): the grid already holds the colored light of the slime and the lamps, and one bounce.
- **The probes at A, B and C sit in the slime trench beside the walkway** (#75 at −360 −1727 16, #81 at z −72, #88 at
  z −20; the walkway's floor is at z ≈ 1), their cubes green (#75's mean 0.02 0.08 0.02, #88's 0.03 0.17 0.02), their
  boxes from z −129 up to the walkway's ceiling (273), so they hold the walkway. A's eye: #75 0.93 (+ #81 0.07),
  neither sees the point; B: the list is `[75]`, cut there because #75's box holds the leaf, #75 cannot see the point,
  #77 (94 units, warm, mean 0.26 0.24 0.20) can; C's eye: #88 0.55 (cannot see it), #1 0.38. The corridor takes #71,
  the window #7 0.48 (cannot see it) and #72 0.52.
- **The ratio** (`envProbeAmbientRatio`) divides the cube's color by its *luminance* average, so the probe's chroma
  lands whole on the grid's brightness: at B the axe's ambient is 0.21 1.13 0.14 on +x, the worst axis 10.7× more green
  than the grid. Shots (`sheet-ABC.png`): the axe handle at B and the biosuit at C bright green with
  `r_envprobe_ambient 1`, their own colors at 0 and with `r_envprobe 0`.
- **Cause: both, and the ratio more than the probe.** At the three spots the probe the leaf takes is the larger part
  (the worst tint 9.8, 9.7, 7.0 with it; 2.0, 1.5, 1.8 with the nearest probe that sees the point, ratio unchanged).
  Over the whole map it is the ratio: on 5369 points 24 units above hw_doom's floors (every 32 units), 21.7% are tinted
  more than 2× against the grid with the leaf's probes and still 19.6% with the nearest probe that sees each point
  (p95 7.3 and 12.8); hw_e1m2 99% (median 2.77), whatever the probe. A probe from a colored room colors a model on top
  of a grid that already has that color.
- **Model light, measured (tint: the worst over the six axes of max/min of the color over the grid's, per channel):**

  | Mode | hw_doom >2 / >4 / p95 | hw_e1m2 >2 / p95 | Ambient brightness / the grid's |
  |---|---|---|---|
  | ratio as now (rgb over luminance) | 21.7% / 9.1% / 7.28 | 99.3% / 4.63 | as the grid |
  | brightness only (luminance over luminance) | 0 / 0 / 1.00 | 0 / 1.00 | as the grid |
  | per channel (each channel over its own average) | 8.9% / 2.4% / 3.02 | 0 / 1.56 | as the grid |
  | the cube added on top of the grid | 0.4% / 0 / 1.31 | 0 / 1.16 | hw_doom median 1.27, p90 1.85, p99 2.60; hw_e1m2 1.09 / 1.17 / 1.27 |

- **Probe choice, measured (hw_doom / hw_e1m2):** the strongest probe cannot see the point at 26.2% / 18.0% of the
  points with the leaf's lists; 13.2% / 12.2% with the same lists weighed per pixel by influence × 1/distance² instead
  of the first box taking all (no traces); 0% with the nearest 1 or 3 probes that see the point (3 weighed by
  1/distance²; 2.8% / 3.8% of the points see none; 40 to 50 traces a point uncached, 5 to 6 for the nearest one).
  Neighbors 32 units apart whose ambient (brightness only) jumps by more than half the grid's: 3.5% / 1.0% now, 1.6% /
  0.3% per pixel by distance, 1.2% / 0.7% nearest 3, 4.8% / 2.8% nearest 1. The per-pixel weighting does not fix B (its
  list is cut to `[75]`); without the cut and ranked by distance it does (#77 0.46, #75 0.31), but 826 of hw_doom's
  leafs then have more than 8 candidates (68 now), so leafs that share a face disagree.
- **Found on the way (corrected while building):** run 1 printed a solid leaf for items whose origin lies on the floor
  plane. For the brush-model items (`b_batt1.bsp` at z 0) that was the script's mistake: they take the leaf at the
  middle of their bounds (`EnvProbes.leafOfBrushEntity`). An alias item can be in one (`g_shot.mdl` at −1064 −360 144,
  leaf 0), and got no probe (`EnvProbes.bindEntity` took the leaf of the lighting point).

### What actually shipped in Phase R9e (2026-12-16)

- **Shipped, committed on `reflections` (5a9455a2) and pushed** with the developer's go, as decided ("R9e's forks"):
  - **Brightness only from the ambient cube.** `envProbeAmbientRatio` (`envprobe.glsl`) returns a float: the luminance
    of the cube along the normal over the luminance of its average, at most `AMBIENT_MAX_RATIO`; `entity-lighting.glsl`
    scales `uAmbientLight` by it. The color of a model's light is the grid's. `r_envprobe_ambient`'s description says so.
  - **A model's probes: the 3 nearest that see its lighting point.** `EnvProbePlacement.NearestVisible` (nearest first;
    a probe whose leaf's PVS does not hold the point's leaf costs no trace; at most 16 traces; weights ∝
    1/max(distance, 16)², normalized), `ENTITY_PROBE_COUNT` 3. `EnvProbeEntityChoices` (new, built per map by
    `EnvProbes.NewMap` over a `BrushEnvProbeWorld` of its own, dropped by `Clear`): keeps a choice per entity until it
    moves 8 units (`ENTITY_PROBE_MOVE`), lifts a lighting point in a solid leaf by 16 (`ENTITY_PROBE_LIFT`), gives the
    leaf's fallback where no probe sees the point. `EnvProbes.bindEntity` binds the list (fallback −1 when found),
    `uEntityProbeWeights` (a `vec4`, listed for the alias, mesh, player and skeletal programs), the glints of those
    probes. `entity-lighting.glsl`'s `entityProbeBlend` reads the weights for the list's usable entries (a probe not
    baked yet is −1), renormalized, the fallback taking it all when none is usable; no influence boxes on models.
- **Deviations:**
  1. **Fork 2 as first chosen ("Both") was cut back to models only before building** (decisions "R9e's forks" 3): the
     surface weighting as measured was not seam-safe.
  2. **Step 1's "items in a solid leaf" was half wrong** (step 1's log, corrected): brush-model items take the middle
     of their bounds; only alias items needed the lift.
  3. The entity cache became a class of its own (`EnvProbeEntityChoices`) instead of state in `EnvProbes`, to be
     tested without GL; a new map gets a new one, so no generation check is needed.
- **Offline (the real `NearestVisible`, hw_doom / hw_e1m2 floor points):** the trace cap 16 finds 3 probes at 60.8% /
  56.8% of the points (67.6% / 56.8% without a cap), none at 3.0% / 3.8%; 9.8 / 5.8 traces and about 80 / 43 µs a choice
  (`cap.mts`). Without the PVS test the nearest 3 cost 50.6 / 39.9 traces.
- **Verification (GPU):** headless Chromium on the real GPU, HEAD (1703525b) then R9e, one run each, every browser
  checked gone by exact PID, no build, watch or test next to them (the developer stopped their `npm run dev` first).
  Stills paused at 1280 × 720, MSAA 4; the binds of every model recorded by wrapping `EnvProbes.bindEntity` and
  `EnvProbes.bind` in the page (`spots.mjs`, `views-verify.json`).
  - **What the axe binds:** A HEAD `[112 82 81 75 92 76 74 93]` (#75 0.93, #81 0.07, neither sees the point) → R9e
    `[5 2 77]` (0.55 0.28 0.17); B `[75]` → `[77 76 5]` (0.74 0.14 0.12); C `[88 83 108 1]` (#88 0.55 blind) →
    `[89 4 116]` (0.59 0.23 0.18); the corridor `[71]` both; the window `[7 72]` (#7 0.48 blind) → `[9 8 13]`. The
    biosuit at C `[88 83]` → `[85 94 4]`, the power-up at the window `[7 72]` → `[9 8 72]`. The ratio is neutral in
    every direction in R9e; the shaping stays (B: +z 1.51, −z 0.71; the window: +z 1.99, −z 0.39).
  - **The pixels:** HEAD against R9e differs by more than 8 on 5.4 to 8.2% of the y180 views (the axe is in them), 0 to
    0.14% of the y0 views (it is not); with `r_envprobe_ambient 0` or `r_envprobe 0` the two builds differ by at most
    0.38% (what moves on its own), except the window y180 (1.9% either way: a monster moved). The axe handle's mean
    color (the pixels HEAD's ratio changes): A 40 102 22 → 107 90 70, B 104 136 61 → 155 127 98, C 87 132 52 → 137 117 89
    (without probes 102 86 67, 158 130 100, 139 120 92); the window 116 92 99 (purple) → 115 97 88; the corridor
    106 81 54 → 100 81 66. The biosuit at C: its greenest 200 pixels 72 153 31 → 62 84 33 (without probes 69 90 37).
    Sheets: `sheet-verify.png` (HEAD | R9e | R9e without probes, the four y180 views), `suit-C.png`.
  - **Water** (hw_e1m2, `water-east` and `water-north`): 0.12% and 0.13% of the pixels differ, models only.
  - **Not seen:** models moving (the choice is kept for 8 units, then made again: a probe that comes into or goes out
    of sight changes their shape and reflection in one step), a real browser at its frame rate.
- **Tests:** see Testing's R9e entry. `npm test` 3852/3852, `npm run typecheck` clean, ESLint clean on every changed
  file; glslang compiles and links every program.
- **Docs:** as Documentation's R9 entry ("Done in R9e").
- **Left open:**
  1. **Open question 7 for surfaces' reflections** (decisions "R9e's forks" 3).
  2. A model's probes change in one step when one comes into or goes out of sight (measured offline: 1.2% of
     neighboring points 32 apart jump by more than half the grid's ambient on hw_doom, 3.5% before); not smoothed over
     time.
  3. The light of a model next to a colored glow takes no color from the probe; it has the grid's, which is what the
     light compiler made of the surface lights there.
  4. Scratch builds (`dist-head`, `dist-r9e`), scripts, cubes, logs and shots in `/home/cr/.cache/claude-scratch/r9e/`.

### Phase R9d, step 1: the reflected player's weapon (2026-12-18)

- **The cause, confirmed on the GPU before any change** (HEAD 3a52ce7f built for hellwave; hw_doom, the eye at
  300 −1000 70, yaw 180, head-on to pane A at `glass-pane`; `R.RenderMirroredScene` wrapped in the page,
  `weapon.mjs`): in first person every mirrored view got the body (`#1 progs/player.iqm`) and not the axe hanging on
  it (`#149 progs/p_axe.iqm` on `#1`), and the view staged neither; in the chase view the view and every mirrored view
  got both. As the decision guessed: `#emitEntities` skipped the view entity before `#stageOrDefer`, so the body never
  got the pass's `emitSerial` and `#emitAttachedEntities` kept out everything hanging on it.
- **Shipped, committed on `reflections`** (the developer's standing go for R9d: commit each verified step):
  - `ClientEntities`: in first person the body is placed without being staged (`#hideBody`: this pass's
    `emitSerial`, first entry of `#hiddenBodyEntities`), so the attachment rounds resolve what hangs on it at any
    depth, parents first; a resolved entity whose chain passes through the hidden body (`hangsOn`, not the chain's
    root: a body that rides on something keeps its weapon out of the view) goes to that list instead of the view
    (`#stageAttached`). `getHiddenBodyEntities()`: the body, then what hangs on it, placed by the last `emit()`;
    empty in the chase view and when the body is not drawn. `emitSerial`'s JSDoc says "placed", not "on screen".
  - `PlanarReflections.#collectEntities` appends `getHiddenBodyEntities()` to the view's entities; its own copy of the
    body's checks (free, model, `updatecount`, `EF_NODRAW`, the chase view) is gone, `emit()` already made them.
- **The body's own handler still does not run in first person** (looked at, as the phase asked; not changed): id1's
  `PlayerClientEdictHandler.emit` bends the spine with the look pitch, lights the quad and pentagram glow and the
  muzzle flash's light, and hellwave's adds a flash sprite on the held gun. Running it in first person would bend the
  reflected body with the look pitch (now it tilts whole by a third of the pitch, as an alias model) and show the flash
  sprite in a mirror, but also add a second muzzle-flash light beside id1's first-person one (20 units ahead of the eye)
  and a quad glow the first-person view has not had: a change of what a player sees beyond this bug, so for the
  developer to decide (R9d's "Left open").
- **Tests:** `entity-attachments.test.ts`, "the player's own body" (replaces "hides a child of the view entity in first
  person and draws it with the chase camera"): in first person the view gets neither body nor weapon nor the flash on
  the weapon, the hidden list holds all three resolved (the flash allocated first); in the chase view the view holds
  all three and the hidden list nothing; a body with `EF_NODRAW`, and the chase view after first person, give nothing;
  the weapon of a body that rides on a drawn entity stays out of the view. Each fails with its rule broken (in a
  worktree): `#hideBody` left out (3 fail), the chain's root instead of `hangsOn` (1), the list not cleared (1),
  attached entities always staged (3), the body hidden in the chase view too (2). `npm test` 3855/3855 (one earlier run
  had `navigation.test.ts` leak a timer after a test ended under load; it passes alone, twice, and in the rerun),
  `npm run typecheck` clean, ESLint clean on every changed file.
- **Verification (GPU):** the same view, HEAD then the fix, one run at a time, every browser checked gone by exact PID
  (a dedicated server of the Dec 11 build on port 3000 serves the game files only; started for R9d's runs, to be
  stopped by its PID at their end). First person: every mirrored view gets `#1` and `#149`, the view stages neither; chase view: unchanged
  (both, in the view and the mirrors). Stills without the view model (`r_drawviewmodel 0`, paused): HEAD against the
  fix differs by more than 8 on 913 pixels, mostly where the reflected axe now is (its red head beside the reflected
  body); two captures of one build 1.5 s apart differ on 255 (HEAD) and 265 (fix). Scripts, builds and shots
  (`weapon-sheet-noviewmodel.png`) in `/home/cr/.cache/claude-scratch/r9d/`.
- **Docs:** `docs/reflections.md` (the mirrored view draws the body with what hangs on it), `docs/skeletal-models.md`
  and `docs/client-entities.md` (an attachment of the view entity is hidden in first person, a mirror still shows it).
- **Found on the way, not changed:** `ClientEntities.emit` stages temp entities after the attachment rounds, so a temp
  entity given a parent (`AllocTempEntity`, then `setAttachment`) would be dropped silently. Nothing does that today.

### Phase R9d, step 2: the flicker walking toward a window (measured 2026-12-18, stopped at a fork)

HEAD 31d86804 (step 1; nothing of the flicker's code changed since R9e) built for hellwave; the GPU runs one at a time,
every browser checked gone by exact PID, a dedicated server (the Dec 11 build, files only) started for them and stopped
by its PID at the end. `motion-walk.mjs` is R9c's `motion-blur.mjs` with the settings below, the planes that get a
mirrored view recorded per frame (`Camera.BeginMirror` wrapped), every frame dumped for per-pixel maps
(`flickermap.py`), and variants that change `DEV_GLASS`'s `reflect` in the page's memory only. 960 × 600, MSAA 4, read
at full size, paused with the clock pinned. Scripts, frames and sheets in `/home/cr/.cache/claude-scratch/r9d/`.

- **The window.** A first walk straight on from the developer's spot (the eye 610 −670.6 46, yaw 269.9) to y −1450 at
  4 units a frame showed the window is `*39`'s pane at y −852 (two `DEV_GLASS` panes, z 16 to 56 and 96 to 136, back
  faces at −860), 180 units ahead, not `*31`'s far window; its worst frames were the camera crossing that pane. The
  measured walk (`path-walk-near.json`) goes from the spot to y −836 (16 units before the pane, where the player's box
  stops) at 1 unit a frame: 167 frames. Every frame has one mirrored view, `*39`'s front plane (a second entry for the
  same plane every 21 frames is the script's batch boundary).
- **The layers (planar mask: where the picture changes the still, 26% of the screen; the mean second difference
  there):** planar off 3.35, blur 0 4.33, blur 1 3.66; the debug view (the picture alone) 4.90, with the blur 3.92.
  The picture adds the flicker; per pixel (blur 0 against planar off) 7261 pixels more than 5 levels, all over the
  pane, in fine wavy stripes; with the blur 25. Repeated in three runs to within 0.03.
- **The cause, by variants of one run each (planar mask; the excess over planar off):**

  | Variant | blur 0 | blur 1 |
  |---|---|---|
  | as the developer has it (`reflect` 1.0) | 4.33 (+0.98) | 3.65 (+0.31) |
  | `reflect` 0.5 (in memory) | 4.01 (+0.67) | 3.53 (+0.19) |
  | `reflect` 0.25 (in memory) | 3.76 (+0.41) | 3.44 (+0.09) |
  | `reflect` 0, a flat mirror (in memory) | 3.43 (+0.08) | 3.33 (−0.02) |
  | the picture at full size (`r_refractreflect_scale 1`) | 4.60 | 3.61 |
  | the glow at 1 in the picture (`r_envprobe_emissive 1`) | 4.00 | 3.48 |

  The distortion is the cause; the lamps' brightness makes it show (the glow at 1 takes a third off), a sharper
  picture makes it worse. In the frames (`sheet-frames-100.png`, the picture alone and the scene, 4 consecutive
  frames), the wall lamps behind the camera are thin bright lines bent by the glass's normal map. At 1 unit a frame a
  line moves about a pixel a frame, smoothly; at 4 units a frame (every fourth frame, `sheet-4u.png`,
  `sheet-content-4u.png`) the lines split, appear and vanish from one frame to the next with the blur off, and swim as
  a soft glow with it on. At `reflect` 0.25 they stay nearly straight and keep their shape, with or without the blur.
- **Why a smooth normal map does this.** `DEV_GLASS` is 1 texel per unit on hw_doom; its normal map's tilt has a
  standard deviation of 0.024 and changes about 0.009 per texel. The picture is read 64 × `reflect` units along the
  tilted ray, so the lookup moves about 2 × 64 × 0.009 ≈ 1.15 units per unit of glass, about 0.6 to 0.85 of a pixel
  per pixel at 72 to 170 units, and more at its steep spots: offline (`fold.py`'s numbers, head-on), the warp folds
  (its Jacobian's determinant ≤ 0) on 18.9% of the glass at 72 units and 29.4% at 170 with `reflect` 1.0, 3.0% and
  8.3% at 0.5, 0.1% and 0.7% at 0.25. Where it folds, a bright line of the picture becomes a caustic whose place
  depends steeply on the camera. A liquid's waves (`WAVE_NORMAL_TILT`, smooth and slow) do not fold at the same 64
  units, which is where R8's "1 as R7's liquid waves" came from.
- **Tried and not kept: the lookup's footprint.** The picture read at least at the level the pixel's lookups cover
  (their screen derivatives, taken outside the reflection mask's branch; the picture's levels made with the blur off
  too), as `ssrPixelSpread` guards the screen march: planar mask 4.31 against 4.33, the frames unchanged. Folding
  bunches neighboring lookups instead of scattering them, so the footprint stays under a texel. Reverted; the patch is
  `footprint.patch` in the scratch folder.
- **The game running** (lightstyles, monsters): blur 0 4.35 and blur 1 4.20 in the planar mask, as paused; from the
  third setting on a monster woke and attacked the player, so the rest of that run does not count.
- **What the metric gets wrong here.** The second difference scores a soft glow that swims lower than a thin line that
  moves, so it says the blur helps (3.65 against 4.33) where the developer saw more flicker with it: both show the same
  caustics, the blur's as larger, softer blobs. The frames, not the numbers, say which looks worse.
- **Stopped here: a fork for the developer** (decisions "R9d's flicker: the fork", open question 14): every fix
  changes how the glass bends its reflection. Nothing of step 2 is in the tree; the blur's default stays 0.

### Phase R9d, step 2: the blur's levels made as the bloom makes its own (2026-12-18, committed)

The developer asked how the blur is made and whether it is the bloom's algorithm: it was not. The picture's level 1
was weighted by brightness (R9c), the levels above it a plain 2 × 2 box (`generateMipmap`), read at one level per
surface (2.6 at 960 × 600, about 3.6 at 1080p for `DEV_GLASS`'s roughness 0.1). A box level is the average of a block
fixed to the grid (8 × 8 at level 3), so a bright line sliding across a block's border moves its light in a step and
the blurred caustic pulses; the bloom shrinks with the 13-tap filter of Call of Duty: Advanced Warfare
(`bloom-extract.frag`), whose texels share most of their taps.

- **First built as `r_planar_reflections_blur 2`, to compare in the game.** The developer's look on the GPU: "it looks
  MUCH better". **Their decisions (2026-12-18):** (1) the 13-tap levels replace the box (one way to blur), (2) the
  blur on by default again, (3) `DEV_GLASS` at `reflect` 0.1 in their file (their edit) settles step 2's fork with
  option 1, and `docs/qsmat-format.md` says how far a detailed normal map may shift the picture, (4) committed.
- **Shipped:** every level from the one below with the 13-tap filter (`planar-downsample.frag`, its level 1 weighted
  by brightness per box as R9c's level 1 was), drawn into a scratch target at level 1's size
  (`planar-picture-downsample`) and blitted into the picture (`PlanarReflections.#downsampleLevels`).
  `r_planar_reflections_blur` defaults to 1. Gone: `#composeLevel`, `planar-compose.frag`'s `uHalve` path,
  `generateMipmaps`' base level (its only caller).
- **Two WebGL 2 traps found on the way.** (a) The picture's levels come from `texImage2D`: a probe in headless
  Chromium (SwiftShader; ANGLE's validation is the GPU's) showed a level is attached only inside the sampled range
  (`TEXTURE_BASE_LEVEL` to `TEXTURE_MAX_LEVEL`), and then a draw that samples the texture is a feedback loop
  (`INVALID_OPERATION`); the SSR depth pyramid narrows the range per level only because its texture is immutable
  (`texStorage2D`). Hence the scratch target and the blit. (b) The first build still narrowed the range to the level
  read, for each level: **ANGLE's Vulkan backend rebuilds a mutable texture's image at each change of its level
  range**, and the GPU bench measured it at +2.3 ms in the mirrored views and +3.5 to 4 ms in the scene. Reading the
  level below at its LOD with every level sampled (`uSourceLevel`) costs 0.31 to 0.33 ms a plane, the scene unchanged
  (table below). R9c's level 1 (`generateMipmaps(0, 1)` set the base level and back every frame) probably paid the
  same rebuild; not measured, that path is gone.
- **GPU bench** (`gpu-bench.mjs`, MSAA 4, 1080p, Radeon 890M, 2 rounds; scene + mirrored views, ms;
  `bench-blur.json`, builds and results in `/home/cr/.cache/claude-scratch/r9d/`, `dist-blur13` the first build,
  `dist-blur13b` the shipped one):

  | View | blur off | blur on, first build | blur on, shipped |
  |---|---|---|---|
  | window-walk (610 −780 24, yaw 269.9) | 26.0–26.2 + 1.03–1.05 | 29.7–30.4 + 3.31–3.32 | 25.97–26.02 + 1.35–1.36 |
  | pane-fills-screen | 26.7–27.2 + 1.38–1.39 | 30.1–30.8 + 3.72–3.97 | 26.57–26.65 + 1.72 |
  | two-panes | 21.5–21.6 + 1.02–1.03 | 25.2–25.9 + 2.90–3.23 | 21.34–21.53 + 1.34–1.37 |

- **Verification:** the variant on SwiftShader at the window (0 sharp, 1 and 2 blurred alike, 2 smoother; no WebGL
  error, no `console.assert`; 0 → 1 → 2 → 0 at runtime), the shipped build's bench stills on the GPU (the pane's
  reflection soft, the lamps smooth streaks, nothing black). `r_planar_reflections_debug 1` changes nothing on glass
  (liquids only). The walk's flicker metric not taken again: it scores a swimming glow low anyway (step 2's log); the
  developer's look decides.
- **Tests:** `render-target.test.ts`: the levels opened up to the top level a resize took back to 0 (replaces the
  base-level test of `generateMipmaps(0, 1)`); a test of one level sampled alone, written for the first build, went
  with it. Glslang compile and link of every program; `npm test` 3855/3855, `npm run typecheck` clean, ESLint clean
  on every changed file. `planar-reflections.test.ts` has no harness for the GL passes: the chain is checked in the
  browser.
- **Docs:** `docs/reflections.md` (the blur paragraph, the cvar table), `docs/qsmat-format.md` ("Tuning reflections":
  the blur on by default, `reflect` 0.1 to 0.25 on a detailed normal map and why), `docs/shader-chunks.md`
  (`luminance.glsl`'s users).

### Phase R9d, step 2b: tuning and the material keys (2026-12-18, the developer's decisions, committed)

- `r_planar_reflections_distance` defaults to 512 (was 1024): "perfectly fine" by the developer's look; the fade runs
  from 384 to 512 units.
- **Three material keys renamed** (option A of two; B, nested `reflection`/`lighting` blocks, declined):
  `reflect` → `mirrorDistort` (its number is the normal map's distortion, not a strength: next to `reflectivity` it
  read as one), `lightSpecular` → `specularFactor` (FTE's name for the same scale), `environmentLight` →
  `probeLight` (light added from the probe, not a reflection). `reflectivity`, `reflectmask` and `roughness` stay.
  The material properties and shader uniforms (`uProbeLight`, `uSpecularFactor`) follow the keys. Former names still
  load (`QSMatLoader.renameFormerKeys`, the current name wins), with one console warning per file and key; Hellwave's
  three files still use them, untouched (their repository).
- Tests: `qsmat-surface-parameters.test.ts` (the former names read and reported, the current name wins). `npm test`
  3857/3857, typecheck and ESLint clean. Docs: `docs/qsmat-format.md` (the three rows, the former names, the example,
  "Tuning reflections" shortened), `docs/reflections.md`.

### Phase R9d, step 3: sprites in the mirrored view (2026-12-18)

Decisions "Sprites in the mirrored view". Committed on `reflections` with the developer's go.

- **Shipped:**
  - `TransparentPass.CollectSprites(entities)` (the sprites among a set of entities, ranked from the camera as it is
    set, none while `r_drawentities` is 0) and `TransparentPass.RenderSprites(entities)` (sorted with `Compare`, drawn
    with the pass's own sprite state, `#beginKind`/`#endActiveKind`, so premultiplied blending, no depth writes, culling
    on; leaves blending off and depth writes on). `r_speeds 2` shows it as `sprites` under the mirrored view.
  - `R.RenderMirroredScene` calls `TransparentPass.RenderSprites` after the opaque world and entities. The probe bake
    (`R.RenderProbeScene`) is unchanged: no sprites in a probe.
  - `SpriteModelRenderer.#viewFromCamera`: while `Camera.mirrored`, the quad is built on a roll-free basis from the
    mirrored forward (`#viewAlong`, split out of `#viewFromLight`, which builds the light's view the same way). The
    mirrored camera's own `vright`/`vup` are a left-handed basis: a quad on them winds as in the view, and the
    mirrored view (`frontFace` CW, the engine culls `FRONT`) culls it, and it stands the wrong way up (a flame over
    water would not hang upside down). The rotation views of a sequence and the facing-upright sprites already took
    the mirrored eye's position. The view's roll is not carried into the mirror (a dead player's roll: the reflected
    sprites stay level).
  - Nothing changes outside a mirrored view; the sprite shader's color and glow go to the mirrored target's two
    outputs as to the scene's, gamma and fog from `PLANAR_REFLECTION_UNIFORMS`.
- **Deviations:** none from the decision. On the way: the tests' projection as the vertex shaders do it moved from
  `camera.test.ts` into `test/support/projection.ts` (`projectToDevice`), used by both.
- **Tests:** `sprite-model-renderer.test.ts` ("in a mirrored view", 6) and `transparent-collect.test.ts`
  (`CollectSprites`, 2). At HEAD's renderer (a worktree) 4 of the 6 fail: the parallel sprite in water and in a
  window, the upright one in a window, and the upside-down one; the upright sprite in water was right before too (the
  reflected right of a level view is still horizontal there). `npm test` 3865/3865, `npm run typecheck` clean, ESLint
  clean on every touched file.
- **Verification (GPU, ANGLE Vulkan, Radeon 890M, `capture.mjs` with `CAPTURE_GPU=1`; a Sonnet subagent):** hw_e1m2,
  under the flames at 1360 936 310 and 1616 936 310 over the water (the surface at z 148 reaches only y ≥ about 992
  there, so a flame's reflection shows between the eye and its mirrored point). With `r_planar_reflections_debug 1` and
  the blur off (origin 1616 1180 230, angles 44 270 0) a flame hangs in the water, wide at the waterline and its tip
  pointing down, and it changes shape between two pinned clock times (it animates); with the blur on it is a blurred
  orange glow at the same place. With `r_planar_reflections 0` there is none, and the `sprites` section under the
  mirrored view is gone from `r_speeds 2`. No GL errors or new warnings. **At the default settings the flame does
  not show in the composite** at those views: hw_e1m2's water is dark, and its own color with the Fresnel weight hides
  it (a material question, not looked into). Not checked: a sprite in a window or mirror (hw_doom has no sprites in
  front of its panes), motion.
- **Docs:** `docs/reflections.md` ("The mirrored view", "Known limitations"), JSDoc of `R.RenderMirroredScene` and
  `PlanarReflections`.
- **Left open:**
  1. **The cost is not measured** (one sort and one stream of quads per mirrored view; `gpu-bench.mjs` at hw_e1m2's
     flames with `r_planar_reflections` 1, for the wrap-up or the developer's call).
  2. Particles, translucent models (alpha below 1), decals, liquids and glass are still not in a mirrored view.
     Particles would be the next by the same path (a second kind in `RenderSprites`'s loop).
  3. A sprite that only the reflection would show is not in it: the mirrored view takes the view's entity list (as
     for every entity, "Known limitations" in `docs/reflections.md`).

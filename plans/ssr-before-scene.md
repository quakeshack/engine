# Screen-space reflections from a small view, before the scene is drawn

## Status

- **Plan written 2026-12-27, agreed by the developer the same day.**
- **All five phases are done** (2026-12-28, results at the end). The developer added phase 5 (skip the passes when nothing in view
  reflects: design E, decisions 8 and 9) to this plan and its PR on 2026-12-28.
- **Result:** SSR costs 4 to 4.4 ms at 4K (was 27 to 33), 3.5 to 3.7 at 1080p (was 12 to 13), about 3.5 at 720p with 4
  samples (was 6.3), 3 with water in view at 1080p (was 12). Only without MSAA at 720p it is slower than before the plan,
  by about 1 ms in `flat5-floor` and less in `glass-pane`, which stays (decision 7). A view without a reflecting surface pays
  nothing (was 1.8 ms at 1080p in `hw_island`).
- **Branch:** `ssr-before-scene`, created from `ssr-high-resolution` (which this builds on: `r_ssr_rows`,
  `gl_msaa_highres`, the fixes to the capture scripts).
- **PR:** quakeshack/engine#38 into `dev/2.0`, opened after phase 2.
- **GPU runs:** ask the developer before every one (the desktop stops responding meanwhile), one at a time, short.

## Context

### What SSR costs now

Scene GPU time on a Radeon 890M, `hw_doom`, 2026-12-27, `gl_msaa 4`, with `ssr-high-resolution` applied (4K therefore at
2 samples, traced at 360 rows):

| Size, view | SSR on | SSR off | SSR |
| --- | ---: | ---: | ---: |
| 3840 × 2160, `flat5-floor` | 49 ms | 17 ms | 32 ms |
| 3840 × 2160, `glass-pane` | 56 ms | 29 ms | 27 ms |
| 1920 × 1080, `flat5-floor` | 21 ms | 8 ms | 13 ms |
| 1920 × 1080, `glass-pane` | 25 to 27 ms | 13 ms | 12 to 14 ms |

The rays are the small part: 360 instead of 540 rows saves 3 to 5 ms at 4K and 0 to 2 ms at 1080p. The rest is work at
the scene's full size, most of it multisampled:

- the opaque pass writes four color attachments instead of two (`fragReflection`, `fragSurface`),
- `PostProcess.resolveSurfaceOutputs()` resolves all four and the depth in the middle of the frame, and
  `PostProcess.resolveMSAA()` resolves color and emissive again at the end,
- `ssr-composite` and `ssr-writeback` are full-screen draws, the second into the multisampled scene,
- `ssr-source` reads five full-size textures at scattered places.

### Why the outputs cannot just leave MSAA

All attachments of a framebuffer have one sample count in WebGL 2, and a shader cannot read a multisampled one. As long
as the outputs are written by the pass that draws the picture, they are as large and as multisampled as the picture.

### What earlier decisions say

From `reflections-rework.md`; this plan keeps the second and third and replaces the first:

- R4, fork 1: the color keeps the probe's reflection and a composite swaps it, because adding it later would undo and
  redo gamma and fog on every pixel and be wrong at MSAA edges. Knowing the screen's answer *before* the surface is
  shaded was not among the options. It avoids both problems: the shader swaps in lit units, before gamma and fog.
- R9a, fork 1: the blended passes stay multisampled. Unchanged here.
- `brush` is at WebGL 2's guaranteed limit of 16 samplers, which is why the march left `shadeBrushSurface` in R6. See C.

## Goals

- SSR's cost no longer depends on the scene's size and samples, except for one small read in the opaque shaders.
- The same look: the same probes, march, temporal pass and `r_ssr_rows`.
- Less machinery: no optional attachments, no resolve in the middle of the frame, no write-back.

## Non-goals (this pass)

- The march, the temporal pass and the forward march of liquids and glass keep their algorithms.
- Rendering the whole scene below the native resolution.
- `gl_msaa_highres` stays: with SSR off, 4K takes 35 ms at 4 samples and 20 at 2 (`flat5-floor`).

## Design

### A. The small view

A new step in `R.RenderScene` after `PlanarReflections.Render()` and before `R.SetupGL()`: the opaque scene drawn once
more with the frame's own camera, without MSAA, at the size the depth pyramid has now (twice the march's, 1280 × 720 at
the default `r_ssr_rows`, never more than the scene's).

- It draws the sky, the opaque world and the visible entities, **not the view model**. There is a precedent:
  `R.RenderMirroredScene` draws the same into a smaller target for planar reflections. Visibility needs no second pass,
  the camera is the same.
- Target: a `RenderTarget` that `ScreenSpaceReflections` owns, with color, emissive, reflection and surface as textures
  and a depth texture. `FrameUniforms.Upload()` has to run before it; `SetupGL` uploads again or is split, whichever is
  simpler.
- The programs and `reflection-outputs.glsl` stay as they are. Only this pass draws into the two outputs, and it binds
  no screen reflection (C), so nothing reads what it writes.

### B. The passes

`ssr-hiz`, `ssr-march` and `ssr-resolve` run on the small view instead of the resolved scene.

- `ssr-hiz` level 0 becomes a copy (same size): the loop over covered pixels, `gridTexelStart`/`gridTexelEnd` and
  `uTargetSize` go. The march block is 2 × 2 again, so its four spread reads become one.
- The rules for the view model (`VIEW_MODEL_DEPTH_FAR`) go from these passes, as it is not in the picture. Better than
  now: what the weapon covers can be reflected.
- `ssr-composite` and `ssr-writeback` go. `r_ssr_debug` 1 to 3 has to live on: in the opaque shaders next to the swap,
  like `r_envprobe_debug`.
- `ssr-source` (what liquids and glass reflect) reads the small view and swaps the screen's reflection in itself, with
  the chunk from C. `ssr.glsl` and `ssr-trace.glsl` do not change.

### C. The opaque shaders read the result

A chunk (`screen-reflection.glsl`) gives light and confidence for a fragment: the four nearest texels of the temporal
pass's result, weighted bilinearly, those of another depth left out. This is the upsampling of `ssr-composite.frag`
moved. The caller swaps in lit units, as `brush-refract.frag` does already:

```glsl
color += confidence * (light * reflection.a - reflection.rgb);
```

- Used by `brush`, `alias`, `mesh`, `player` and `skeletal`. A uniform says whether the frame has a result. It is off in
  the small view, the mirrored views, probe bakes, `ModelPreview` and for the view model (which keeps its probe).
- **One sampler:** the chunk needs the result and the depth of each texel. Both go into one `sampler2DArray` of two
  RGBA16F layers (`RenderTarget.attachColorLayers` exists).
- **Room for it in `brush`:** the lightmap and the deluxemap are both `RGBA8` arrays of three layers with the same size,
  filter and coordinates (`Lightmaps.ts`), so they become one array of six layers. That also affects `turbulent` and
  `brush-refract`. The stand-in for the lightmap with `r_fullbright` has all six layers too (decision 3).
- The emissive gets the same swap times `uBloomSpecularScale`. This removes a known flaw (`docs/reflections.md`: with
  bloom on, the screen pass cannot tell glow from highlight and reflects both too bright), so **bloom around
  reflections changes a little**.

### D. What goes

`PostProcess.requestSurfaceOutputs`, `beginSurfaceOutputs`, `endSurfaceOutputs`, `resolveSurfaceOutputs`,
`reflectionTexture` and `surfaceTexture`; optional attachments in `RenderTarget` (nothing else uses them); the programs
`ssr-composite` and `ssr-writeback`. The old path is not kept behind a cvar: two orders of the frame would both have to
be maintained.

### E. Skip the passes when nothing in view reflects (phase 5)

The small view and its passes run in every frame with `r_ssr` and `r_envprobe` on, 3 to 4 ms on a Radeon 890M, whether or not
anything shows the result. World surfaces reflect only with a `reflectivity` in their material, and on 2026-12-28 only the
hellwave game's `doom` and `test` materials set one.

- **The question** is asked before the small view is drawn, once per frame, and stops at the first yes: does the view hold a
  surface that takes the screen's reflection? A method of `BrushModelRenderer`, next to `collectPlanarSurfaces`, which walks the
  same things at the same point of the frame:
  - the opaque world: a leaf in view (`visibleLeafs`, culled by its bounds as `renderWorld` does) with a chain whose material has
    a `reflectivity` above 0. Which leafs have one is found once per map, so that a map without any costs nothing;
  - the world's liquids (`turbulentChains` with `reflectionOfWorldTurbulentChain` above 0) and refracting glass
    (`transparentBatches`), as `TransparentPass.MayMarchScreen` decides, but without its "covered by a planar picture": that
    errs on the side of running;
  - the brush entities in view, by the materials of their chains.
- **Models do not count** (decision 8). They take the traced result whenever something else has the passes run.
- **Asked where:** `ScreenSpaceReflections.Render()`, as a second condition beside `wanted`. Not wanted (a cvar is off) frees the
  targets as now; not needed keeps them, forgets the last result, and leaves `#ranThisFrame` false. `BeginOpaquePass`,
  `PrepareForwardMarch` and `bindForwardMarch` handle that already.
- **Turning around:** a frame that starts without a last result shows the noise of one ray per pixel, and rebuilds the average over
  about 20 frames. So the passes go on for some frames after the last reflecting surface left the view (30 to begin with).
- **Checked in the code first:** the frames of an animated texture share one material object, so there is one `reflectivity` to
  look at. `r_novis` and a view inside a liquid both end in `visibleLeafs`, which `PlanarReflections` puts back before the small
  view, so they need nothing of their own.

## Expected gain

**An estimate, not a measurement.** At 1280 × 720 without MSAA:

| Part | Estimate | From |
| --- | ---: | --- |
| Small view | 1.5 to 2 ms | 2.4 to 3.3 ms at 1080p without MSAA, SSR off, plus 0.25 to 0.45 for the outputs (R4, R5) |
| Pyramid, march, temporal | about 1 ms | profile at 1080p, 360 rows |
| Picture for liquids and glass | under 0.5 ms | reads 720p instead of 4K |
| Read in the opaque shaders at 4K | 1 to 2 ms | the composite reads more and takes about that |

**Checked before any code was written** (2026-12-27, Radeon 890M, `gpu-bench.mjs` at `BENCH_VIEWPORT=1280x720
BENCH_MSAA=0`, 60 frames, 2 rounds): the whole scene at that size.

| View | SSR on | SSR off |
| --- | ---: | ---: |
| `flat5-floor` | 3.9 to 4.1 ms | 1.3 ms |
| `glass-pane` | 5.3 ms | 2.6 to 2.7 ms |

That is an upper bound for the small view, its passes and the picture: it includes the blended passes, the composite and
the write-back, which the small view does not have. With 1 to 2 ms for the read in the opaque shaders, **SSR should cost
about 5 to 7 ms at 4K** instead of 27 to 32, and 4 to 6 at 1080p with 4 samples instead of 12 to 14. The price is about
1 ms of CPU time for drawing the world and entities again (`world` 0.5 to 0.6, `brush models` 0.2, the rest under 0.1).

## Risks

- **Shimmer.** What is reflected comes from a picture without MSAA instead of a resolved one, so edges in it can crawl.
  The temporal pass averages some of it. Measure with `motion.mjs` at `MOTION_UNITS=0.25` and `MOTION_SCALE=1`, which is
  where SSR's flicker shows (`docs/browser-verification.md`); fallback: 2 samples in the small view.
- **Small or no gain at 720p and below without MSAA,** where the small view is as large as the scene. Measure it.
- **Drawing entities twice** must not advance anything per draw (interpolation, light smoothing, occlusion queries). The
  mirrored views already do it, but only while a plane is in view; now it is every frame.
- **Feedback loops:** the result must not be bound while the temporal pass writes it. The frame's records check this.

## Phasing

Each phase ends with tests, typecheck and lint green, and a browser pass in software GL.

1. **One lightmap array.** Lightmap and deluxemap in six layers, one sampler less in `brush`. No pixel changes.
2. **The small view and the passes on it,** with the composite still writing into the full-size scene. The outputs leave
   the main pass and the resolve in the middle of the frame goes. Pictures close to before, most of the gain is here.
   Most of D and `ssr-source` on the small view came with it (decision 4).
3. **The swap in the opaque shaders,** the debug views moved. Then `ssr-composite` and `ssr-writeback` go, and with them
   `RenderTarget.drawIntoFirst`/`drawIntoAll`, `sceneDrawn` and `VIEW_MODEL_DEPTH_FAR`; `depth-upsample.glsl` becomes
   part of `screen-reflection.glsl`; `ssr-source` swaps the screen's reflection in itself.
4. **Measure and tune,** with the developer's go for each GPU run: 720p, 1080p and 4K, SSR on and off, flicker, liquids
   (`hw_e1m2`), then the final numbers in the docs. The loss at 720p without MSAA (results of phase 3) needs an answer:
   profile it first (`BENCH_PROFILE=1`). PR. *Done: decision 7.*
5. **Skip the passes when nothing in view reflects** (E). Measure first what a map without reflecting materials pays
   (`start` or a LibreQuake map) and afterwards that `hw_doom` pays no more than before, CPU time of the question included.
   Then update the PR's description.

## Documentation

- `docs/reflections.md`: the screen pass, the outputs, costs, `r_ssr_debug` (phases 2 and 3), numbers (phase 4).
- `docs/frame-profiling.md`: the sections of `screen-space reflections` (phases 2 and 3).
- `docs/shader-chunks.md`: the new chunk, users of the changed ones (phases 1 to 3).
- Phase 5: `docs/reflections.md` (when the passes run, costs, models), `docs/frame-profiling.md` ("all of it runs whether or not
  something in view reflects" is no longer true).
- `docs/refraction.md`: only where it mentions the picture (phase 3).
- JSDoc of `ScreenSpaceReflections`, `PostProcess`, `RenderTarget`, `Lightmaps`.

## Testing

- `screen-space-reflections.test.ts`: the order (small view before the scene's target is bound), its size, no view model,
  off when `r_ssr` or `r_envprobe` is 0, the result bound for the opaque pass and not for mirrored views and bakes.
- `shader-library.test.ts`: `brush` stays within 16 samplers (15 since phase 1); `lightmaps.test.ts` and
  `default-textures.test.ts`: the layers and the `r_fullbright` fallback.
- `post-process-surface-outputs.test.ts` and the optional attachments in `render-target.test.ts` go with what they test.
- Phase 5: nothing runs without a reflecting surface in view, or with a model alone; each kind of surface turns the passes on; they
  go on for the frames after, and the last result is not used after a pause. Browser: turning toward and away from a reflecting
  floor, a map without reflecting materials, water, glass.
- Browser: `flat5-floor`, `glass-pane`, `metal-a`, water, the view model, `r_ssr_debug`, before and after.

## Decisions

Agreed by the developer on 2026-12-27:

1. A second, small draw of the opaque scene instead of extra outputs of the main pass.
2. Bloom around reflections may change a little (C): it is the more correct picture.

Taken while implementing:

3. (Phase 1) The `r_fullbright` stand-in has six layers, its deluxemap a light straight onto the face, instead of
   `uHaveDeluxemap` going to 0. Without a deluxemap the shader takes `vLightVec`, which for the world points away from the
   map's origin, so bump maps would be lit from an arbitrary side. Every texture bound as `tLightmap` now has one layout.

4. (Phase 2) The composite runs at the small view's size and stores a change, `new = old × alpha + rgb`, which the
   write-back blends over the scene, upsampled by depth. The plan had the composite read the full-size scene's color, but
   without the resolve in the middle of the frame that color cannot be read. Until phase 3 this has two limits: all
   samples of a pixel at a silhouette get the change of one surface, and the reflection's detail is the small view's.
   Both are gone with phase 3.
5. (Phase 3) The model programs swap inside `computeEntityLighting`, not each in its `main()`: the reflection is part of
   `specular` there, which every one of them scales and adds in its own way. Its `reflection` output stays the probe's
   share, which is what the small view stores.
6. (Phase 3) The result is bound once for the whole opaque pass, on a unit no other program uses (9), between
   `ScreenSpaceReflections.BeginOpaquePass()` and `EndOpaquePass()`, instead of per draw. Everything drawn outside the two
   (small view, mirrored views, bakes, `ModelPreview`, view model) has a strength of 0 and the empty array bound.
7. (Phase 4) The loss at 720p without MSAA is accepted, no code for it. It is the price of drawing the opaque scene twice
   where the small view is as large as the scene, and only avoidable by keeping the old order beside the new one, which D
   rules out. With the default 4 samples the new order wins there too, and `r_ssr_rows 270` takes the loss away
   (`docs/reflections.md` says so).
8. (Phase 5, agreed by the developer on 2026-12-28) A model alone does not have the passes run. SSR changed 9% of the pixels
   around a player model by more than 2 of 255 levels, and 77% of a reflecting floor. Models count nowhere else: with the
   passes off they keep their probe's reflection.

9. (Phase 5) Glass counts only when it refracts *and* its material has a `reflectivity`. E had refracting glass count as
   `MayMarchScreen` decides, but `brush-shading.glsl` gives a surface without a `reflectivity` no reflection to swap.

## Results

### What actually shipped in Phase 1 (2026-12-27)

**Shipped** (committed on `ssr-before-scene` together with phase 2):

- `Lightmaps.lightmap_texture` holds six layers (`LIGHTMAP_LAYERS`), the deluxemap from `DELUXEMAP_FIRST_LAYER` (3) on;
  `deluxemap_texture` is gone. The CPU buffers stay two, so a map without a deluxemap allocates none.
- `brush-shading.glsl` reads the deluxemap from `tLightmap` at `DELUXEMAP_LAYER`; `tDeluxemap` is gone. `brush` is at 15
  fragment samplers, `brush-refract` at 14. Unit 9 is free in both (`null` in `ShaderPrograms.ts`, the other units did
  not move), as is unit 6 of `turbulent`, which listed the sampler without reading it.
- `BrushModelRenderer._bindBrushDeluxemap` binds nothing any more and is called `_setDeluxemapUniform`.
- `DefaultTextures.fullbright_texture` has six layers, `normal_up_texture` is gone.

**Deviations:** decision 3. With `r_fullbright` on a map with a deluxemap, bump maps are now shaded by a light straight
onto the face instead of the baked direction; nothing else changes.

**Tests:** `lightmaps.test.ts` (which texels go to which layer, the layer the shader reads), new
`default-textures.test.ts` (the stand-in has every layer of the atlas). All 4642 pass, typecheck and ESLint clean.

**Verification**, software GL, builds before and after: `test_water_2` (deluxemap, liquids) and `start` (no lump found)
with `capture.mjs`, two captures each, nothing beyond the noise; `hw_doom` (`glass-pane`, `flat5-floor`, `metal-a`) at
480 × 270 closer to each other (mean 0.16 to 0.96) than two captures of one build (1.27 to 1.68); `r_fullbright` bright
and even in both maps; no GL or shader error. `start` is the weakest: the weapon and once the view differed between
captures of one build. Not checked: a real GPU, no frame time measured (none was expected to change).

**Docs:** `shader-chunks.md`, JSDoc of `Lightmaps` and `DefaultTextures`.

**Left open:** nothing. For phase 3, the free unit 9 of `brush` can take the screen reflection array. For captures of
`id1` maps: the server that ran on port 3000 did not serve `test_water_2` (404), so a small proxy served the map file.

### What actually shipped in Phase 2 (2026-12-27)

**Shipped** (committed on `ssr-before-scene` together with phase 1):

- `ScreenSpaceReflections.Render()` runs before `R.SetupGL()`: it draws the small view (`ssr-view`,
  `R.RenderReflectedView()`: sky, world, entities, no view model; four RGBA8 textures and depth, cleared to 0), then
  pyramid, march, temporal pass and composite on it. `FrameUniforms.Upload()` moved out of `SetupGL` to before it.
- `ScreenSpaceReflections.WriteBack()` after the opaque pass blends the composite's change over the scene (decision 4),
  with `PostProcess.sceneDepthCopy()` for the depth. New chunk `depth-upsample.glsl`.
- `ssr-hiz` level 0 is a copy, the march block is 2 × 2 with one read at the hit, `ssr-source` reads the small view and
  the composite only.
- The scene has two color attachments again; nothing is resolved for SSR in the middle of the frame.
- The emissive of the small view is the glow alone (`brushBloomTermsWritten()`), so the flaw of C with `r_bloom 1` is gone
  already.
- `gpu-bench.mjs` starts the scene's timer at the small view when there is one, or it would not be counted.

**Deviations:**

- Decision 4.
- Most of D went now: the `PostProcess` surface output functions and the optional attachments of `RenderTarget` had no
  user left. `ssr-source` moved to the small view for the same reason.
- `PostProcess.invalidateSceneDepthCopy()` is called after the opaque pass (`R.RenderScene`) and by the coronas, which
  write depth, instead of by `TransparentPass.Render`: otherwise the blended passes copied the depth a second time.

**Tests:** `screen-space-reflections.test.ts` rewritten (order, sizes, frame records at 0 and 4 samples),
`render-target`, `renderer-init` (order of the frame), `brush-model-renderer`, `corona-tint`, `post-process`,
`shader-programs`; `post-process-surface-outputs.test.ts` deleted with what it tested. All 4632 pass, typecheck and
ESLint clean.

**Verification**, software GL at 640 × 360, development builds before and after, no GL error and no frame violation in any
run that finished:

- `hw_doom` (`flat5-floor`, `glass-pane`, `metal-a`) at 0 and 4 samples, default and `r_bloom 1`: mean difference to before
  0.01 to 0.12 of 255 levels in the upper half (no HUD); with `r_ssr 0` 0 to 0.03. `r_ssr_debug 1` looks as before, 2 and 3
  were looked at in the new build only.
- `hw_e1m2`, water from above and below, without MSAA: looks as before.
- The upsampling (`r_ssr_rows 90`, a small view of 180 rows under 360): no halos at silhouettes, 0.02 to 1.1 levels from
  the old build at normal rows. The old build at 90 rows never finished loading, so there is no like-for-like pair.
- Not checked: flicker in motion, reflections in a picture above 720 rows (`gpu-bench.mjs` saves its pictures after the
  last setting, which was SSR off).

**GPU time**, Radeon 890M, `gpu-bench.mjs`, 60 frames, 2 rounds, production builds of `8b024c37` (before phase 1) and
`6375cbea`. Scene in ms, the mirrored views left out (the same in both):

| Size, samples, view | SSR on, before | SSR on, now | SSR off, now | SSR before | SSR now |
| --- | ---: | ---: | ---: | ---: | ---: |
| 3840 × 2160, 2, `flat5-floor` | 49.6 to 50.5 | 23.3 to 23.6 | 17.0 to 17.1 | 33 | 6.4 |
| 3840 × 2160, 2, `glass-pane` | 56.1 to 56.2 | 35.9 to 36.0 | 29.2 to 29.5 | 27 | 6.6 |
| 1920 × 1080, 4, `flat5-floor` | 21.0 to 21.2 | 13.0 to 13.1 | 7.8 to 7.9 | 13 | 5.2 |
| 1920 × 1080, 4, `glass-pane` | 24.5 to 24.8 | 18.1 to 18.2 | 13.0 to 13.1 | 12 | 5.1 |
| 1280 × 720, 0, `flat5-floor` | 3.9 to 4.0 | 5.9 to 6.0 | 1.3 | 2.7 | 4.7 |
| 1280 × 720, 0, `glass-pane` | 4.8 | 6.8 to 7.2 | 2.4 | 2.2 | 4.7 |

SSR off did not change (within 0.5 ms). The last two rows are the risk named above, and worse than "no gain": there the
small view is as large as the scene, so the opaque scene is drawn twice at full size.

**Docs:** `reflections.md`, `frame-profiling.md`, `shader-chunks.md`, `browser-verification.md` (the timer), JSDoc.

**Left open:**

- The 2 ms lost at 720p without MSAA. Which pass they go to is not profiled.
- For captures of `hw_doom` with `?serverthread`: its navmesh is out of date and is rebuilt on every load, which takes one
  to two minutes in software GL and drops the connection when several run at once. Two at a time work mostly.

### What actually shipped in Phase 3 (2026-12-27)

**Shipped** (committed on `ssr-before-scene`):

- New chunk `screen-reflection.glsl`: `tracedReflection()` (four nearest texels of the result, weighted bilinearly, those
  of another depth left out), `tracedReflectionSwap()` and `tracedReflectionDebugView()`. `brush` calls them in its
  `main()` (color, and emissive times `uBloomSpecularScale`), the models through `entity-lighting.glsl` (decision 5).
- The temporal pass writes two layers of one RGBA16F array: light times confidence with the confidence, and the ray
  (distance, the surface's view depth, where it hit). The opaque programs need one sampler for both; `brush` is at 16.
- `ScreenSpaceReflections.BeginOpaquePass()`/`EndOpaquePass()` around `R.RenderOpaque()` replace `WriteBack()`
  (decision 6). The view model is drawn before the first and keeps its probe.
- `ssr-source` swaps the screen's reflection in itself, from the small view and the result.
- `r_ssr_debug` 1 to 3 are drawn by the opaque programs.
- Gone: `ssr-composite`, `ssr-writeback`, `depth-upsample.glsl`, `RenderTarget.drawIntoFirst`/`drawIntoAll`, `sceneDrawn`,
  `VIEW_MODEL_DEPTH_FAR`, `litToDisplay`, and the profile section `reflection write-back`.

**Deviations:**

- Decisions 5 and 6.
- `Frame` records no array textures, so it cannot see a feedback loop on the result (the plan's risks counted on it).
  Unit tests hold that instead: the array a frame reads is not the one it writes, and no other program uses the unit.
- `r_ssr_debug 3` takes the nearest texel (a hit position cannot be averaged), so it shows the rays' dots more clearly.
- `DefaultTextures.emptyPlanarPicture` is called `emptyReflectionArray`, now that two features bind it.

**Tests:** `screen-space-reflections` (the opaque pass, the arrays taking turns), `renderer-init` (order of the frame),
`shader-programs` (the unit), `render-target`, `shader-library`, `brush-model-renderer`, `planar-reflections`. All 4634
pass (renderer 1067, game 748, common 1115, physics 492, the rest 1212), among them compiling and linking every program
with glslang; typecheck and ESLint clean.

**Verification**, real GPU (Radeon 890M), 1280 × 720, development builds of `77340d2d` and of this phase, no GL error and
no frame violation in 71 pictures of the new build. Mean difference to before in the upper 80% (no HUD), of 255 levels:

- `hw_doom` (`flat5-floor`, `glass-pane`, `metal-a`, a grazing floor), 4 samples: 0.02 to 0.19, two captures of one build
  differ by 0.006 to 0.18. Without MSAA 0.02 to 0.22, `r_ssr 0` 0 to 0.03. `r_bloom 1` is brighter by 0.02 to 0.62
  (decision 2). The debug views look alike side by side.
- `hw_e1m2`, water from above, far and below, with and without MSAA and planar reflections: 0.7 to 1.9, the same as with
  `r_ssr 0` (0.9 to 1.9); the waves move. Nothing to see side by side.
- An alias model (the quad damage in `hw_doom`): reflects, and shows in `r_ssr_debug` 1 and 3.
- A skeletal model (`player.iqm` through `chase_active 1`): the same, new build only. It is white and untextured there,
  with `r_ssr 0` too; not compared with the old build.
- `r_ssr_rows 90` (the result upsampled eight times): softer, no halos at silhouettes. New build only.
- **Not checked:** `mesh` and `player` (the alias player) in a browser: none was in view, they compile, link and share the
  alias model's chunk. Flicker in motion. The picture at 4K, which was timed but not looked at.

**GPU time**, Radeon 890M, `gpu-bench.mjs`, 60 frames, 2 rounds, production builds of `77340d2d` (phase 2) and of this
phase, all measured in one go. Scene in ms, the mirrored views left out (the same in both):

| Size, samples, view | SSR on, phase 2 | SSR on, now | SSR off, phase 2 | SSR off, now | SSR phase 2 | SSR now |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 3840 × 2160, 2, `flat5-floor` | 23.5 | 21.3 to 21.5 | 17.1 to 17.2 | 17.0 to 17.5 | 6.3 | 4.2 |
| 3840 × 2160, 2, `glass-pane` | 35.9 to 36.2 | 34.0 to 34.4 | 29.4 to 29.7 | 30.6 to 30.7 | 6.5 | 3.5 |
| 1920 × 1080, 4, `flat5-floor` | 13.0 to 13.2 | 11.2 to 11.4 | 7.9 to 8.0 | 7.8 to 7.9 | 5.2 | 3.5 |
| 1920 × 1080, 4, `glass-pane` | 18.0 | 16.4 to 16.8 | 12.8 to 13.1 | 12.8 to 12.9 | 5.0 | 3.7 |
| 1280 × 720, 0, `flat5-floor` | 5.8 to 6.0 | 4.7 to 4.8 | 1.3 to 1.4 | 1.3 | 4.5 | 3.4 |
| 1280 × 720, 0, `glass-pane` | 6.4 | 5.4 to 5.5 | 2.5 to 2.6 | 2.6 | 3.8 | 2.8 |

With SSR on, a frame is 2 ms faster at 4K, 1.5 to 2 at 1080p and 1 at 720p. `glass-pane` at 4K with SSR off is 1 ms
slower than before, in one run and one view only: drift or the price of the unused branch, not known. SSR's own 3.5 ms
there are therefore the friendlier reading; against the old "off" it is 4.6.

**Docs:** `reflections.md`, `frame-profiling.md`, `shader-chunks.md`, JSDoc. `refraction.md` was still right. The costs in
`reflections.md` are still those of phase 2.

**Left open**, all for phase 4:

- 720p without MSAA still loses against the order before this plan (SSR 2.7 and 2.2 to 2.4 ms there, now 3.4 and 2.8),
  less than after phase 2. Profile it (`BENCH_PROFILE=1`).
- Whether SSR off got slower at 4K in `glass-pane` (above): measure both builds again.
- Flicker in motion (`motion.mjs`), and a look at `skeletal`, `player` and `mesh` with reflections.
- The final numbers in `reflections.md`.
- The navmesh of `hw_doom` is still out of date (see phase 2).

### What actually shipped in Phase 4 (2026-12-28)

**Shipped** (committed on `ssr-before-scene`): the final numbers in the docs. No code changed; one attempt was measured and
taken back (below).

**Deviations:** decision 7.

**Measured**, Radeon 890M, production builds of `8b024c37` (before the plan), `77340d2d` (phase 2) and `4f71dc4f` (now),
`gpu-bench.mjs`, 60 frames, 2 rounds unless noted. Scene in ms, the mirrored views left out:

| Size, samples, view | SSR on, before | SSR on, now | now, `r_ssr_rows 270` | SSR off, now |
| --- | ---: | ---: | ---: | ---: |
| 1280 × 720, 0, `flat5-floor` | 3.8 to 3.9 | 4.7 to 5.2 | 3.7 to 4.3 | 1.3 |
| 1280 × 720, 0, `glass-pane` | 4.7 to 5.4 | 5.3 to 5.5 | 4.0 to 4.1 | 2.6 |
| 1280 × 720, 4, `flat5-floor` | 10.0 | 7.3 | 5.7 | 3.7 |
| 1280 × 720, 4, `glass-pane` | 12.2 to 12.3 | 9.4 | 8.0 | 5.8 to 6.1 |
| 1920 × 1080, 4, water (`hw_e1m2`), no planar picture | 21.8 to 22.1 | 12.4 | | 9.4 to 9.5 |

- **720p without MSAA** (`BENCH_PROFILE=1`, `flat5-floor`): the small view takes 1.7 ms. What it replaced took 0.6 (composite
  and write-back) and a part of the opaque pass that the profile does not show apart. Pyramid 0.34 and march 0.78 are as before,
  temporal 0.26 (was 0.19), the picture for liquids and glass 0.75 (was 0.55).
- **SSR off at 4K did not get slower:** `glass-pane`, 2 samples, runs in the order phase 2, now, now, phase 2, 9 samples each:
  medians 29.8, 30.4, 29.9 and 29.7 ms, within one run 29 to 31. The 1 ms of phase 3 was drift.
- **Taken back:** `ssr-source` read one texel of the traced result per texel of its own instead of 16 through
  `tracedReflection()`, as the two line up. It was slower: `reflected picture` 1.19 and 1.22 ms against 0.72 and 0.73, the scene 7.6 to
  7.9 against 7.0 to 7.3 (alternating runs). Why is not known.
- **Flicker** (`motion.mjs` on the GPU, full size, 0.25 units a frame, paused, 4 samples, the first 20 units of `ssr-walk`; at 1440 × 900 the
  first 7.5). What SSR adds to the mean of the whole picture: 960 × 600 0.028 (was 0.042), 1440 × 900 0.035 (was 0.051). The
  shimmer named under Risks did not come, so the small view stays without MSAA. The SSR mask covers 14.7% instead of 7.5% of the
  picture; that is the glow of reflections with `r_bloom 1` (decision 2): with bloom off it is 8.0 and 7.7%.

**Tests:** none changed. All 4634 pass (engine 3886, games 748), typecheck clean, ESLint clean on `source/engine/client` and `source/shared`.

**Verification**, real GPU: `player` (`player.mdl` with colors) and `mesh` (an OBJ), added to the list of visible entities by a script in
`hw_doom`: both show the traced reflection in `r_ssr_debug` 1 and 2 and are reflected by the floor, no GL error, no frame
violation. With phase 3's `brush`, `alias` and `skeletal`, all five programs have been seen. The picture at 4K
(`flat5-floor`, `glass-pane`) differs from before the plan by 0.10 and 0.13 of 255 levels, with SSR off by 0 to 0.005.
Not checked: another GPU than the Radeon 890M.

**Docs:** `reflections.md` (costs, flicker, `r_ssr_rows`), `browser-verification.md` (how long `motion.mjs` takes at full size,
comparing masks).

**Left open:**

- All passes run whether or not something in view reflects (as before the plan). A map without reflecting materials or
  liquids pays the 3 to 4 ms for nothing. This is phase 5 now.
- The navmesh of `hw_doom` is out of date and rebuilt on every load.

### What actually shipped in Phase 5 (2026-12-28)

**Shipped** (committed on `ssr-before-scene`):

- `BrushModelRenderer.takesScreenReflection(worldmodel, entities)` answers the question of E and stops at the first yes: leafs
  with a reflecting opaque surface, liquids, refracting glass, brush entities.
- `WorldRenderState.reflectingLeafs`: the leafs with an opaque chain whose material reflects, listed once while the display
  lists are built. Only these are looked at per frame, by their `visframes` mark and their bounds.
- `ScreenSpaceReflections.Render()` asks it after `wanted` and goes on for `FRAMES_KEPT_RUNNING` (30) frames after the last yes. Then
  the targets are kept, the last result is forgotten and `#ranThisFrame` stays false. A map change ends the 30 frames at once.

**Deviations:** decision 9. With `r_ssr_debug` on, a frame without the passes shows the normal picture.

**Measured**, Radeon 890M, 1920 × 1080, 4 samples, `gpu-bench.mjs`, 60 frames, 2 rounds, production builds of `96af42ce` and of this
phase. Scene in ms, the mirrored views left out:

| View | SSR on, before | SSR on, now | SSR off, before | SSR off, now |
| --- | ---: | ---: | ---: | ---: |
| `hw_island`, start | 10.3 to 10.5 | 8.4 to 9.0 | 8.4 to 8.6 | 8.5 to 8.8 |
| `hw_island`, turned around | 10.2 to 10.3 | 8.8 | 8.5 to 8.6 | 8.5 to 8.7 |
| `hw_doom`, `flat5-floor` | 11.3 | 11.3 to 11.5 | 7.8 to 7.9 | 7.8 to 7.9 |
| `hw_doom`, `glass-pane` | 16.9 to 21.5 | 16.4 to 17.8 | 13.4 to 13.9 | 13.0 to 13.2 |

- `hw_island` has no reflecting material and its water does not reflect. CPU time there: 0.6 to 0.7 ms before, 0.4 to 0.5 now.
- The question takes 0.002 to 0.006 ms on average (`hw_e1m2`, `hw_doom`), 0.07 at worst, in a development build.
- One round of `glass-pane` before (21.5) is an outlier.

**Tests:** `screen-space-reflections` (nothing runs without a surface, the frames after it, the last result after a pause, a map
change), `brush-model-renderer` (`takesScreenReflection`: world, liquids, glass and its distance, entities, models). All 4643 pass
(engine 3895, games 748), typecheck and ESLint clean.

**Verification**, real GPU, development build, no GL error, no frame violation. A script put the player at the items and spawn
points of a map, looking in four to six directions, asked the question, ran the passes anyway and counted the pixels that reflect
(models left out):

- `hw_e1m2` (its water reflects): 300 views, not needed in 161, none of them with a reflecting pixel or a liquid or glass that asked
  for the picture.
- `hw_doom`: 352 views, needed in all of them, 16 without a reflecting pixel. The phase saves nothing on such a map.
- Turning away and back, `hw_e1m2` (water) and `hw_test_gameloop` (floor): the passes stop after 30 frames.
- Coming back after a pause to the rough floor of `flat5-floor`: a faint grain far back on the floor in the first frame. The mean difference
  to the settled picture is 0.24 of 255 levels in the first frame, 0.14 after 20, 0.08 after 60; two settled pictures differ by 0.02.
  The view it turned to was made to answer no, as every view of that map needs the passes.
- Not checked: another GPU than the Radeon 890M, a model alone in view in the browser (unit test only).

**Docs:** `reflections.md` (when the pass runs, cost, models, `r_ssr_debug`), `frame-profiling.md`, JSDoc.

**Left open:** the navmesh of `hw_doom` is out of date and rebuilt on every load, which is not part of this plan.

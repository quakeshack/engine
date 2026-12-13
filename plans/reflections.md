# Reflections: roughness, reflection probes and screen-space reflections

## Status

**Superseded from Phase 15 on by `plans/reflections-rework.md` (2026-12-14).** The developer chose to rework probe
selection (per pixel, influence boxes) and SSR (a screen pass on this frame) instead of continuing Phases 14b to 17.
This file is the history of Phases 0 to 14b; the rework's R2 carries over section S. Read the rework plan for what is
next; the status below is as of 2026-12-12.

Branch `reflections` (engine) and `reflections` (id1 submodule). Phases 0 to 14 are committed (Phase 13 `ce5dab12`,
2026-12-07; the planning of Phase 14 `b9a6d0a4` and Phase 14 with its follow-up, 2026-12-11).
**2026-12-11: change of direction.** The developer judged the picture "medium good": the lightmap's highlight and the cube
reflection are mixed, and it reads as 2000s specular effects, not cube mapping ("Review of the look" under Context, with
its decisions). **Phase 14 (cube maps are the specular, V) is done and committed** with the developer's go on
2026-12-11, together with its follow-up (three SSR fixes the developer found in their browser: "Follow-up to Phase
14"); the developer approved the commit ("lgtm") without saying which fix they had checked on screen. **Next: Phase 14b**
(a temporal filter for SSR, W), started 2026-12-11: step 1 (debug views `r_envprobe_debug` 6 and 7) is in the tree,
committed with the developer's go on 2026-12-12, **stopped partway: the flicker is not solved.** In: debug views
`r_envprobe_debug` 6 to 9, fork 2 of W (the history blended over frames, `r_ssr_temporal`, which steadies the history
about 5 times on a slow turn). Found: debug 7 reads its own debug picture (not a valid measurement); the developer's
two repros (hw_doom, the log of Phase 14b) did not reproduce in four headless GPU runs, all with the game paused.
**Next session first:** the developer's check whether the pop stays with the game paused (if not, it follows game
time: a blinking light reflected, a probe swap); then decide whether 7 stays (W's log lists the options), whether
the temporal blend stays, and the owed `gpu-bench` of it. The first flicker fix is
`5170266b`. Then Phase
15 (probe atlas, S), then Phase 16 (probe
weights per vertex: the fix of the zigzag on rough floors, T), Phase 17 (tuning session, U). The PR comes after Phase
17, with the developer's go.
**Renumbered on 2026-12-11:** the logs under "What actually shipped" dated before then use the old numbers: their Phase 14
is now 15 (atlas), their 15 is 16 (weights), their 16 is 17 (tuning). The section letters S, T and U did not change; V is
new and comes after U.
**Owed from Phase 14, before or with Phase 15:** the global test (`r_envprobe_reflectivity` 0.04 and 0.1 at
`r_envprobe_roughness` 0.577, 0.3 and 0.15; V's session step 2), a dynamic-light highlight seen on a model and a brush
entity (no view had a dlight), and a look at the three SSR fixes on screen ("Follow-up to Phase 14": the white floor,
the ceiling's ghosts, the ripples at a flat angle; none was reported as seen, and `r_bloom 1` tests the plane test
alone). The six materials' values were lowered twice with the developer (the follow-up). Open from the headless look:
the probes looking whiter after an `r_envprobe_size` switch (Phase 14's log, "Left open").
Still owed from earlier phases, each waiting for the developer's go (GPU runs heat the notebook): the browser passes of
Phases 3 to 8 and 10 to 13 (a pool, a monster between probes, the view model under a lamp, debug 4 and 5; Phase 13's list
is in its log), the `gpu-bench` costs of `r_ssr` and `r_envprobe_parallax`, Phase 2's handedness and bloom glint, the
bake cost per face, the torch model sources on an id1 run. Phase 17 folds them into one session; its frozen views can
start from `scripts/renderer-capture/views/hw_doom-reflections.json` (Phase 14's nine). Settled on a real GPU: the `env
probes` section measured 0.02 ms; Phase 13's `r_envprobe_debug 1` oddity was the cheat flag (Phase 14's log).
**Reflections are opt-in since Phase 14:** only materials with `reflectivity` reflect; `r_envprobe_reflectivity` (default
0) gives every other brush material an F0. Models use their own constant `ENTITY_F0` 0.04. Liquids use neither: their F0
is 0.02 × `_qs_waterreflection` unless the material sets one.
**Hellwave materials:** `data/hellwave` is its own repository (branch `main`), not part of this branch. Its
`materials/doom.qsmat.json` and `test.qsmat.json` hold the developer's **uncommitted** tuning keys (`roughness`,
`reflectivity`, `environmentLight`, `lightSpecular` on FLAT_FLAT5_4, STARTAN3, STARG3, METAL, SUPPORT3 and DEV_GLASS).
Phase 14 changed `reflectivity` on five of them and removed the `reflectionFloor` keys, with the developer's go (the
table in its log). Never commit there, never revert those edits; change a value only with the developer's go.

Replaces the parked `plans/screen-space-reflections.md` (2026-11-07), whose content is folded in here: its Phase 0 is
Phase 0 below, its Phase 1 is Phase 6, its Phase 2 (a G-buffer) was the parked Phase 7, replaced on 2026-12-06 by Phase 8's
last-frame history (L). One phase per session (`plan-first-workflow`).

## Context

### What is there now

- **One highlight shape for everything.** `include/brush-shading.glsl` shades every lightstyle against its own baked
  direction (deluxemap, `LIGHTINGDIR`) with Blinn-Phong `pow(N·H, 16.0)`, scaled by the `.r` channel of the material's
  `specular` map. The dynamic light term uses the same exponent. No roughness, no Fresnel.
- **Models get one light.** `include/entity-lighting.glsl`: Blinn-Phong against one static light position
  (`uLightVec`, the "nearest light origin" `LightSampler.LightPoint` returns, see
  `EntityLighting.CalculateLightValues`) plus the single strongest dlight. Exponent and intensity are per-program
  constants: `alias.frag` 64 / 0.125, `mesh.frag`, `player.frag`, `skeletal.frag` 24 / 0.25.
- **No environment term.** Nothing reflects its surroundings; a surface away from a light shows no specular at all.
- **Materials:** `PBRMaterial` (`renderer/models/Materials.ts`) from `.qsmat.json` (`common/model/QSMatLoader.ts`) has
  `diffuse`, `normal`, `specular`, `luminance`; `MaterialBinder` binds them. A `QuakeMaterial` binds a black
  specular map, so stock textures have no highlight. The Hellwave Doom pack (`data/hellwave/materials/doom.qsmat.json`)
  has 21 specular maps.
- **Scene:** forward, LDR. `PostProcess.scene` is RGBA8 color plus emissive (two MRT outputs) and depth, MSAA 4 by
  default. Every lit shader applies gamma (`pow(c, uGamma)`, `gamma` cvar clamped to 0.5..1) and fog itself, so the
  color buffer is final display color. The emissive output feeds bloom (`r_bloom`, off by default).
- **Draw order** (`R.RenderScene`): shadow maps, dynamic lightmap, `SetupGL`, sky, view model, opaque world
  (`BrushModelRenderer.renderWorld`, a loop over `WorldRenderState.visibleLeafs`, one draw per leaf and texture
  chain), opaque entities (`R.DrawEntitiesOnList`), coronas, `TransparentPass` (world transparent batches, world
  turbulent chains, translucent entities, sprites, decals, particles, sorted).
- **Refraction built screen-space infrastructure** (`plans/refraction.md`, `docs/refraction.md`):
  `PostProcess.copySceneColor(rect)` (color only, the emissive is not copied), `PostProcess.sceneDepthCopy()`,
  `linearizeDepth` in `include/depth.glsl`, copy planning in `TransparentPass.PlanSceneCopies`/`PlanCopyRects`.
  Measured: about 0.2 ms per color copy, 0.3 to 0.5 ms per depth copy at MSAA 4, 1080p.
- **Lightstyles:** the server sends a string per style (`svc_lightstyle` →
  `ClientEntities.setLightstyle(id, style)`, stored in `clientEntities.lightstyle[64]`). `LightStyles.Animate()` steps
  them at 10 Hz into `lightstylevalue_a/_b` (CPU arrays `LightSampler` reads) and two 64×1 textures the brush
  shaders read. A flickering style changes value every step; a switched light (`START_OFF` lights, triggers) gets a
  new string. No event fires on either.

### Constraints found in the code

- **Sampler units.** `GL.CreateProgram` assigns each entry of a program's texture list the unit of its index.
  `brush` lists 15 (units 0..14; `brush.frag` samples 13 of them, the lightstyle textures are vertex samplers).
  WebGL2 guarantees 16 fragment samplers and 32 combined. A probe cube on unit 15 fits every program; keep unit 15
  for `tEnvProbe` everywhere (pad shorter lists with `null`, like `skeletal` does) so a unit never meets two sampler
  types.
- **No cube map arrays in WebGL2**, so one probe is one `GLCubeTexture`, bound per draw.
- **World batching is per leaf.** `renderWorld` draws per visible leaf; transparent and turbulent batches are
  collected per leaf (`WorldRenderState.transparentBatches`/`turbulentChains`, a batch on a leaf border is listed
  by every leaf it touches). So a probe can be chosen per leaf and per batch without touching the vertex format.
- **No float render targets yet.** `RenderTarget` allocates RGBA8 only and nothing enables
  `EXT_color_buffer_float`.
- **Global view state.** A pass draws through `Camera.refdef` (+ `UpdateViewVectors`, `SetFrustum`,
  `UpdateMatrices`, `perspective`), `Visibility` (view leaf, marking cached per view leaf), `FrameUniforms.Upload()`
  (writes view, gamma, fog, shadow and point light uniforms to every program) and `LightStyles`. Rendering a probe
  face means setting all of these and restoring them.
- **Per-entity light smoothing.** `EntityLighting.SmoothLightValues` eases each entity's light over
  `Host.frametime`; a second render of the same entity in one frame would advance it twice. It also adds dlights.
- **The dynamic lightmap** (`Lightmaps.dlightmap_rgba_texture`, bound as `tDlight` in
  `BrushModelRenderer._setupBrushShaderCommon`) holds the last frame's dlights until `DynamicLights.Push()`.
- **Turbulent vertices** reuse the brush layout (`BRUSH_VERTEX_STRIDE` 80): `aNormal` carries the fallback light,
  `aTangent` the dlight coordinates and lightmap flag, and the bitangent slot (location 5, offset 68) is written as
  zeros (`_buildBrushModelDisplayLists`, `_buildWorldModelDisplayLists`). The water shader has no surface normal.
- **Entity lump:** `COM.ParseEntityLump(worldmodel.entities)` (static, `common/Com.ts`) as `#parseFogVolumes` does.
  An entity class the game does not know is dropped by `Edict.ts` as "inhibited", so the engine needs no server
  change; id1 still defines `env_cubemap` for the editors (see B).
- **Client traces:** `clientCollision.traceStaticWorldLine(start, end)` and `clientCollision.pointContents(point)`
  (`client/ClientPhysics.ts`), BSP traces against the static world.
- **Cube face orientation.** With the engine's view math (`Camera.UpdateMatrices`, `gl_Position = uPerspective *
  vec4(position.xz, -position.y, 1)`, 90° square projection) these view angles put each face exactly where the GL ES
  3.0 cube map selection table puts it (derived and checked numerically on 2026-12-06, Phase 2 adds the unit test):

  | Face (`TEXTURE_CUBE_MAP_…`) | pitch | yaw | roll |
  | --- | --- | --- | --- |
  | `POSITIVE_X` | 0 | 0 | 90 |
  | `NEGATIVE_X` | 0 | 180 | 270 |
  | `POSITIVE_Y` | 0 | 90 | 0 |
  | `NEGATIVE_Y` | 0 | 270 | 180 |
  | `POSITIVE_Z` | 270 | 0 | 90 |
  | `NEGATIVE_Z` | 90 | 0 | 90 |

  The cube is then indexed with Quake world directions directly (`texture(tEnvProbe, worldDirection)`), no axis swap.

### Decisions made with the developer (2026-12-06)

- **Reflection probes first, SSR on top.** Probes reflect what is off-screen and behind the camera; SSR refines what
  is on screen and falls back to the probe where a ray misses. SSR without the fallback is not shipped.
- **Who reflects:** materials with a qsmat `specular` map reflect by default at a physical value (Fresnel F0 0.04,
  strong only at grazing angles), scaled by the map. A qsmat `reflectivity` overrides F0, `0` turns it off. Stock
  textures (no qsmat) look as today. (Superseded on 2026-12-11 by Phase 14: only materials that set `reflectivity`
  reflect, masked by `reflectmask`, not by the specular map; see V.)
- **Placement:** `env_cubemap` entities (the classname FTE and Source use) place probes. A map without any gets
  automatic placement; a map with at least one gets only its own.
- **Liquids** opt in like refraction: worldspawn `_qs_waterreflection` (a strength) plus qsmat `reflectivity` per
  liquid. Opaque liquids reflect too.
- **Re-baking:** a probe is baked again, deferred and spread over frames, when a lightstyle it sees gets a new string.
- **Probe size:** start with `r_envprobe_size 64`; compare with 128 once Phase 2 runs and switch the default if 128
  looks clearly better (record the comparison in "What actually shipped").
- **SSR is on by default** (`r_ssr 1`). Phase 6 still measures its cost and records it.
- **Editor definition:** id1 gets an `env_cubemap` entity with a `QUAKED` comment (Phase 1, see B), the way
  `func_fog` is defined, so map editors that read QUAKED comments offer it.
- **Leaf seams:** one probe per leaf; whether large floors need blending of two probes is judged once Phase 2 is
  implemented, not designed in up front. Judged: rooms showed other rooms (fixed in the Phase 2 follow-up), and the
  remaining seams get blending in Phase 7.

### Decisions made with the developer for Phases 7 and 8 (2026-12-06)

- **SSR on opaque surfaces reads the last frame, not a G-buffer.** A post pass after the opaque pass would add its hit on
  top of the probe reflection the forward pass already added; taking that out again needs the probe term per pixel (the
  probe is chosen per leaf, a post pass cannot resample it), so two extra MSAA attachments (about 80 MB at 1080p MSAA 4)
  written by every scene program. Instead the forward shaders march against a history of the previous frame and mix it
  with the probe exactly, per fragment, normal maps and roughness included (L).
- **Probe transitions: two probes per surface, blended in space** around where both are equally far away (J). No temporal
  crossfade of an entity that changes probes, and no crossfade of a re-bake: Phase 4's instant swap stays.
- **Also in this round:** specular occlusion (K), SSR on models, and liquids and glass moved from Phase 6's current-frame
  copies to the history (L).
- **Phasing:** Phase 7 is blending and specular occlusion, Phase 8 the SSR.

### Decisions made while planning Phases 7 and 8 (veto if you disagree)

- **Sampler units:** `tEnvProbeB` on 16 and `tReflectionHistory` on 17 in every program that reflects, the same unit and
  type everywhere (as `tEnvProbe` on 15). `brush` then samples exactly 16 textures in its fragment shader, WebGL2's
  guaranteed minimum: nothing more fits there without freeing one. A test guards the count (Testing).
- **Secondary probe of a leaf:** it must have a clear line to at least two of the leaf's three sample points. A probe that
  barely sees the leaf would bring back the other-room reflections the Phase 2 follow-up fixed.
- **The blend weight depends on the distances alone** (J), so two leafs carrying the same pair agree at their border. The
  pair carries the visibility decision, the weight only the geometry.
- **Specular occlusion only dims**, never brightens, and applies to the probe part only (a screen-space hit shows what is
  really there). It reads the static lightmap at the current lightstyles, not dlights. Not on liquids (most are unlit).
- **The history is half resolution**, RGBA16F with mips, linear view depth in alpha. Without `EXT_color_buffer_float`
  there is no history and no SSR (probe only, logged once); the probes are LDR then anyway.
- **The march projects with the camera the history was captured with**, so camera motion and teleports need no detection:
  a ray that leaves the old view misses and falls back to the probe.
- **Rough surfaces read blurrier mips** of the history (a cone by roughness and travelled distance) and fade out of SSR
  between roughness 0.4 and 0.7; this replaces Phase 6's five-tap blur.
- **Phase 6's current-frame reflection path goes away:** reflect-only scene copies, `PostProcess.emissiveCopy`, the
  `refineReflection` hook, `tSceneEmissive`, `uSSREmissive`. Refraction keeps its copies.
- **The leaf walk becomes front to back** (the child on the view's side of the node plane first), so the per-fragment march
  does not pay for overdraw the depth test can reject.

### Decisions made with the developer for Phases 9 and 10 (2026-12-06)

(Parked on 2026-12-11: `r_envprobe_glints` defaults to 0 from Phase 14 on, the code stays; see V.)

- **Problem:** in a probe a glowing texel is at most about 4 (`color + emissive × r_envprobe_emissive`), a lit wall about
  0.5. At a physical F0 of 0.04 a lamp then reflects at about 0.16 head-on, and the prefilter spreads a small lamp over the
  whole roughness lobe. Real reflections of lamps read because the lamp is hundreds of times brighter than the walls.
- **Glints:** the glowing things of a map become small analytic lights (spheres) that the models reflect with a GGX lobe:
  sharp on smooth surfaces, wide on rough ones, where the lamp really is, at any probe size. The probe and the history keep
  their current range, so the two still match at the SSR fade; the glint is the extra brightness on top.
- **What glows:** static things first: world faces with a glowing texture (luminance map, fullbright texels,
  `MF_FULLBRIGHT`) and static decorations that glow: an `EF_FULLBRIGHT` model glows over its whole skin (the id1 torch
  flames), any other through its skin's luminance layer. No dynamic lights, no sky or sun, no liquids
  (lava) in this round.
- **Who shows glints:** models (alias, mesh, player, skeletal), the view model included: "the view model or a monster
  walking down that path". World surfaces, liquids and glass are not part of this round.
- **Flicker:** a glint follows the current value of its lightstyle, so a flickering lamp flickers in reflections and a
  switched-off lamp has no glint (a baked probe cannot do this).
- **Light entities** in the entity lump are used: they give a glowing surface its lightstyle and its brightness. A light
  entity alone never makes a glint (a fill light in mid-air must not reflect as a floating orb): only glowing surfaces do,
  and a light near one only describes it.

### Decisions made while planning Phases 9 and 10 (veto if you disagree)

- **Two phases.** Phase 9 finds the glint sources and lists them per probe, with a console listing and no pixel change
  (like Phase 1); Phase 10 shades them on models. Each fits one session.
- **Visibility comes from the probes.** A probe lists the sources it has a clear line to (PVS, then a trace); an entity
  takes the sources of its two probes (J). An entity that the probe's origin sees past a pillar gets the glint anyway: the
  same approximation the probe reflection makes. Without probes (`r_envprobe 0`) there are no glints.
- **The emission of a material is measured on the GPU** once per map (a 32 × 32 draw of `diffuse × clamp(luminance +
  bias)`, the programs' own emissive formula with the bias `EF_FULLBRIGHT` sets, read back),
  so every material kind (Quake palette textures, qsmat images, alias skins) works the same way. It is the same quantity
  the programs write to their emissive output, which is what the probe bake boosts.
- **A source is a sphere with the face's area** (`radius = √(area / π)`) and the texture's average emission as radiance,
  so a lamp texture where a tenth of the texels glow gives a tenth of the light. Neighboring faces of one material are
  merged, so a lamp built from six faces is one source, not six.
- **Light link:** a `_surface` light (ericw-tools) whose texture matches wins; otherwise the nearest light entity within 96
  units with a clear line. Brightness factor `light / 300` clamped to 0.25..4; without a link, style 0 and factor 1.
- **At most 8 glints per draw**, the strongest for the entity's position, chosen on the CPU per draw. 32 sources per probe.
- **Glint brightness** = emission × factor × current style value / 12 × `r_envprobe_glints` (default 8, judged in the
  browser, 0 = off), with the source's facing (a face lights only its front side). Fresnel with `ENTITY_F0`. Not dimmed by
  the top-down shadow or specular occlusion: a lamp the probe sees is a lamp.

### Decisions made with the developer for Phase 11 (2026-12-06)

- **Problem:** everything a probe gives goes through the mirror direction and, on the world, through the specular map
  (`reflectionWeight = fresnel × specIntensity × strength`). A surface without a spec map shows nothing of its
  surroundings, and models only use the probe for their highlight: their ambient light is still the flat `LightPoint`
  color, the same from every side. The developer wants the surroundings to show more, and to tune it per material.
- **Light from all directions, as an ambient cube** (Source's six-color "ambient cube", the existing convention for this):
  each bake gets six colors, the light a white surface facing +X, −X, +Y, −Y, +Z, −Z would receive from the probe's
  picture. ericw-tools' BSPX `LIGHTGRID_OCTREE` (FTE) was considered: it stores a color per point, not per direction, so it
  cannot give the side facing a red wall its red.
- **Models: cvars only.** All models (alias, mesh, player, skeletal, the view model) take the ambient cube, scaled by one
  cvar; their roughness and F0 stay per model kind. No qsmat keys for models in this phase.
- **World surfaces: a per-material add-on.** A new qsmat key `environmentLight` (0 to 1) adds the diffuse color × the
  ambient cube along the (bumped) normal, dimmed by specular occlusion (K). It counts light the lightmap already has, which
  is why it is opt-in: 0 by default; a cvar gives the value for materials without the key.
- **Reflection without a spec map: a floor key.** A new qsmat key `reflectionFloor` (0 to 1): the world's reflection weight
  is `max(spec map, floor)` instead of the spec map alone. `reflectivity` keeps meaning F0, so existing materials look the
  same. A cvar gives the floor for materials without the key, default 0 (today's picture). (Removed in Phase 14 with its
  cvar: the specular map no longer gates the reflection, so there is nothing to escape; see V.)

### Decisions made while planning Phase 11 (veto if you disagree)

- **Names:** qsmat `environmentLight` and `reflectionFloor`; cvars `r_envprobe_ambient` (models, default 1),
  `r_envprobe_environment` (world default of `environmentLight`, 0), `r_envprobe_reflection_floor` (world default of
  `reflectionFloor`, 0). A material key always wins over its cvar, also when it is 0.
- **The cube is computed on the GPU and read back without a stall.** After a bake's filter, a 6 × 1 draw integrates the
  scratch cube (its 8 × 8 box-filtered mip, cosine-weighted, per axis) and `readPixels` writes it into a pixel-pack buffer
  behind a fence; `EnvProbeBaker.Step` polls the fence and copies the six colors when it signals, a frame or two later.
  Until then a bake's cube is all zero, which the shaders take as "no ambient cube" (models keep their flat ambient, the
  add-on adds nothing). A synchronous `readPixels` would stall the GPU once per finished bake, and re-bakes run during play.
- **The cube is kept with its bake:** `EnvProbeVariantCache` stores the cube map and its six colors together, so switching
  back to a kept bake (Phase 4) shows its own ambient cube, and nothing has to be measured again.
- **Models keep `LightPoint`'s brightness; the probe gives direction and color.** The ambient term becomes
  `uAmbientLight × ratio`, `ratio = cube(N) / luminance(average of the six)`, per channel, clamped to
  `AMBIENT_MAX_RATIO` (4). Normalized by luminance, not per channel, so a model in a red room turns red; per channel would
  cancel the room's color and keep only the differences between sides. The shade term (`vLightDot × uShadeLight`, the
  nearest light's direction) stays as it is.
- **The world add-on is absolute, not a ratio:** `diffuse × cube(N) × occlusion × environmentLight × r_envprobe_strength`,
  before gamma, not shadowed, not added to bloom (it is diffuse light, not a reflection).
- **The floor works on every brush surface,** also a Quake material without a deluxemap (where the dot-lighting branch,
  and with it the spec map, is skipped): applied after that branch, against the flat normal there.
- **No new sampler:** the cube is twelve `vec3` uniforms (six per probe), so `brush` stays at 16 samplers.
- **Debug:** `r_envprobe_debug 4` shows the ambient cube along the normal on world surfaces; `r_envprobe_list` prints each
  probe's six colors and their average.

### Decisions made with the developer for Phase 12 (2026-12-06)

- **Problem:** a reflection must change with where the camera is, the way a mirror does: walk along a glossy floor and the
  reflected wall stays attached to the real wall. Box projection (D) was meant to do that, but in practice it does not:
  - `EnvProbePlacement.ProjectionBox` takes the box from six traces, and every client trace stops `DIST_EPSILON` (0.03125)
    short of what it hits (`Hull.ts`, `BrushTrace`). The floor, the walls and the ceiling that bound the box lie just outside
    it, and `boxProjectedDirection` returns the plain direction for any fragment outside the box. The surfaces that reflect
    most, the floors, get no correction at all: their reflection behaves as if the room were infinitely far away and slides
    with the camera.
  - Six axis traces fit Quake rooms poorly: a pillar or a step in front of the probe on one axis shrinks the box to it.
  - A leaf that takes a probe but lies outside its box (an alcove, the far end of an L-shaped room) gets no correction.
- **Fix the box and add a distance cube.** The box gets a margin, a fit from more directions and grows to the leafs the
  probe serves (Q). Each bake also stores how far from the probe each texel's surface is, and the shader refines the box's
  guess against those distances, so the reflection lines up in rooms of any shape and for fragments outside the box. This
  is the "distance impostor" of Szirmay-Kalos et al. ("Approximate Ray-Tracing on the GPU with Distance Impostors",
  Eurographics 2005), the existing technique for localized cube map reflections; the box (Lagarde and Zanuttini's
  parallax-corrected cube maps, 2012, as in Unreal's box reflection captures) stays as the first guess and as the fallback.

### Decisions made while planning Phase 12 (veto if you disagree)

- **The distance goes into the probe's alpha.** No sampler is free: `brush` samples exactly 16 textures, WebGL2's minimum.
  So the probe becomes `RGBA16F` (color plus distance) instead of `R11F_G11F_B10F`: twice the memory per probe and per kept
  bake (I). The distance is the same in every kept bake of one probe (lightstyles do not move walls); sharing it would need
  a sampler, so the copies are accepted.
- **Without `EXT_color_buffer_float`** (RGBA8 probes) there is no distance: box projection only, with the box fixes.
  `EnvProbes.bind` then writes `uEnvProbeParallax` 0. Logged with the LDR message that already prints.
- **Two refinement steps**, a fixed-point iteration (`PARALLAX_STEPS = 2`): two more cube reads per probe per fragment, four
  in the blend band. Judged in the browser; 3 if edges still swim.
- **Distance is read at mip 0** (`PARALLAX_LOD = 0`): sharp, so the seams of the room line up on a mirror. The filter
  writes the lobe's mean distance into every other level as it does for the color, so reading at the color's level on
  rough surfaces is a one-line change if edges tear there (browser judgement).
- **The sky is infinitely far.** The sky is drawn into the probe with the depth of the sky brush faces; with that, it would
  reflect as if painted on them. During a bake the sky draws without writing depth, so its texels keep the cleared depth
  1, which the compose turns into `PROBE_DISTANCE_INFINITE`; the shader takes the plain direction there, which is right for
  something infinitely far. Limit: world geometry behind a sky face (outside the sealed hull) then draws over the sky in the
  probe; Quake maps rarely have any.
- **Box fixes:** traced extents pushed out by `BOX_MARGIN = 1` unit; the box fitted from 26 directions (6 axes, 12 edges, 8
  corners), each half axis taking the median along that axis of the 9 hits whose direction points that way, so one pillar
  does not shrink it; then grown to contain the representative point of every leaf whose primary probe it is and that the
  probe has a clear line to (a leaf assigned by the "nearest of all" fallback does not stretch it into another room).
- **Cvar `r_envprobe_parallax`** (default 1): 0 = box only, today's shader with the box fixes. Debug mode 3 keeps meaning "no
  correction at all"; new mode 5 shows the baked distance along the corrected direction as bands (below).
- **Models, liquids and glass get it too:** they all sample through `sampleEnvProbe`. SSR is unchanged; its fallback lines
  up better with what it found on screen.

### Review of Phases 0 to 12 (2026-12-07)

Read against the code (the shaders, `lighting/`, `ReflectionHistory`, `MaterialBinder`, the display-list builders) and
measured offline: a scratch script loaded the BSPs in Node, ran the real `EnvProbePlacement` with the real client collision
(no GPU) and compared probe assignments. Phase 16 turns it into `scripts/measure-probe-seams.mts` (T). Findings, most
visible first:

1. **The zigzag on rough floors and walls is a probe seam along the BSP's cuts.** Every leaf binds its own pair (J). qbsp
   splits faces along node planes, so one floor is many fragments in different leafs, and the pairs of neighboring leafs
   differ. The metric: for every edge shared by two faces on the same plane and side, the weights (probe → weight, with
   the shader's blend function) of both sides at the edge's midpoint, half their L1 distance (the *jump*: 0 = the same
   probes, 1 = completely different ones). hw_doom (64 probes, 10,513 such edges): 8,512 under 0.05, 143 up to 0.25, 309 up
   to 0.75, **1,495 at 0.75 or more**; lqdm1 (41 probes, 3,787 edges): 374 at 0.75 or more. On 2,276 of hw_doom's
   differing edges one side has no secondary at all (`SECONDARY_MIN_CLEAR`). Rough surfaces show it most because their
   reflection is a smooth color, and another probe is another color. That is why Phase 12's two follow-ups (distance at
   the color's level, flattening the normal) changed nothing. On screen, `r_envprobe_debug 2` at the screenshot's spot
   should show the zigzag as color changes (not checked: no GPU run in that session).
   Alternatives measured with the same metric on hw_doom (edges with a jump of 0.75 or more / 0.25 to 0.75):

   | Assignment | Hard | Soft |
   | --- | ---: | ---: |
   | today: a pair per leaf, blended by distance | 1,495 | 309 |
   | per face, the two nearest probes with a clear line from the face | 571 | 1,560 |
   | box influence (a weight that fades over 64 units inside each side of the probe's box), 2 probes per face | 193 | 1,126 |
   | box influence, 4 probes per face | 25 | 635 |
   | box influence, every probe per pixel | 10 | 87 |
   | weights per vertex, interpolated by the rasterizer (T) | 0 by construction, except at T-junctions | |

   Box influence ignores walls. The share of weight that comes from probes without a clear line to the face (one trace
   from 4 units in front of the face's center: strict, so only good for comparing) rises from 43% today to 65% on hw_doom
   and from 15% to 39% on lqdm1, and Phase 12's projection boxes reach through doorways (lqdm1: a median of 26 probes
   would overlap a leaf). Box influence would bring back the other-room reflections of the Phase 2 follow-up. Weights per
   vertex take visibility from a trace per vertex and stay continuous: measured per leaf, the union of its vertices'
   probes (3 per vertex) is a median of 2 (hw_doom) to 5 (lqdm1), p99 8 to 13, max 16. The load cost in Node, without a
   PVS filter, 12 candidates per vertex: 0.6 s (lqdm1) to 2.6 s (hw_doom).
2. **A face listed by several leafs is drawn once per leaf**, and with the depth test `LESS` the first leaf of the
   front-to-back walk wins, so the pair a face takes depends on where the camera is: 1,910 of hw_doom's 11,979 faces are
   listed by more than one leaf, 999 of them by leafs with different pairs (lqdm1: 788 and 485). The draw layout predates
   this plan (`_buildWorldModelDisplayLists` pushes a face once per leaf that lists it); per-leaf probes made it visible.
   T fixes it with 1: the weights belong to the vertex, not to the leaf.
3. **Coverage on hw_doom.** With the automatic placement at its cap of 64, 32% of the vertices of hw_doom's faces see no
   probe at all (a trace from 8 units in front of the vertex, nudged 8 units toward the face's center); 11% with 128 probes
   (about 6% of those start points are in solid, a flaw of the scratch nudge). lqdm1: 2%. Such surfaces reflect the nearest
   probe through a wall today.
4. **`reflectivity 0` does not turn a world surface's reflection off.** `fresnelSchlickRoughness` rises to
   `max(1 - roughness, F0)` at grazing angles, 0.42 at the default roughness whatever F0 is, and `brush-shading.glsl`
   has no gate on F0 (liquids have one, `uReflection > 0.0`). The JSDoc of `BaseMaterial.reflectivity` and
   `docs/qsmat-format.md` promise it; SSR marches there too.
5. **Models march SSR on every fragment.** The gate is `fresnel × strength × r_envprobe_entities > SSR_MIN_WEIGHT` (0.02),
   and the Fresnel of `ENTITY_F0` never drops below 0.04: every model fragment, the view model's included, runs 24 steps
   and 4 refinements. `docs/reflections.md` says "mostly grazing fragments". World surfaces march where
   `roughness ≥ SSR_MAX_ROUGHNESS` (0.7) too, where the hit's confidence is 0.
6. **A bumped normal can mirror into the surface.** `reflect(-V, N)` with the normal map's N points below the face's
   plane at grazing views. The probe is then read below the floor, and SSR's first step lies behind the floor's own depth,
   within `SSR_THICKNESS`: the surface reflects itself from the last frame, sparkle on bumpy floors at grazing angles.
7. **Highlights and reflections are boosted like glow.** The probe compose and the history add `emissive ×
   r_envprobe_emissive`, but the emissive output also carries `specular × r_bloom_specular_strength` and `dlight ×
   r_bloom_dlight_strength` (0.33 each, written with `r_bloom 0` too), and in the history the reflection itself. With
   `r_envprobe_emissive 3` the highlights baked into a probe reflect about twice as bright as they are, and in SSR so do
   reflections and dynamically lit surfaces, so the hit and the probe disagree at the SSR fade.
8. **Glints are too faint to see** (the Phase 10 pass), partly by calibration. A source's radiance is its texture's
   average emission (LITE4: 0.37, the glowing texels averaged with the frame) over a sphere of the whole face's area, so a
   lamp where a tenth of the texels glow becomes a big dim sphere instead of a small bright one of the same power. And the
   lobe is not Karis' normalization: `sphereLightSpecular` evaluates D at the widened alpha, a second widening on top of
   the representative point, which equals `D(α) × (α / α')²` only at the peak (N claims it always does); the glint is
   blurrier than designed.
9. **Docs and status:** `## Status` called Phase 12 uncommitted; `docs/reflections.md` says models march "mostly grazing
   fragments" (5); the docs say `DEFAULT_REFLECTIVITY` is 0.04 (the code's 0.1 is temporary, Phase 17 settles it).

Checked and found sound: the cube face table and `faceDirection`, the filter's pdf and level choice, the ambient cube's
solid angles, the lifetimes of kept bakes and of the ambient readbacks, the bind cache (reset per frame, per bake and per
landed readback), the parallax fixed point, the box fixes, the zero trap of `EnvProbes.bind`.

Seen and left alone (recorded): rough probe levels average the sky's 65000 with wall distances, so the correction near
the sky fades to about the plain direction (harmless); the history's 2 × 2 average bleeds the view model's color into the
texel next to it; `EnvProbeBaker.#priority` decompresses a PVS per due probe per frame (only while probes are due, around a
map load); a liquid seen from below may take the probe of the air above (a batch takes its lowest leaf's): check in Phase 17.

### Decisions made with the developer (2026-12-07)

- **Four steps:** analyze, propose the fixes in this plan, fix, then tune the materials to the new features (Phase 17).
- **The seam fix is a probe atlas with as many probes per pixel as the spot needs**, not per-face pairs (they only soften
  the seams: 193 hard and 1,126 soft) and not leaving the seams. The developer chose it on the box-influence numbers;
  the leak measurement that followed (finding 1) moved the weights from boxes to vertices (T). Same storage, same goal.
  Veto if you disagree.

### Decisions made while planning the review's fixes, the atlas and the weights (2026-12-07; veto if you disagree)

- **Order:** Phase 13 the small fixes (4 to 9, each a few lines), Phase 15 the atlas (storage only, still the pair per
  leaf: the picture as before), Phase 16 the weights per vertex (the seam fix), Phase 17 tuning. The atlas comes first so
  that a wrong octahedral mapping shows on its own, not mixed up with new weights. (Numbers as renumbered on 2026-12-11,
  when Phase 14, the look, was put before the atlas.)
- **The atlas is one `TEXTURE_2D_ARRAY` of octahedral maps, a layer per probe.** WebGL2 has no cube map arrays; GLSL ES
  3.00 indexes sampler arrays with constant expressions only, so a loop cannot pick a cube; six layers per probe (cube
  faces) would pass the 256 layers WebGL2 guarantees at 43 probes and seam at every face edge. An octahedral map is one
  layer and seams only where the lower hemisphere folds (S).
- **Weights per vertex, from traces at load:** continuous across shared vertices whatever rule makes them, and the rule
  can respect walls (finding 1).
- **Per-probe data in an RGBA32F data texture** read with `texelFetch` by index: no uniform blocks in `GL.CreateProgram`
  yet, and per-draw uniform arrays for 8 probes would be about 80 vectors per draw change. The lightstyle textures are the
  precedent. Units: atlas 15, data 16, history 17; `brush` stays at 16 fragment samplers.
- **Models and brush entities take weights per draw from the CPU**, from the same function a vertex uses, at their
  lighting point.
- **Horizon (6): Russell's horizon occlusion** (Jeff Russell, Marmoset, "Horizon Occlusion for Normal Mapped
  Reflections", 2015): the reflection fades by `clamp(1 + HORIZON_FADE × dot(R, geometric normal), 0, 1)²`, and SSR marches
  along R bent just above the plane.
- **Glow boost (7):** the bake writes no bloom specular or dlight terms (exact). The history keeps them, documented: the
  emissive output cannot tell glow from highlight without a third attachment.
- **Glint sources by coverage (8):** the emission meter also returns the share of texels that glow; a source's area is
  scaled by it and its emission divided by it (the same power, a smaller and brighter sphere). The shader takes Karis'
  normalization. `r_envprobe_glints`' default is Phase 17's.

### Review of the look (2026-12-11)

The developer, after playing on the branch: "only medium good. The specularity got mixed in with cube map reflections and
it doesn't look good in game. I'm expecting more cube mapping and less 2000s specularity effects." Read against the code at
`ce5dab12` and the Hellwave materials (with the developer's uncommitted keys); no GPU run. The probes themselves (bake,
parallax, SSR, blending) are not the problem. The composition of a world surface is:

1. **The world kept its static highlight.** `include/brush-shading.glsl` shades a GGX lobe per lightstyle along the
   deluxemap's averaged direction (`styleSpecular`, `specularColor`), the DarkPlaces/Tenebrae gloss: a bright spot that
   slides with the view where no lamp is. Phase 3 replaced the static highlight of models with the probe (D); the world
   never got that step.
2. **That highlight has no Fresnel and grows with smoothness** ("Highlight calibration" below): the lobe peaks at
   `0.1111 / α²` of the lightmap, 1 at roughness 0.577, 9.4 at 0.33, 28 at 0.25, 1,111 at 0.1. The materials made smooth
   to show reflections got hot spots instead.
3. **The specular map gates the reflection** (`reflectionAmount = specIntensity`). The Doom pack's maps were painted as
   highlight intensity and are dark. Measured mean brightness (gray images): flat_flat5_4_s 0.05, metal_s 0.09, startan3_s 0.09,
   brown1_s 0.13, compspan_s 0.15, flat_floor4_8_s 0.27, rock_s 0.48, flat_cons1_1_s 0.50 (dev_glass_s 0.59). As a mask
   they cut the cube to a few percent.

Head-on peaks against the lit surface (the spec map at its mean, the probe about as bright as the lit wall):

| Material | Roughness | Static highlight | Cube reflection |
| --- | ---: | ---: | ---: |
| a spec-mapped material without keys (BROWN1) | 0.577 | 0.13 | 0.013 |
| METAL (F0 0.33) | 0.33 | 0.85 | 0.03 |
| FLAT_FLAT5_4 (F0 0.67, `lightSpecular` 0.25) | 0.25 | 0.36 | 0.034 |
| DEV_GLASS (F0 1, `lightSpecular` 0.5) | 0.1 | about 330, clips to white | 0.59 |

The highlight is 10 to 30 times the reflection. On top, at `r_envprobe_size 64` (levels 64 to 4, `lod = roughness × 4`) the
default roughness reads level 2.3, between 16 and 8 texels a face: a color wash, not a picture. A reflection shows a
recognizable picture only at roughness 0.25 and below. The developer's keys (`lightSpecular`, `reflectionFloor`,
`reflectivity` 0.33 to 0.67 on non-metals) read as work-arounds for this coupling, which U already suspected.

Also found: the world has **no dynamic-light highlight** at all. `BrushModelRenderer.renderWorld` writes
`uDynamicShadeLight` 0, so `dynSpecFactor` is 0; point lights add diffuse only. Brush entities and models have one. And
**a bake draws the static highlight into the probe**: no probe is bound while baking, so the world's lightstyle highlight
(and a static decoration's highlight to its nearest light), as seen from the probe's origin, ends up in the cube, where
every viewer sees it from the wrong place.

**The conventions** (checked in FTE's source at `/home/cr/Work/private/fteqw`): FTE's `defaultwall.glsl` adds
`texture(s_reflectmask).rgb × textureCube(s_reflectcube)`, a mask texture of its own, independent of the `SPECULAR`
(gloss) permutation, whose deluxemap highlight FTE keeps deliberately "not garish". DarkPlaces' `dpreflectcube` works the
same way, and so does Source's `$envmap` with `$envmapmask` and `$envmaptint` (FTE's HL2 plugin reads them). Source 1
world brushes have no light highlight at all; Unreal's static lights get their specular from reflection captures. On
lightmapped surfaces the cube map is the specular.

### Decisions made with the developer (2026-12-11)

- **The cube map is the specular.** Where a probe is bound, a world surface has no static (lightstyle) highlight, as
  models since Phase 3. The lamps come from the probe and SSR, at their place and shaped by roughness. `r_envprobe 0`
  keeps the old picture.
- **Dynamic lights keep a highlight** (they are not in the probe), with Fresnel and without the peak boost.
- **A reflection mask of its own:** a new qsmat key `reflectmask` (FTE's name). The specular map no longer gates the
  reflection; `reflectivity` stays the head-on strength (F0).
- **Opt-in:** only materials that set `reflectivity` reflect, at first. The developer wants to try it activated on every
  surface ("probably not great"): a cvar does that.
- **Glints are parked:** off by default, the code stays.
- **Order:** this is Phase 14, before the atlas; Phase 17 stays the full tuning session.
- **The dynamic light's direction is fixed in Phase 14** (asked during the phase). `uDynamicLightVec` holds the light's
  world position, and both vertex chunks built `normalize(worldPos - uDynamicLightVec)`, so the diffuse term of a dynamic
  light lit a model's and a brush entity's side turned away from it. Now `normalize(uDynamicLightVec - worldPos)`; the
  static `uLightVec` (the point below the entity) was right and stays.
- **Starting values for the six materials** (after the headless look): `reflectivity` from U's guide, the dead
  `reflectionFloor` keys removed, everything else kept (Phase 14's log has the table). Written into `data/hellwave`
  uncommitted; the developer judges them in their own browser.

### Decisions made while planning Phase 14 (veto if you disagree)

- **The mask takes the specular map's sampler.** `brush` samples 16 textures in its fragment shader, WebGL2's guaranteed
  minimum (guarded by the sampler budget test), and the atlas (S) keeps it at 16. `MaterialBinder` binds a material's
  `reflectmask`, if it has one, on the `tSpecular` unit instead of its `specular` map and tells the shader with
  `uReflectMask`. A material with both keys gives its remaining highlights (the fallback without a probe, dynamic lights)
  the mask too. Rejected: a 17th sampler (over the minimum), packing both into one texture at load (a GPU pass or canvas
  work per pair, a cache per pair, resampling different sizes) for a case no material has yet.
- **The mask counts by its luminance** (a gray image expected; FTE's are RGB). Colored reflections stay a non-goal.
- **`reflectionFloor` goes, with `r_envprobe_reflection_floor` and `uReflectionFloor`.** Its only job was to let a
  reflection escape a dark specular map. A material file that still has the key loads and ignores it. **`lightSpecular`
  stays**: it scales the analytic highlights that remain. `DEFAULT_REFLECTIVITY` goes (there is no default F0 any more).
- **Two tuning cvars for materials without the key**, both on every brush surface (stock Quake textures included):
  `r_envprobe_reflectivity` (F0, default 0 = opt-in only; 0.04 turns reflections on everywhere) and `r_envprobe_roughness`
  (default 0.577, `DEFAULT_ROUGHNESS`), so the global test can be tried sharp; at 0.577 it would be judged on a wash.
  Archived, not cheats; Phase 17 decides whether they stay.
- **No highlight in a bake:** a frame uniform `uStaticHighlight`, 0 under `ENV_PROBE_BAKE_UNIFORMS` (the pattern of
  `uSSR`). It gates the world's lightstyle highlight and the models' highlight to their nearest light, which then show only
  where no probe is bound and outside a bake.
- **The dynamic-light highlight is physically normalized:** `ggxSpecular = π × D × Vis × F × N·L` (GGX, height-correlated
  Smith, Schlick on V·H), in the units the diffuse light uses here, so the light's own color scales it. A reflecting
  material takes its `reflectivity` and mask; any other `DIELECTRIC_F0` (0.04) and its specular map. At the default
  roughness, head-on, that is about 0.09 of the light where today's lobe gives 1.
- **Not changed:** liquids (`_qs_waterreflection`, their own `uReflection`), the models' probe reflection (`ENTITY_F0`),
  SSR, occlusion, parallax, `environmentLight` (the session judges it), bloom (`(specularColor + reflection) ×
  uBloomSpecularScale`: with the static highlight gone, reflections and dynamic highlights feed it).
- **Glints parked** = `r_envprobe_glints` default 0. The per-map source build (about 80 ms on hw_doom, Phase 9) still
  runs; skipping it is not worth a phase step.
- **The phase ends with a look on a real GPU,** with the developer's go: a headless before/after pass, then the developer
  in their own browser (the global test, starting values for the six materials that set `reflectivity`).

### Decisions made while planning (veto if you disagree)

- **One probe per leaf, no blending.** Like Source and FTE's `SURFENVMAP`: a surface takes the probe of its leaf,
  an entity the probe of the leaf of its lighting point. Seams where neighboring leafs use different probes are
  softened by box projection. Blending two probes is a later refinement. (Superseded in Phase 7, see J.)
- **Box projection (parallax correction) is a shading approximation, not a map query.** The box comes from six BSP
  traces out of the probe origin. The architecture rule against AABB and ray-box tests applies to collision,
  visibility and spatial queries on the map; this is the standard reflection proxy and decides nothing about the map.
- **Bake content:** sky, opaque world, the opaque static entities (torches, flames: `static_entities` with
  `MOVETYPE_NONE`) and brush entities (doors, plats) where they are at bake time, world liquids. No monsters, players,
  items, sprites, particles, decals, coronas, glass or view model.
- **Bake lighting:** no dynamic lights, no shadows, no fog, gamma 1. Each lightstyle at the average brightness of its
  string, so a flickering light is baked once at its mean and never triggers a re-bake.
- **HDR probes:** baked into RGBA16F, stored as `R11F_G11F_B10F` with a GGX-prefiltered mip chain, glowing surfaces
  added again at `r_envprobe_emissive` times their emissive output. Lamps reflect brighter than the walls, and the
  reflection's overshoot goes to the emissive output (bloom) like the specular does today. Without
  `EXT_color_buffer_float` probes are RGBA8 and lamps clip at 1 (logged once).
- **Highlight calibration:** the GGX lobe is scaled so a material at the default roughness keeps the peak brightness
  of today's `pow(N·H, 16.0)`; sharper materials get brighter, rougher dimmer (energy). The analytic highlights get
  no Fresnel factor (the spec maps were painted against the old look; F0 0.04 would make them 25 times dimmer).
  (Phase 14: this is what made the picture read as 2000s specular. Where a probe is bound the world has no static
  highlight any more; the calibration stays only for the fallback without a probe. Dynamic lights take a Fresnel-weighted,
  physically normalized lobe. See "Review of the look" and V.)
- **Models:** with a probe, the static highlight from the one nearest light is replaced by the probe's reflection
  (light from every lamp the probe sees). The dynamic-light highlight stays analytic. Without a probe (`r_envprobe 0`,
  not baked yet) the old static highlight stays.
- **Initial bake is time-sliced too:** one probe (six faces) per frame after the map starts, reflections appear
  within about a second. Re-bakes run at one face per frame.

## Goals

- Roughness and reflectivity per qsmat material; GGX highlights shaped by roughness.
- Reflection probes: placed from `env_cubemap` or automatically, baked in the engine at runtime in HDR, prefiltered by
  roughness, box-projected, sampled by world surfaces, brush entities and models.
- Glowing surfaces (luminance, fullbright, sky) reflect brighter than lit walls and feed bloom.
- Probes re-bake without a hitch when a lightstyle they see changes (switched lights), spread over frames.
- Liquids reflect when the map or the material asks, Fresnel-weighted against refraction.
- SSR on liquids and glass, with the probe as the fallback for rays that miss.
- Smooth transitions between neighboring probes, on surfaces and on models (Phase 7).
- Reflections dimmed where a surface is darker than the probe's surroundings: specular occlusion (Phase 7).
- SSR on every reflecting surface (world, brush entities, models, liquids, glass), from one history of the previous
  frame (Phase 8).
- Glowing surfaces and decorations of a map reflect on models (the view model included) as sharp glints at their real
  position and brightness, flickering with their lightstyle (Phases 9 and 10). (Parked in Phase 14.)
- Models lit by their surroundings from every side, colored by what is around them (Phase 11).
- Two qsmat keys to tune the world with: light from the surroundings (`environmentLight`) and a reflection that does not
  need a spec map (`reflectionFloor`), each with a cvar for materials without the key (Phase 11; `reflectionFloor` removed
  in Phase 14).
- Reflections that move with the camera the way a mirror does, on floors and walls too and in rooms that are not boxes:
  the reflected wall stays attached to the real one (Phase 12).
- No seams between probes along the BSP's cuts of a surface, and a face reflects the same from every camera position
  (Phases 15 and 16).
- The review's small fixes: `reflectivity 0` is off, SSR marches only where it can show, bumped normals do not mirror into
  the surface, probes and glints at their true brightness (Phase 13).
- Cube mapping, not 2000s gloss: where a probe is bound, a world surface's specular is its reflection (probe and SSR),
  masked by its own `reflectmask` and only on materials that ask for it; no lightmap highlight, none baked into probes;
  dynamic lights keep a Fresnel-weighted highlight. A cvar tries reflections on every surface (Phase 14).
- Defaults and the Hellwave materials tuned in one session with the developer (Phase 17).
- Works for every BSP format the engine loads (it only uses `BrushModel`, PVS and traces).
- Every part can be switched off by a cvar; off = today's picture (Phase 0's highlight shape and Phase 14's dynamic-light
  highlight aside).

## Non-goals (this pass)

- A G-buffer (normal, roughness or specular attachments) and a deferred reflection pass.
- More than two probes per surface; crossfading a re-baked probe or an entity that changes probes.
- Reflecting what the current frame draws on opaque surfaces: the history is one frame old.
- Roughness or reflectivity maps (texture channels); this pass has one scalar per material.
- Prebaked cubemap files (FTE's `textures/env/MAPNAME_X_Y_Z`), the `ENVMAP`/`SURFENVMAP` BSPX lumps, the `size` key
  of `env_cubemap` (read and ignored, documented).
- Monsters, players, items or dynamic lights in probes; probes that follow moving objects.
- An HDR scene buffer or tone mapping.
- Reflections on sprites, particles, decals.
- Glints (Phases 9 and 10): on world surfaces, liquids and glass (a later round; world surfaces already have the deluxemap
  highlight); from dynamic lights, the sky or a sun (`_sunlight`), liquids (lava) or brush entities (doors move); from
  BSP38 `SURF_LIGHT` faces (with `baseq2`); a qsmat key for a material's glow strength; glints occluded per entity rather
  than per probe.
- Phase 11: qsmat keys on models (they keep per-kind constants and cvars); the ambient cube on liquids; spherical harmonics
  (six colors are enough at probe size 64); reshaping the lightmap by the cube on bumped surfaces (the lightmap stays the
  world's brightness); the ambient cube from dynamic lights.
- Phase 12: showing what the probe cannot see (a surface hidden from the probe's origin reflects what the probe sees in
  that direction); one distance shared by the kept bakes of a probe (needs a sampler); a secant or linear search with more
  steps; parallax for the ambient cube; distances on LDR probes.
- Phases 13 to 17: influence volumes placed by mappers (a box key on `env_cubemap`); visibility per pixel; the
  T-junction cracks of the per-vertex weights (the only seams left, measured by the script); separating glow from highlight
  in the history (a third attachment); colored F0 for metals.
- Phase 14: colored reflect masks (FTE's RGB `reflectmask` counts by its luminance) and Source's `$envmaptint`; a 17th
  sampler or packing the specular map and the mask into one texture; a Source-style mode without Fresnel; a dynamic-light
  highlight on the world (it never had one); work on glints beyond parking them; skipping the glint source build while
  they are off; new reflect mask images for the Doom pack.

## Design

### A. Material data and the GGX highlight (Phase 0)

- `BaseMaterial` (`Materials.ts`) gets `roughness: number | null = null` and `reflectivity: number | null = null`,
  JSDoc like `refraction`. `null` means the default.
- `MaterialDefinition` (`QSMatLoader.ts`) gets `roughness?: number` and `reflectivity?: number`;
  `QSMatLoader.applySurfaceParameters` clamps finite values: roughness to `[0.05, 1]`, reflectivity to `[0, 1]`,
  skips the rest (same pattern as `alpha`).
- New exported constants in `Materials.ts`: `DEFAULT_ROUGHNESS = 0.577` (the GGX roughness of Blinn-Phong exponent
  16: α² = 2 / (n + 2), roughness = √α) and `DEFAULT_REFLECTIVITY = 0.04`.
- `MaterialBinder` sets two new uniforms on every bind, `uRoughness` and `uReflectivity` (both `#bindPBR` and
  `#bindQuake`), from the material or the defaults. A Quake material keeps its black specular map, so it still shows
  neither highlight nor reflection.
- New chunk `shaders/include/specular.glsl` (follow `shader-chunks`):
  ```glsl
  // α² of the default roughness (0.577): its lobe peaks at 1, like the old pow(N·H, 16.0).
  const float GGX_REFERENCE_ALPHA2 = 0.1111;
  float ggxLobe(float NdotH, float roughness);   // a = r*r; a2 = a*a; d = NdotH*NdotH*(a2-1)+1;
                                                  // return GGX_REFERENCE_ALPHA2 * a2 / (d*d);  peak = REF / a2
  vec4 ggxLobe4(vec4 NdotH, float roughness);    // the same per lightstyle
  float fresnelSchlickRoughness(float NdotV, float F0, float roughness);
                                                  // F0 + (max(1 - roughness, F0) - F0) * pow(1 - NdotV, 5)
  ```
  Clamp `NdotH` to `[0, 1]` before use.
- `brush-shading.glsl`: `styleSpecular = specIntensity * ggxLobe4(styleNdotH, uRoughness)` and
  `dynSpecFactor = specIntensity * ggxLobe(dot(N, dynH), uRoughness) * dynamicStrength`. Add `uRoughness`,
  `uReflectivity` to `brush` and `brush-refract` in `ShaderPrograms.ts`.
- `entity-lighting.glsl`: `computeEntityLighting(float roughness, float specularIntensity, ...)` with `ggxLobe`.
  The per-program constants become roughness and a peak-preserving intensity (old intensity × α²(n) / 0.1111):

  | Program | old exponent / intensity | roughness / intensity |
  | --- | --- | --- |
  | `alias` | 64 / 0.125 | 0.417 / 0.034 |
  | `mesh`, `player`, `skeletal` | 24 / 0.25 | 0.527 / 0.173 |

### B. Probe set: placement and assignment (Phase 1)

New files under `source/engine/client/renderer/lighting/`:

- `EnvProbePlacement.ts`: pure logic, no GL, no globals. Takes the world through an interface so tests can hand it
  a tiny BSP (`test/support/bspTree.ts`):
  ```ts
  export interface EnvProbeWorld {
    readonly mins: Vector;
    readonly maxs: Vector;
    readonly leafCount: number;
    pointContents(point: Vector): content;
    leafOfPoint(point: Vector): number;
    /** Fraction of the segment that is free (1 = clear). */
    traceFraction(start: Vector, end: Vector): number;
    /** Whether `leaf` is in the PVS of `fromLeaf`. */
    isRevealed(fromLeaf: number, leaf: number): boolean;
    /** A point inside the leaf, `null` for a solid leaf (see representative point below). */
    representativePoint(leaf: number): Vector | null;
    /** The styles of the faces of a leaf (marksurfaces), 255 and above excluded. */
    faceStylesOfLeaf(leaf: number): Iterable<number>;
  }
  export interface EnvProbeSite { readonly origin: Vector; readonly fromEntity: boolean; }
  export class EnvProbePlacement {
    static FromEntities(entities: Iterable<Record<string, string>>): EnvProbeSite[];  // classname env_cubemap, origin
    static Automatic(world: EnvProbeWorld, spacing: number, maxProbes: number): EnvProbeSite[];
    static ProjectionBox(world: EnvProbeWorld, origin: Vector, reach: number): { mins: Vector; maxs: Vector };
    static AssignLeafs(world: EnvProbeWorld, probes: readonly EnvProbe[]): Int16Array;   // -1 = none
    static StyleMask(world: EnvProbeWorld, probeLeaf: number): Uint32Array;            // 2 words = 64 bits
  }
  ```
  - **Automatic:** grid points over `mins..maxs` at `spacing`, offset by half a step. Keep a point when its contents
    are `CONTENT_EMPTY` or `CONTENT_WATER` and all six axis traces of `MIN_WALL_DISTANCE` (24) are clear. More than
    `maxProbes`: spacing × 1.25 and start over (at most 10 rounds, then keep the first `maxProbes`). Then
    coverage: each leaf that has faces and no probe in its PVS gets a probe at its representative point, in leaf
    order, while the budget lasts. Deterministic: same map, same probes.
  - **Representative point of a leaf:** the center of its bounds when `leafOfPoint(center) === leaf`, otherwise the
    average of its faces' centers moved 4 units along each face's normal into the leaf; `null` for a solid leaf.
  - **ProjectionBox:** six axis traces of `reach` (4096) from the origin; the box spans the hit points. The shader
    falls back to the plain direction where a fragment is outside it.
  - **AssignLeafs:** for every non-solid leaf: candidates are the probes whose leaf is revealed from it, ordered by
    distance from its representative point; the first with a clear trace wins, else the nearest candidate, else the
    nearest probe with a clear trace among all, else the nearest of all. Distance only ranks candidates the PVS and a
    trace already selected. Trace in order and stop at the first clear one (cost: measure the load time on the
    biggest map, `hw_beach`).
  - **StyleMask:** the bits of every style on the faces of the leafs revealed from the probe's leaf.
- `EnvProbes.ts`: the probe set of the current map (static facade like `ShadowMap`), owns placement results, the
  probe textures (Phase 2) and the binding API:
  ```ts
  export interface EnvProbe {
    readonly origin: Vector; readonly leaf: number;
    readonly boxMins: Vector; readonly boxMaxs: Vector;
    readonly styleMask: Uint32Array;
    readonly fromEntity: boolean;
    texture: GLCubeTexture | null;   // Phase 2
    baked: boolean;                  // Phase 2
  }
  class EnvProbes {
    static readonly probes: EnvProbe[];
    static NewMap(worldmodel: BrushModel): void;    // place, box, assign, style masks; from R.NewMap
    static Clear(): void;                           // from R.ClearAll; frees textures
    static probeOfLeaf(leaf: number): number;       // -1 = none
    static probeOfBatch(batch: WorldSurfaceBatch): number;
    static probeOfEntity(entity: ClientEdict): number;
  }
  ```
  `probeOfBatch` uses a `Map<WorldSurfaceBatch, number>` built in `NewMap`: the probe of the lowest-index leaf that
  lists the batch in `turbulentChains` or `transparentBatches`. `probeOfEntity` looks up the leaf of
  `EntityLighting.GetEntityLightSamplePoint(entity)` (`worldmodel.getLeafIndexForPoint`); reuse a scratch vector,
  this runs per entity per frame.
- The world adapter (`EnvProbeWorld` over `BrushModel` + `clientCollision`) lives in `EnvProbes.ts`.
- Worldspawn `_qs_envprobe_spacing` overrides `r_envprobe_spacing` for a map.
- Console command `r_envprobe_list`: index, origin, source (entity or auto), leaf, box size, style bits, baked.
- **id1 entity definition** (game code, a separate repository: commit with `submodule-aware-commit`). In
  `source/game/id1/entity/props/Misc.ts`, next to `FogEntity`:
  ```ts
  /**
   * QUAKED env_cubemap (0 0.5 1) (-8 -8 -8) (8 8 8)
   * A reflection probe: the engine bakes what is seen from here into a cube map that nearby surfaces reflect.
   * Place one in the middle of every room or area with reflective surfaces, about eye height, away from walls.
   * A map with at least one env_cubemap gets no automatically placed probes.
   *
   * Fields:
   *  - size - Ignored (FTE reads it as the cube map resolution; the engine uses r_envprobe_size).
   */
  @serializableObject
  export class EnvCubemapEntity extends NullEntity {
    static classname = 'env_cubemap';
  }
  ```
  `NullEntity.spawn()` removes it on the server; the client reads it from the entity lump. Register it in id1's
  `GameAPI.ts` entity list like `miscProps.FogEntity`. Ask before touching Hellwave; it does not need it for this
  plan.

### C. Baking (Phase 2)

New `EnvProbeBaker.ts` (static facade) and two programs.

- **Formats.** At `gl.ready`, `gl.getExtension('EXT_color_buffer_float')`. With it: scene and scratch cube
  `RGBA16F`, probes `R11F_G11F_B10F`. Without: all `RGBA8`, print once that reflections are LDR.
- **`RenderTarget` grows a color format**: `TextureAttachmentDescriptor.format?: 'rgba8' | 'rgba16f'` (default
  `rgba8`), honored for textures and renderbuffers, and `attachColorCubeFace(texture: WebGLTexture, face: number,
  level: number)` next to `attachDepthCubeFace` (sets `drawBuffers([COLOR_ATTACHMENT0])`). Update the
  `RenderTarget` JSDoc.
- **Resources** (created on first bake, sized by `r_envprobe_size`, recreated when it changes):
  - `bakeTarget`: color `[rgba16f, rgba16f]` (color, emissive), depth renderbuffer, `size × size`.
  - `cubeTarget`: no owned attachments, faces attached per draw.
  - `scratchCube`: `GLCubeTexture`, RGBA16F, full mip chain (`texStorage2D` with `log2(size) + 1` levels).
  - per probe: `GLCubeTexture`, `texStorage2D(TEXTURE_CUBE_MAP, levels, format, size, size)` with
    `levels = log2(size) - 1` (down to 4×4), `LINEAR_MIPMAP_LINEAR`, `TEXTURE_MAX_LEVEL = levels - 1`.
  - `DefaultTextures.blackCube`: 1×1 RGBA8 black cube, bound when there is no probe.
- **One face** (`EnvProbeBaker.#renderFace(probe, face)`):
  1. Save `Camera.refdef` (`vieworg`, `viewangles`, `fov_x`, `fov_y`, `vrect`), `Camera.perspective[0]` and `[5]`,
     `Visibility.viewleaf`.
  2. Set `vieworg` to the probe origin, `viewangles` from the face table above, fov 90 × 90, `vrect` to the size;
     `Camera.UpdateProjection(90, 1)`, `UpdateViewVectors()`, `SetFrustum()`, `UpdateMatrices()`.
  3. `Visibility.viewleaf = probe.leaf; Visibility.oldviewleaf = null; Visibility.MarkLeafs()`.
  4. Bind `bakeTarget` (`Frame.beginPass('envprobe-scene', bakeTarget)`), viewport, clear color and depth.
  5. `FrameUniforms.Upload(ENV_PROBE_BAKE_UNIFORMS)`: new optional parameter
     `{ gamma: number; fog: boolean; shadows: boolean; pointLights: boolean }`; the bake passes gamma 1, fog off
     (mode -1), top-down and point shadows off and point light radii 0. Without it, the cvars as today.
  6. `R.RenderProbeScene(entities)`: new method in `R` that draws, in order: `SkyBox.Draw()`, the world opaque pass,
     `R.DrawEntities(entities)` (opaque pass only; split out of `DrawEntitiesOnList`, which then calls it with
     `getVisibleEntities()`), and the world turbulent chains without refraction or depth fog. Entities: the static
     entities that are not free, have a model, no `EF_NODRAW`, `updatecount > 0` and `MOVETYPE_NONE`, plus the
     entities whose model is a brush submodel.
  7. Compose (`Frame.beginPass('envprobe-compose', cubeTarget, bakeColor, [bakeEmissive])`): attach
     `scratchCube` face, level 0; program `envprobe-compose` writes `color + emissive * r_envprobe_emissive`.
  8. Restore everything from 1., set `Visibility.oldviewleaf = null` (the view re-marks), `RenderTarget.unbind()`.
     `R.SetupGL` uploads the frame uniforms again.
- **Filter** (after the sixth face, same frame): `gl.generateMipmap` on `scratchCube`; for every probe level L and
  face, attach the probe's face at level L to `cubeTarget`, viewport `size >> L`, draw `envprobe-filter`:
  roughness `L / (levels - 1)`; level 0 is a straight copy; other levels GGX-importance-sample 32 Hammersley
  directions around N = V = R and read `scratchCube` with `textureLod` at the source level from the sample's pdf
  (filtered importance sampling: `lod = 0.5 * log2(Ωs / Ωp)`, `Ωs = 1 / (32 * pdf)`,
  `Ωp = 4π / (6 * size²)`). The texel's direction comes from the face and the texel center, following the
  same GL table. The probe is only written here, all at once, so a half-baked probe is never seen.
- **Bake state that the passes read.** `EnvProbeBaker.baking` (read-only getter, true only inside
  `#renderFace`), read in exactly these places, each with a comment:
  - `EntityLighting.CalculateLightValues`: no dlights, no smoothing (return the raw sampled values).
  - `BrushModelRenderer._setupBrushShaderCommon`: `DefaultTextures.null_texture` for `tDlight`.
  - The turbulent world pass: no refraction, no `_qs_waterfog`, no PostProcess scene inputs bound.
  - `EnvProbes` binding: always "no probe", so no probe reflects another one.
- **Lightstyles during a bake:** `LightStyles.BeginBake(styles: readonly string[])` saves `lightstylevalue_a/_b`,
  sets both to `LightStyles.BakedValue(style)` per slot and uploads; `LightStyles.EndBake()` restores and uploads.
  `BakedValue` is pure: the average of `charCode - 97` over the string, rounded; `''` is 12; `r_fullbright` makes all
  12. `LightSampler` reads the arrays, so models in the bake are lit the same way.
- **Where it runs:** `R.RenderView` calls `EnvProbeBaker.Step()` first, before `RenderStats.Reset()` and the
  clear, inside `FrameProfiler.begin('env probes')`. That is after `ScreenFrame.Prepare` (view final, lightstyles
  animated) and before any GL state of the frame.
- **Initial bake:** after `EnvProbes.NewMap`, every probe is dirty. `Step()` bakes one whole probe per frame
  (`INITIAL_FACES_PER_FRAME = 6`) until none is unbaked, then `r_envprobe_faces` faces per frame (default 1) for
  re-bakes. Order: probes whose leaf is in the view's PVS first, then by distance to the view.

### D. Shading with probes (Phases 2 and 3)

- New chunk `shaders/include/envprobe.glsl`:
  ```glsl
  uniform samplerCube tEnvProbe;
  uniform vec4 uProbeOrigin;      // xyz origin, w = 1 when a probe is bound, 0 for none
  uniform vec3 uProbeBoxMins;
  uniform vec3 uProbeBoxMaxs;
  uniform float uProbeMaxLod;     // levels - 1
  uniform float uEnvProbeStrength; // r_envprobe_strength
  uniform int uEnvProbeDebug;     // r_envprobe_debug
  vec3 boxProjectedDirection(vec3 worldPos, vec3 R);   // the plain R when worldPos is outside the box
  vec3 sampleEnvProbe(vec3 worldPos, vec3 N, vec3 V, float roughness);
       // R = reflect(-V, N); textureLod(tEnvProbe, boxProjectedDirection(worldPos, R), roughness * uProbeMaxLod)
       // vec3(0) when uProbeOrigin.w == 0 (a uniform branch, free)
  ```
  Box projection: `t = max((boxMaxs - p) / R, (boxMins - p) / R)`, `dist = min(t.x, t.y, t.z)`,
  direction `p + R * dist - origin`; guard divisions with `sign(R) * max(abs(R), 1e-4)`.
- `EnvProbes.bind(program, probeIndex)` sets the uniforms and binds the cube (or `blackCube`) to
  `program.tEnvProbe`; it remembers the last probe per program and skips a repeat bind until `EnvProbes.resetBinds()`
  at the start of each pass. Add `tEnvProbe` at index 15 and the uniforms to the programs `brush`, `brush-refract`,
  `turbulent`, `alias`, `mesh`, `player`, `skeletal` (pad texture lists with `null`).
- **World (Phase 2):** `renderWorld` binds `probeOfLeaf(leaf)` before a leaf's chains; the transparent world pass and
  turbulent chains `probeOfBatch(batch)`; brush entities `probeOfEntity(entity)` once per entity.
  `brush-shading.glsl`, inside `uPerformDotLighting`:
  ```glsl
  float NdotV = max(dot(N, V), 0.0);
  vec3 reflection = sampleEnvProbe(vWorldPos, N, V, uRoughness)
                  * fresnelSchlickRoughness(NdotV, uReflectivity, uRoughness) * specIntensity * uEnvProbeStrength;
  ```
  added to `finalColor` before gamma and fog, and `reflection * uBloomSpecularScale` to the emissive like the
  specular. Probe values are in the same units as the lit color (baked at gamma 1), so they go in before `pow`.
- **Models (Phase 3):** `computeEntityLighting` gains the probe: with a probe bound, the static highlight term
  (`ggxLobe(specDot) * uShadeLight * shadow`) is replaced by
  `sampleEnvProbe(vWorldPos, N, V, roughness) * fresnelSchlickRoughness(NdotV, ENTITY_F0, roughness) * shadow *
  uEnvProbeStrength * uEnvProbeEntities` (`ENTITY_F0 = 0.04`, `uEnvProbeEntities` from `r_envprobe_entities`). The
  dynamic highlight stays. Bind per entity in `AliasModelRenderer`, `MeshModelRenderer`, `SkeletalModelRenderer`
  (player and character programs included).
- **Debug** (`r_envprobe_debug`): `1` = mirror: every reflecting surface shows the raw probe at roughness 0 and full
  weight (checks orientation and box projection); `2` = tint each surface by a hash of its probe index (checks
  assignment); `3` = no box projection.

### E. Re-baking on lightstyle changes (Phase 4)

- `EnvProbeSchedule.ts`: pure, testable without GL:
  ```ts
  class EnvProbeSchedule {
    constructor(styleMasks: readonly Uint32Array[]);
    markAll(now: number): void;
    /** Compares the strings with the ones seen last; marks the probes whose mask has a changed style. */
    noteLightstyles(styles: readonly string[], now: number): void;
    /** The dirty probe to bake next, settled for SETTLE_TIME, best priority (lowest value) first; null if none. */
    next(now: number, priority: (probe: number) => number): number | null;
    finished(probe: number): void;
  }
  ```
  `SETTLE_TIME = 0.25` s: a probe waits until its styles stopped changing, so a mod that animates a light by
  sending new strings rebakes once it settles, not every step. A style that changes while its probe bakes marks it
  dirty again. Strings compare by value.
- `EnvProbeBaker.Step()` calls `noteLightstyles(clientEntities.lightstyle, clientRuntimeState.time)` each frame
  (64 string compares), keeps one job (probe, next face), renders `r_envprobe_faces` faces, filters after the sixth.
- Also dirty everything: `r_fullbright`, `r_envprobe_size`, `r_envprobe_emissive` changes
  (`cvar.changed.<name>` subscriptions, like `gl_clear`), and the command `r_envprobe_rebake`.

### F. Liquids (Phase 5)

- Turbulent vertices carry the face normal (plane normal, flipped for back-side faces) in the bitangent slot, in
  both display-list builders; check that `Mesh.CalculateTangentBitangents` only touches the opaque part. Add
  `in vec3 aBitangent` to `turbulent.vert` (JSDoc: on turbulent vertices it is the face normal) and pass it on.
- Normal: the face normal tilted by the same wave slope the refraction uses (`cos(warpPhase)`, scaled by
  `WAVE_NORMAL_TILT = 0.15`, in the face's plane), roughness `LIQUID_ROUGHNESS = 0.08`.
- Strength like refraction: `BrushModelRenderer.ResolveLiquidReflection(value, scale)` next to
  `ResolveLiquidRefraction`; the material's `reflectivity` (as F0) replaces the map's choice, `0` turns it off; the
  map strength scales F0 `0.02` (water). Uniform `uReflection` per draw, 0 = the current path, untouched.
- Composition with F = `fresnelSchlickRoughness(NdotV, F0, LIQUID_ROUGHNESS)`:
  - refracting: `mix(composeRefraction(...).rgb, reflection, F)`, alpha 1;
  - blended: `alpha' = 1 - (1 - alpha) * (1 - F)`, `rgb = (lit * alpha * (1 - F) + reflection * F) / alpha'`;
  - opaque: `mix(lit, reflection, F)`.
  The emissive gets `reflection * F * uBloomSpecularScale`.

### G. SSR on liquids and glass (Phase 6)

- New chunk `shaders/include/ssr.glsl`: march the reflected ray in world space, project each sample with
  `uViewAngles`/`uPerspective` the way the vertex shaders do, compare its view depth with `linearizeDepth` of the
  depth copy. `SSR_STEPS = 24` with steps growing by 1.15, then 4 binary refinements; a hit needs the sample within
  `SSR_THICKNESS = 32` units behind the depth (this also ignores the view model, drawn at `depthRange(0, 0.3)`).
  Confidence fades to 0 at 10% from the screen edges, over the last steps, and for rays pointing at the camera.
- Result: `mix(probeReflection, ssrColor, confidence)` where `ssrColor = sceneColor + sceneEmissive *
  r_envprobe_emissive` at the hit, so on-screen lamps reflect as bright as in the probe.
- `PostProcess.copySceneColor(rect, withEmissive = false)`: copies the emissive attachment too when asked (needed
  only for reflecting items; about 0.2 ms more).
- `TransparentPass`: an item reflects (screen space) when `r_ssr` is on and its reflection strength > 0. Such items
  need a copy like refractive ones (`PlanSceneCopies`) and a full-screen rect (`PlanCopyRects` gives `rect = null`
  for them). Glass (`brush-refract`) samples the same chunk.
- `r_ssr` is on by default; Phase 6 measures and records its cost.
- Phase 8 replaces the current-frame copies of this section with the last-frame history (L).

### H. Configuration

All in `RendererCvars`, archived, documented in `docs/reflections.md`:

| Cvar | Default | Meaning |
| --- | --- | --- |
| `r_envprobe` | `1` | Reflection probes; `0` off (no bakes, no binds, entity highlights as today). |
| `r_envprobe_size` | `64` | Face size, 32 to 256 (power of two). Re-bakes all. 128 is compared after Phase 2. |
| `r_envprobe_max` | `64` | Most probes automatic placement makes. |
| `r_envprobe_spacing` | `512` | Grid step of automatic placement; worldspawn `_qs_envprobe_spacing` overrides. |
| `r_envprobe_strength` | `1` | Scales every probe reflection. |
| `r_envprobe_emissive` | `3` | Extra brightness of glowing surfaces in probes and SSR. |
| `r_envprobe_entities` | `1` | Scales the probe reflection on models; `0` = old static highlight. |
| `r_envprobe_faces` | `1` | Faces re-baked per frame. |
| `r_envprobe_debug` | `0` | See D; Phase 11 adds `4` (O), Phase 12 `5` (Q). Cheat. |
| `r_envprobe_blend` | `0.15` | Phase 7: half width of the blend band between two probes (0 to 0.5, J); `0` = one probe per surface. |
| `r_envprobe_occlusion` | `1` | Phase 7: strength of specular occlusion (K), 0 to 1; `0` = off. |
| `r_ssr` | `1` | SSR on liquids and glass; from Phase 8 on every reflecting surface, from the last frame. `0` = probe reflection only. |
| `r_envprobe_glints` | `8`, `0` from Phase 14 | Phase 10: how many times brighter than its texture a glowing surface is in a model's glint (on top of what the probe and SSR show); `0` = no glints. Parked in Phase 14. |
| `r_envprobe_ambient` | `1` | Phase 11: how much the ambient cube shapes a model's ambient light (0 to 1); `0` = flat, as before. |
| `r_envprobe_environment` | `0` | Phase 11: `environmentLight` of world materials without the key (0 to 1). |
| `r_envprobe_reflection_floor` | `0` | Phase 11: `reflectionFloor` of world materials without the key (0 to 1). Removed in Phase 14. |
| `r_envprobe_parallax` | `1` | Phase 12: refine the box projection against the distances baked into each probe (Q); `0` = box only. No effect on LDR probes. |
| `r_envprobe_reflectivity` | `0` | Phase 14: F0 of brush materials without the `reflectivity` key, stock Quake textures included (0 to 1); `0` = only materials with the key reflect (V). |
| `r_envprobe_roughness` | `0.577` | Phase 14: roughness of brush materials without the `roughness` key (0.05 to 1). |

Phase 16 removes `r_envprobe_blend` (the per-vertex weights replace the band, T) and may raise `r_envprobe_max` to 128
(coverage, finding 3). Phase 17 settles the defaults of the table.

Commands: `r_envprobe_list`, `r_envprobe_rebake`, `r_envprobe_glint_list` (Phase 9). Worldspawn: `_qs_waterreflection`, `_qs_envprobe_spacing`.
Entity: `env_cubemap` (`origin`; `size` ignored).

### I. Memory

Probe: 6 × size² × 4 bytes × 4/3 (mips). 64 probes at 64: about 8 MB; at 128: 34 MB. Scratch: RGBA16F cube with
mips plus two RGBA16F faces and a depth renderbuffer: under 1 MB at 64. Count it in `r_envprobe_list`.

Phases 9 and 10: the 32 × 32 RGBA8 measuring target (4 KB) and, per map, at most 2048 sources and 64 lists of 32 indices;
nothing per frame. Phase 7 adds no textures. Phase 8: the history is half the scene size, RGBA16F with mips, about 5.5 MB at 1080p; Phase 6's
`PostProcess.emissiveCopy` (RGBA8, full size, 8 MB at 1080p) goes away.

Phase 11: a 6 × 1 target (under 100 bytes), 72 bytes of colors per kept bake (at most 64 probes × 8 variants: 37 KB) and one
96-byte pixel-pack buffer per readback in flight.

Phase 12: probes are `RGBA16F` instead of `R11F_G11F_B10F` (the distance in alpha), so every probe and every kept bake
doubles: at size 64 (five levels, 32,736 texels) 262 KB instead of 131 KB; 64 probes 16.8 MB instead of 8.4 MB, plus kept bakes
(`r_envprobe_variants` 4: at most 67 MB instead of 33.5 MB, only on maps whose lights switch). The bake's depth renderbuffer
becomes a texture of the same size (16 KB at 64). LDR probes do not change.

### J. Two-probe blending (Phase 7)

- **Pairs per leaf.** `EnvProbePlacement.AssignLeafs` returns `{ primary: Int16Array; secondary: Int16Array }` (-1 =
  none). The primary is chosen as today (`#chooseProbe`). The secondary comes from the same candidates (revealed from the
  leaf, the `MAX_CANDIDATES` nearest): the nearest that is not the primary and has a clear line to at least
  `SECONDARY_MIN_CLEAR = 2` of the leaf's three sample points. `#chooseProbe` stops at the first probe that sees every
  point; the secondary's scan must not stop there. `AssignBatches` takes the pair of the lowest leaf, as now.
- **Weight**, in `envprobe.glsl`, from the fragment's distances `dA`, `dB` to the two origins:
  `wB = smoothstep(0.5 - uEnvProbeBlend, 0.5 + uEnvProbeBlend, dA / (dA + dB))`, 0 when no secondary is bound or the blend
  is 0. It is 0.5 on the plane equally far from both probes and depends on nothing else, so neighboring leafs with the same
  pair are continuous across their border, and the two sides of the old seam usually carry the same pair with primary
  and secondary swapped. Where the pairs of neighbors differ, a smaller seam stays (only where the band meets a third
  probe). `sampleEnvProbe` reads B, with its own box projection, only when `wB > 0.001`; outside the band the cost
  stays one cube read.
- **Uniforms:** `tEnvProbeB` (unit 16), `uProbeOriginB`, `uProbeBoxMinsB`, `uProbeBoxMaxsB`, `uProbeMaxLodB`,
  `uEnvProbeBlend`, in `brush`, `brush-refract`, `turbulent`, `alias`, `mesh`, `player`, `skeletal` (lists padded with
  `null`).
- **`EnvProbes`:** `bind(program, primary, secondary)` (both in the cache key), and `bindLeaf(program, leaf)`,
  `bindBatch(program, batch)`, `bindEntity(program, entity)` (exists) bind the pair. The six `EnvProbes.bind(...)` call
  sites in `BrushModelRenderer` switch to `bindLeaf`/`bindBatch`/`bindEntity`. `probeOfLeaf`/`probeOfBatch`/`probeOfEntity`
  keep returning the primary (`r_envprobe_list`, tests). While baking, both are "none".
- **Debug:** mode 2 tints with the two probes' colors mixed by `wB`, so the band shows; mode 1 mirrors the blend.
- Cvar `r_envprobe_blend` (H).

### K. Specular occlusion (Phase 7)

- **Problem:** a probe is baked at its origin. A dark corner, the underside of a ledge or a floor in shadow reflects the lit
  room as brightly as the middle of the room.
- **The light at the probe:** each bake stores `EnvProbe.light`, the luminance of `LightSampler.LightPoint(origin)` taken
  between `LightStyles.BeginBake` and `EndBake` (so at the baked lightstyle values), kept with the bake: per kept variant
  of Phase 4, so switching back to a kept bake restores its light too. Uniforms `uProbeLight`, `uProbeLightB`; the
  fragment uses `mix(lightA, lightB, wB)`.
- **The light at the surface:** brush surfaces take the luminance of the lightstyle-weighted lightmap
  (`vLightstyleBrightness * lightmapStyles`), no dlights. Models take the luminance of their static light
  (`uShadeLight + uAmbientLight`), which comes from `LightPoint` too.
- `occlusion = mix(1.0, clamp(surfaceLight / max(probeLight, epsilon), 0.0, 1.0), uEnvProbeOcclusion)` multiplies the probe
  reflection, not the screen-space part (Phase 8). Liquids are left out.
- **Units first:** the phase starts by confirming that `LightPoint`'s scale and the shader's lightmap term are the same
  quantity; any conversion is written next to the uniform upload, with a comment.
- Cvar `r_envprobe_occlusion` (H). The curve (a plain clamp, or softened) is judged in the browser.

### L. SSR from the last frame (Phase 8)

- **`ReflectionHistory`** (new, `renderer/postprocess/ReflectionHistory.ts`, static facade like `PostProcess`):
  - Target `reflection-history`: one RGBA16F color texture at half the scene size, full mip chain,
    `LINEAR_MIPMAP_LINEAR`, no depth.
  - `capture()`, called in `ScreenFrame.#resolve` right after `PostProcess.end()`: the scene is resolved (MSAA too) and
    nothing of the game's stack, the effects or the HUD is in it yet. One full-screen draw of a new program
    `reflection-history` reads `PostProcess.colorTexture`, `emissiveTexture` and `depthTexture` and writes rgb =
    `pow(color, 1 / gamma) + pow(emissive, 1 / gamma) * r_envprobe_emissive` (lit units like the probes, glow added as
    Phase 6 does) and a = the linear view depth, the nearest of the 2×2 source texels. View model pixels (depth inside the
    view model's `depthRange`, below 0.3) get a = 0, "no data", never a hit. Then `generateMipmap`. It keeps the camera it
    was captured with (copies of `vieworg`, `Camera.rotation`, `Camera.perspective`).
  - `valid` is false after a map change, a resize, `r_ssr` turned on and a GL restart, until the next capture.
  - While `r_ssr` is on and the float extension is there it requests the scene capture
    (`PostProcess.requestSceneCapture(true)`).
- **`FrameUniforms`** uploads `uHistoryViewOrigin`, `uHistoryViewAngles`, `uHistoryPerspective` and `uSSR` (1 when `r_ssr`
  is on and the history valid) to the programs that have them. `ENV_PROBE_BAKE_UNIFORMS` writes `uSSR` 0: no SSR inside a
  probe.
- **`ssr.glsl` against the history:** `traceScreenSpaceReflection(origin, direction, roughness)` keeps the march (24
  growing steps, 4 refinements, `SSR_THICKNESS`), but projects each point with the history camera and compares with the
  history's alpha at lod 0. The color is read at `lod = clamp(log2(cone radius in history texels), 0, maxLod)`, the cone
  growing with roughness and travelled distance; this replaces the five taps and `SSR_BLUR_*`. Confidence as now, times
  `1 - smoothstep(0.4, 0.7, roughness)`. Returns lit units. The chunk owns `tReflectionHistory` and the history uniforms,
  and no longer `tDepth`, `tSceneColor`, `tSceneEmissive` (refraction keeps its own). A draw marches only where the
  reflection weight (Fresnel × specular map × strength) exceeds `SSR_MIN_WEIGHT` (0.02), a dynamic branch that stays
  coherent across a face.
- **Composition**, everywhere the same: `reflection = mix(probe * occlusion, ssr.rgb, ssr.a)`.
  - `brush-shading.glsl` (world, brush entities, glass in `brush` and `brush-refract`), before gamma. Glass reflects the
    screen wherever it has a specular map, no longer only where it refracts.
  - `turbulent.frag`, put through `pow(., uGamma)` before its Fresnel mix, as the probe is now.
  - `entity-lighting.glsl`, in the probe term that replaces the static highlight. At F0 0.04 the weight gate lets mostly
    grazing fragments march.
- **Removed from Phase 6:** the `refineReflection` hook (and its duplicate allowance in `shader-library.test.ts`); the
  reflect-only scene copies and full-screen rectangles (`TransparentPass.#reflectsOnScreen`, the `reflects` argument of
  `PlanCopyRects`, `PlanEmissiveCopies`); `PostProcess.emissiveCopy` and the `withEmissive` parameter of `copySceneColor`;
  `tSceneEmissive` and `uSSREmissive` in `brush-refract` and `turbulent`; `BrushModelRenderer.reflectsWorldTurbulentChain`,
  `reflectsWorldBatch`, `reflectsEntity` (the per-draw `uSSR` becomes the frame uniform). Refraction's copies stay as they
  were before Phase 6.
- **Front-to-back leaf walk:** `Visibility.#walkMarkedNodes` visits the child on the view origin's side of the node plane
  first, so `visibleLeafs` runs front to back and the depth test rejects most hidden fragments before they march. Check
  that no other reader of `visibleLeafs` (`renderWorld`, `ShadowMap`, `Sky`, the transparent collection) relies on the old
  order.
- **What the history holds:** the whole last frame, transparent surfaces, particles and sprites included (they get
  reflected, unlike in the probe); moving things one frame late; what this frame newly uncovers is not in it and falls to
  the probe. The reflecting surface itself is in it: the march starts at the surface and its first point lies in front of
  the surface's own depth, so it does not hit itself.

### M. Glint sources (Phase 9)

A **glint source** is a glowing thing of the map as a sphere: center, radius, the side it glows to, its emission (the
average of what its texture writes to the emissive output), a lightstyle and a brightness factor. Phase 9 finds them,
lists them per probe and prints them; nothing is drawn differently.

- **Pure logic, new `lighting/GlintSources.ts`** (no GL, no globals, like `EnvProbePlacement`):
  ```ts
  /** A glowing thing of the map, as a sphere. */
  export interface GlintSource {
    readonly kind: 'face' | 'model';
    readonly name: string;          // material or model name, for the listing
    readonly center: Vector;
    readonly radius: number;        // √(area / π) for faces
    readonly normal: Vector | null; // the side a face glows to; null for a model (all sides)
    readonly leaf: number;
    readonly emission: readonly [number, number, number]; // 0..1, average of diffuse × luminance
    readonly style: number;         // 0..63, from the linked light
    readonly factor: number;        // brightness factor from the linked light, 1 without one
  }
  /** A light entity of the map, as far as glints care. */
  export interface GlintLight {
    readonly origin: Vector;
    readonly value: number;         // `light` or `_light`, default 300
    readonly style: number;         // `style`, default 0
    readonly surface: string | null; // `_surface`, lower case
  }
  /** One glowing face before merging. */
  export interface GlintFace {
    readonly key: object;           // faces merge only with faces of the same key (the material)
    readonly name: string;
    readonly center: Vector;
    readonly normal: Vector;
    readonly area: number;
    readonly emission: readonly [number, number, number];
  }
  /** What the sources need of the map: a subset of `EnvProbeWorld`, so `BrushEnvProbeWorld` serves. */
  export type GlintWorld = Pick<EnvProbeWorld, 'leafOfPoint' | 'isRevealed' | 'traceFraction'>;

  export class GlintSources {
    static LightsFromEntities(entities: Iterable<Record<string, string>>): GlintLight[];
    static MergeFaces(faces: readonly GlintFace[], world: GlintWorld): GlintSource[];
    static LinkLights(sources: readonly GlintSource[], lights: readonly GlintLight[], world: GlintWorld): GlintSource[];
    static ForProbes(sources: readonly GlintSource[], probes: readonly EnvProbeAnchor[], world: GlintWorld): Int32Array[];
    static Select(sources: readonly GlintSource[], lists: readonly (Int32Array | null)[], point: Vector,
      styleValues: ArrayLike<number>, out: GlintSelection): number;
  }
  ```
  - `LightsFromEntities`: classname `light` or starting with `light_` (the convention of the light compilers);
    origin required; `value` = `parseFloat(light ?? _light)`, 300 when missing or not finite (`_light` may be four
    numbers, "r g b i": take the last); `style` = `parseInt(style)`, 0 unless 0..63; `surface` = `_surface` lower-cased,
    else null.
  - `MergeFaces`: greedy, in input order. A face joins the first cluster with the same `key` whose normal has
    `dot ≥ MERGE_MIN_DOT` (0.7) with the face's and whose current center is within `MERGE_DISTANCE` (48 units) of the
    face's center, unless that makes the cluster's radius exceed `MAX_MERGED_RADIUS` (64). A cluster's area is the sum,
    its center and normal the area-weighted means (normal normalized), its emission the area-weighted mean. Then each
    cluster becomes a `GlintSource`: `radius = √(area / π)`, `leaf = world.leafOfPoint(center + normal × 2)`, style 0,
    factor 1. Faces whose emission is below `MIN_EMISSION` (0.004, largest channel) are dropped first. If more than
    `MAX_SOURCES` (2048) remain, keep the most powerful (luminance of the emission × area).
  - `LinkLights`: per source, first a light whose `surface` equals the source's `name` lower-cased (faces only); else the
    nearest light within `LINK_DISTANCE` (96) whose origin has a clear line (`traceFraction(...) ≥ 1`) from the source's
    point (`center + normal × 2`, or `center` for a model). Returns new sources (the input is not changed): linked ones
    with `style` = the light's and `factor` = `clamp(value / 300, 0.25, 4)`, unlinked ones as they were (0 and 1).
  - `ForProbes`: per probe, the sources whose leaf the probe's leaf reveals (`isRevealed(probe.leaf, source.leaf)`),
    ranked by `luminance(emission) × factor × radius² / max(distance², radius²)` from the probe origin, best first; a
    trace from the probe origin to the source's point, and kept while it is clear, until `MAX_SOURCES_PER_PROBE` (32) are
    kept or `MAX_PROBE_TRACES` (96) were traced. The list is sorted by source index (the selection does not need the
    ranking). Probes without any get an empty array.
  - `Select` (the per-draw part, a hot path: no allocation, scratch arrays only): candidates are the union of the given
    lists (`null` entries skipped; a source in both lists is counted once: compare against the first list, which is
    short). Per candidate: `facing` = 1 for a model, else `dot(normal, normalize(point − center))`, skipped when ≤ 0;
    `styleScale = styleValues[style] / 12`, skipped when 0; `score = luminance(emission) × factor × styleScale × facing ×
    radius² / max(|point − center|², radius²)`. Keep the `MAX_GLINTS` (8) best scores (insertion into a sorted scratch of
    8). Writes, per kept source, into `out` (a reusable object: `positions: Float32Array(32)` with xyz center and w
    radius, `radiance: Float32Array(32)` with rgb = `emission × factor × styleScale × facing`, w 0) and returns the count.
    The scale by `r_envprobe_glints` is Phase 10's, at upload.
- **Emission, new `lighting/EmissionMeter.ts`** (static facade, GL): `Measure(diffuse: GLTexture, luminance: GLTexture,
  bias: number): readonly [number, number, number]`. It measures exactly what the lit programs write to their emissive
  output: `texel.rgb * clamp(luminance.rgb + vec3(uBloomEmissiveScale), 0.0, 1.0)` (`brush-shading.glsl`, `alias.frag`,
  `player.frag`, `skeletal.frag`), with `bias` in the place of `uBloomEmissiveScale`. That scale is 1 for an entity with
  `EF_FULLBRIGHT` or `EF_MUZZLEFLASH` (`getEntityBloomEmissiveScale`, `BloomEffect.ts`), so such a model glows over its
  whole skin even without a luminance layer: this is how the id1 torch flames glow (`TorchLightEntity.spawn` sets
  `EF_FULLBRIGHT` before `makeStatic()`, and `svc_spawnstatic` carries the effects byte). World faces pass 0. Draws a
  full-screen triangle into a 32 × 32 RGBA8 `RenderTarget` (created on first use, freed on `gl.shutdown` and by `Clear()`)
  with a new program `emission-measure` (`fragColor = vec4(texture(tDiffuse, uv).rgb * clamp(texture(tLuminance, uv).rgb +
  vec3(uLuminanceBias), 0.0, 1.0), 1.0)`, `uv = gl_FragCoord.xy / 32.0`), `gl.readPixels` the 32 × 32 into a scratch
  `Uint8Array(4096)`, averages, divides by 255. Cached per texture pair and bias (`Map<GLTexture, Map<GLTexture, ...>>`
  with the bias in the inner key, or a string key from both textures and the bias), cleared by `Clear()`. It changes the framebuffer, viewport and program: it
  runs only from `NewMap` and `Update` (below), before the frame sets its own state; restore with `RenderTarget.unbind()`.
- **The map adapter, new `lighting/Glints.ts`** (static facade, owns the state of the loaded map):
  - `NewMap(worldmodel, world: GlintWorld, probes: readonly EnvProbe[])`, called at the end of `EnvProbes.NewMap` (after
    the probes are placed; nothing needs a bake). Builds the `GlintFace`s from `worldmodel.facesIter()`: skip `face.sky`,
    `face.turbulent`, a missing material, and materials flagged `MF_SKY`, `MF_TURBULENT`, `MF_SKIP`. The material is
    `worldmodel.textures[face.texture]`. Its textures: a `QuakeMaterial` gives `texture` and `luminanceTexture`, a
    `PBRMaterial` `diffuse` and `luminance`; resolve the luminance with `resolveMaterialLuminanceTexture(flags, luminance,
    diffuse, DefaultTextures.blacktexture)` (`MaterialBinder.ts`, it handles `MF_FULLBRIGHT`), and skip the material when
    that returns the black texture or there is no diffuse. Emission from `EmissionMeter.Measure(diffuse, luminance, 0)`
    (once per material).
    Center and area of a face from its vertices (`surfedges` → `edges` → `vertexes`, as `BrushEnvProbeWorld.#faceOf`
    walks them; area by a fan of triangles), normal `face.normal`. Then `MergeFaces`, lights from
    `COM.ParseEntityLump(worldmodel.entities)`, `LinkLights`, `ForProbes`.
  - **Static decorations arrive later** than `NewMap` (`svc_spawnstatic` comes after the server info that runs
    `R.NewMap`). `Update()`, called once per frame in `R.RenderView` right after `EnvProbeBaker.Step()`: when
    `clientStaticState.signon === 4` and `clientEntities.static_entities.length` differs from the count it last built
    with, rebuild the model sources and run `LinkLights` on them and `ForProbes` on all sources again. A model source:
    a static entity the baker would draw (make the baker's test of `#collectEntities` (`#isDrawable` and
    `MOVETYPE_NONE`) a public static, `EnvProbeBaker.IsStaticDecoration(entity)`, and use it from both), whose model is
    an `AliasModel`, and that glows: `bias = getEntityBloomEmissiveScale(entity.effects)` is above 0 (`EF_FULLBRIGHT`,
    the torches), or the skin it draws has a `luminanceTexture`. The skin is the one the entity shows (`entity.skinnum`,
    the first entry of a group; see `AliasModelRenderer._selectSkin` for how it picks one, without the animation).
    Emission from `Measure(skin.texturenum, skin.luminanceTexture ?? DefaultTextures.blacktexture, bias)`, skipped below
    `MIN_EMISSION` like faces; center = origin + the middle of the model's bounds; radius = half the smallest extent of
    the bounds, at least 2; normal null; leaf of the center. The id1 torches are the reference case: a
    `light_torch_small_walltorch` (flame.mdl, `EF_FULLBRIGHT`) is a model source, linked to its own light entity at the
    same origin (light 200 by default, so factor 0.67).
  - `Clear()` (from `EnvProbes.Clear`), `sources`, `listOf(probe): Int32Array | null`.
  - `List_f` for `r_envprobe_glint_list`: the count, then per source its index, kind, name, center, radius, emission,
    style, factor, and in how many probe lists it is. `r_envprobe_list` adds the number of glint sources per probe.
- Measured with `Con.DPrint` like `EnvProbes.NewMap`: the time `Glints.NewMap` takes. If it is above 100 ms on hw_doom,
  say so in the log.

### N. Glints on models (Phase 10)

- **New chunk `shaders/include/glints.glsl`**, included by `entity-lighting.glsl` (so `alias`, `mesh`, `player`, `skeletal`
  get it):
  ```glsl
  const int MAX_GLINTS = 8;
  // xyz the center of a glowing source, w its radius.
  uniform vec4 uGlintPosition[MAX_GLINTS];
  // rgb its radiance in lit units, w unused.
  uniform vec4 uGlintRadiance[MAX_GLINTS];
  uniform int uGlintCount;
  vec3 sphereLightSpecular(vec3 worldPos, vec3 N, vec3 V, float roughness, float F0, vec4 positionRadius, vec3 radiance);
  vec3 computeGlints(vec3 worldPos, vec3 N, vec3 V, float roughness, float F0);
       // for (int i = 0; i < MAX_GLINTS; i++) { if (i >= uGlintCount) { break; } ... }
  ```
  `sphereLightSpecular`, a sphere light after Karis 2013 ("Real Shading in Unreal Engine 4", representative point and
  energy normalization):
  ```glsl
  vec3 toCenter = positionRadius.xyz - worldPos;
  float radius = positionRadius.w;
  float distance = max(length(toCenter), radius);
  vec3 R = reflect(-V, N);
  vec3 centerToRay = dot(toCenter, R) * R - toCenter;
  vec3 L = normalize(toCenter + centerToRay * clamp(radius / max(length(centerToRay), 1e-4), 0.0, 1.0));
  float NdotL = dot(N, L);              // return vec3(0) when <= 0
  float NdotV = max(dot(N, V), 1e-4);
  vec3 H = normalize(L + V);
  float NdotH = clamp(dot(N, H), 0.0, 1.0);
  float alpha = max(roughness * roughness, 0.002);
  float alphaWide = clamp(alpha + radius / (2.0 * distance), 0.0, 1.0);
  float a2 = alphaWide * alphaWide;     // D with the widened alpha; equals D(alpha) × (alpha / alphaWide)² only at
                                        // the peak (review finding 8: Phase 13 switched to the latter, see R)
  float d = NdotH * NdotH * (a2 - 1.0) + 1.0;
  float D = a2 / (PI * d * d);
  float visibility = 0.5 / (NdotL * sqrt(NdotV * NdotV * (1.0 - a2) + a2) + NdotV * sqrt(NdotL * NdotL * (1.0 - a2) + a2));
  float F = F0 + (1.0 - F0) * pow(1.0 - clamp(dot(V, H), 0.0, 1.0), 5.0);
  float solidAngle = PI * radius * radius / (distance * distance);
  return radiance * (D * visibility * F * NdotL * solidAngle);
  ```
  The constant 2 in `alphaWide` is chosen so that a mirror looking straight at a source reflects `F × radiance` (in that
  limit `D` peaks at `4d² / (πr²)`, `visibility` is `1 / (4 NdotL NdotV)`, and the product with `NdotL × πr²/d²` is
  `F`). Say this in a comment; it is not taken from the paper. The visibility term is the height-correlated Smith GGX one;
  write `a2` of the widened alpha into it as above (simpler, and the difference is not visible). `PI`: use the chunk's
  own `const float PI = 3.14159265;` unless an include already defines one (search first; a second definition fails to
  compile).
- **`entity-lighting.glsl`:** `specular = staticSpecular + dynamicSpecular + computeGlints(vWorldPos, N, V,
  specularRoughness, ENTITY_F0);`, in both branches (probe or not; without a probe the count is 0 anyway). Not multiplied by
  `shadow`, the occlusion or `uEnvProbeEntities`.
- **Upload, `Glints.bind(program, point, primary, secondary)`:** `GlintSources.Select(sources, [listOf(primary),
  listOf(secondary)], point, LightStyles.lightstylevalue_a, selection)`, multiply the radiance by `r_envprobe_glints`,
  `gl.uniform4fv(program['uGlintPosition[0]'], selection.positions)` and the same for the radiance (a `uniform4fv` on the
  location of element 0 with 32 floats sets all 8), `gl.uniform1i(program.uGlintCount, count)`. Count 0 (and nothing else
  written) when `EnvProbeBaker.baking`, `r_envprobe_glints ≤ 0`, `r_envprobe 0` or `primary` is -1. Called from
  `EnvProbes.bindEntity` after `bindLeaf`, with the entity's lighting point (`EntityLighting.GetEntityLightSamplePoint`,
  computed once there and also used for the leaf), so the four model renderers need no change. No bind cache: every model
  draw is at another place.
- **Programs (`ShaderPrograms.ts`):** `alias`, `mesh`, `player`, `skeletal` get the uniforms `'uGlintPosition[0]'`,
  `'uGlintRadiance[0]'`, `'uGlintCount'` (`fog-volume` lists its array uniforms per element; element 0 is enough here).
  No sampler: the sampler budget is untouched.
- **Uniform budget:** each of the four fragment shaders gains 17 uniform vectors. WebGL2 guarantees 224
  (`MAX_FRAGMENT_UNIFORM_VECTORS`), and glslang does not check it. Phase 10 adds a test that counts them (Testing).
- **Cvar** `r_envprobe_glints` (H). Cost: up to 8 sphere lights per model fragment; the view model is the largest. Measured
  with `gpu-bench` with the developer's go.

### O. The ambient cube (Phase 11)

- **What it is:** per bake, six colors `E[i] / π` for the axes +X, −X, +Y, −Y, +Z, −Z (Quake world axes, the cube is
  indexed with them directly, see the face table): the cosine-weighted average of the probe's picture over the hemisphere
  around the axis, so a white surface facing that axis would show this color. Same units as the probe (lit-scene, gamma 1,
  glowing surfaces boosted by `r_envprobe_emissive`). Evaluated along a normal with Source's weights:
  `cube(N) = N.x² · (N.x ≥ 0 ? E₀ : E₁) + N.y² · (N.y ≥ 0 ? E₂ : E₃) + N.z² · (N.z ≥ 0 ? E₄ : E₅)`.
- **New program `envprobe-ambient`** (`.vert` copied from `envprobe-compose`, registered in `ShaderPrograms.ts` with
  `tSource`, `uSourceLod`): drawn into a 6 × 1 target, fragment `x` is the axis. It loops over the six faces
  and the `8 × 8` texels of the scratch cube's mip `uSourceLod = log2(size / 8)` (the box-filtered chain `#filter` already
  made with `generateMipmap`; at `r_envprobe_size 32` that is level 2, and so on), takes each texel center's direction from
  the face table and sums `L × max(0, dot(direction, axis)) × dω`, `dω = (2 / 8)² / (1 + u² + v²)^1.5` (u, v the texel center
  in −1..1), then divides by π. 384 `textureLod` reads per fragment, six fragments, once per bake. The face table is
  `faceDirection(face, uv)` in `envprobe-filter.frag`: move it into a new chunk `shaders/include/cube-face.glsl` and include
  it from both (`shader-chunks`), so the two can never disagree.
- **New `lighting/EnvProbeAmbient.ts`** (static facade, GL):
  - `Measure(scratch: GLCubeTexture, size: number, out: Float32Array): void`: draws the program into its own 6 × 1
    `RenderTarget` (format of `EnvProbeBaker`'s bake: `rgba16f` with `EXT_color_buffer_float`, else `rgba8`, where values
    clip at 1 like the LDR probes), then `readPixels` into a `PIXEL_PACK_BUFFER` (`FLOAT` or `UNSIGNED_BYTE`),
    `fenceSync(SYNC_GPU_COMMANDS_COMPLETE, 0)`, and queues `{ sync, buffer, out }`. Restores target, viewport and program
    state like `EmissionMeter`.
  - `Poll(): boolean`: for each queued readback whose `getSyncParameter(sync, SYNC_STATUS)` is `SIGNALED`,
    `getBufferSubData` into a module scratch array (`Float32Array(24)` or `Uint8Array(24)` / 255), copies the RGB of the six
    pixels into `out` (18 floats), deletes sync and buffer. Returns whether anything landed (the caller then
    `EnvProbes.resetBinds()`). Never waits (`clientWaitSync` is not used).
  - `Cancel(): void` deletes every pending readback (map change, size change, `gl.shutdown`: `Forget()` without GL calls,
    as `ReflectionHistory`). A readback of an evicted bake may still land: it writes into an array nobody shows, harmless.
- **`EnvProbeBaker`:** a bake is now `EnvProbeBake { readonly texture: GLCubeTexture; readonly ambient: Float32Array }`,
  the type `EnvProbeVariantCache` stores (eviction frees the texture). `#finishJob` creates `ambient` (18 zeros), calls
  `EnvProbeAmbient.Measure(scratch, size, ambient)` right after `#filter` (the scratch still holds this probe; the next
  `#renderFace` overwrites it), and sets `probe.ambient` next to `probe.texture`; `#showKnownBake` takes the kept bake's
  `ambient` with its texture. `Step()` begins with `if (EnvProbeAmbient.Poll()) { EnvProbes.resetBinds(); }`.
  `#abandonJob`, `ForgetProbes`, `#markAll` and `Clear` cancel.
- **`EnvProbe.ambient: Float32Array`** (18 floats, all zero until measured), JSDoc. `EnvProbes.bind` uploads
  `uProbeAmbient[0]` and `uProbeAmbientB[0]` with `uniform3fv` (18 floats each; zeros for no B) and the new
  `uEnvProbeAmbient` (`r_envprobe_ambient` clamped 0..1), inside the cached part. `r_envprobe_list` prints the six colors
  and their average per probe.
- **`envprobe.glsl`:**
  ```glsl
  // The ambient cube of each probe: the light a white surface facing +X, -X, +Y, -Y, +Z, -Z receives, all zero until measured.
  uniform vec3 uProbeAmbient[6];
  uniform vec3 uProbeAmbientB[6];
  // r_envprobe_ambient.
  uniform float uEnvProbeAmbient;
  const float AMBIENT_MAX_RATIO = 4.0;
  vec3 ambientCubeA(vec3 N);                   // Source's weights over uProbeAmbient (no dynamic array index: pick with
  vec3 ambientCubeB(vec3 N);                   // N.x >= 0.0 ? [0] : [1], constant indices only)
  float ambientAverageA();                     // luminance of the mean of the six
  float ambientAverageB();
  vec3 envProbeIrradiance(vec3 worldPos, vec3 N);     // A, mixed with B by envProbeBlendWeight when B's average > 0;
                                                      // vec3(0) when no probe is bound or A's average is 0
  vec3 envProbeAmbientRatio(vec3 worldPos, vec3 N);   // irradiance / blended average, clamped to AMBIENT_MAX_RATIO;
                                                      // vec3(1) without a probe or a measured cube
  ```
  **Trap:** `bind` writes both arrays on every bind it does not skip, zeros included. Skipping the zeros of a probe whose cube
  is not measured yet would leave the previous probe's cube in the uniforms.
- **Models (`entity-lighting.glsl`):** compute `N` before the lighting, then
  `vec3 ambient = uAmbientLight * mix(vec3(1.0), envProbeAmbientRatio(vWorldPos, N), uEnvProbeAmbient);` replaces
  `uAmbientLight` in `lighting`. The highlight, glints, occlusion input (`dot(uAmbientLight, LUMINANCE_WEIGHTS)`, the
  `LightPoint` value) stay as they are. Without a probe the ratio is 1: today's picture.
- **Debug mode 4** (`brush-shading.glsl`): `finalColor = envProbeIrradiance(vWorldPos, reflectionNormal)`, next to modes 1
  to 3.
- **Uniforms** in `ShaderPrograms.ts` for `brush`, `brush-refract`, `turbulent` (its `envprobe.glsl` declares them; list
  them so `bind` can write them), `alias`, `mesh`, `player`, `skeletal`: `'uProbeAmbient[0]'`, `'uProbeAmbientB[0]'`,
  `'uEnvProbeAmbient'`. 13 uniform vectors more per fragment shader; the budget test (Phase 10) checks them.

### P. Material keys `environmentLight` and `reflectionFloor` (Phase 11)

- **Data:** `BaseMaterial` gets `environmentLight: number | null = null` and `reflectionFloor: number | null = null`
  (JSDoc like `reflectivity`; `null` = the cvar). `MaterialDefinition` gets both optional numbers;
  `QSMatLoader.applySurfaceParameters` clamps finite values to 0..1 and skips the rest (the pattern of `reflectivity`).
- **Binding:** `MaterialBinder.#bindSurfaceParameters` (both `#bindPBR` and `#bindQuake` call it) sets `uEnvironmentLight`
  to `material.environmentLight ?? clamp(r_envprobe_environment, 0, 1)` and `uReflectionFloor` to
  `material.reflectionFloor ?? clamp(r_envprobe_reflection_floor, 0, 1)`, each when the program has it. Uniforms in
  `brush-fragment-inputs.glsl` next to `uReflectivity`, listed for `brush` and `brush-refract`. Mesh models bind materials
  through the same function but their programs do not list the uniforms (models: cvars only).
- **`brush-shading.glsl`:**
  - After the `uPerformDotLighting` block: `reflectionAmount = max(reflectionAmount, uReflectionFloor);`. Outside the
    block on purpose: a Quake material without a deluxemap skips it, and `tSpecular` is not bound for it (stale), so the
    floor must not read the map there. The normal there is the flat one. Everything after (Fresnel, occlusion, SSR gate,
    bloom) is unchanged, so the floor reflection behaves like a spec-map reflection of that strength.
  - The add-on, after `reflection`:
    ```glsl
    vec3 environmentLight = vec3(0.0);

    if (uEnvironmentLight > 0.0) {
      environmentLight = texel.rgb * envProbeIrradiance(vWorldPos, reflectionNormal)
        * envProbeOcclusion(vWorldPos, surfaceLight) * uEnvironmentLight * uEnvProbeStrength;
    }
    ```
    added to `finalColor` before gamma and fog; not added to the emissive output. `envProbeIrradiance` is 0 without a
    probe, so no extra branch.
- **Cost:** the floor makes SSR march on every surface whose `fresnel × floor × strength` passes `SSR_MIN_WEIGHT` (0.02);
  with `DEFAULT_REFLECTIVITY` at 0.1 a floor of 0.2 already does, on the whole world. Measure with `gpu-bench` with the
  developer's go before giving the cvar a non-zero default.

### Q. Parallax correction: box fixes and the distance cube (Phase 12)

- **Box (`EnvProbePlacement`):**
  - `ProjectionBox(world, origin, reach)` traces the 26 directions of `BOX_DIRECTIONS` (6 axes, 12 edges, 8 corners, unit
    length), `reach` each. For each half axis (+X, −X, ...) it takes the hit points of the 9 directions with a positive
    component that way and sets that side of the box to the median of their coordinates along the axis, pushed out by
    `BOX_MARGIN = 1`. The median ignores one pillar or doorway; the margin covers `DIST_EPSILON` and float error, so the
    surfaces the traces hit are inside the box. Still a shading proxy, not a map query (the decision in "Decisions made
    while planning").
  - New `GrowBoxes(world, probes, primary): EnvProbeBox[]` after `AssignLeafs`: each probe's box grows to contain the
    representative point of every leaf whose primary it is and that has a clear line from the probe's origin
    (`traceFraction === 1`). `EnvProbes.NewMap` computes the boxes after the assignment (today they come with the probe
    records, before it); `EnvProbe.boxMins`/`boxMaxs` stay `readonly`, so build the records after the boxes.
- **Bake (`EnvProbeBaker`):**
  - `#probeFormat()` with HDR: `RGBA16F`, 8 bytes (was `R11F_G11F_B10F`, 4). `memoryBytes` follows. LDR unchanged (RGBA8,
    alpha unused).
  - `bakeTarget`'s depth becomes a texture (`{ storage: 'texture', filter: 'nearest' }`, as `PostProcess`'s scene), so the
    compose can read it.
  - `envprobe-compose.frag` gets `tDepth` and `uPerspective` (`include/depth.glsl`): `#compose` binds the depth texture and
    uploads `Camera.perspective` itself, which at that point still holds the face's 90° projection (compose runs inside
    `#renderFace`, before the restore). Alpha = the distance from the probe origin along the texel's ray:
    `linearizeDepth(depth) * length(vec3(vTexCoord * 2.0 - 1.0, 1.0))` (90° faces: view depth times the length of the
    ray through the texel at depth 1), `PROBE_DISTANCE_INFINITE` (65000, fits half floats) where `depth >= 1.0`, clamped to
    65000. Check the sign of `linearizeDepth`'s result against the bake's projection (the view looks down −Z in GL terms).
  - `R.RenderProbeScene`: `gl.depthMask(false)` around `SkyBox.Draw()` while baking (restore after), so sky texels keep the
    cleared depth. Check that the world pass draws no sky faces of its own in the bake.
  - `envprobe-filter.frag` carries alpha: level 0 copies `.a`; the other levels sum `vec4` instead of `vec3` (same weights),
    so each level holds the lobe's mean distance. The `min(..., 65000)` clamp applies to all four channels.
  - `envprobe-ambient.frag` reads `.rgb` only: unchanged (check).
- **Shader (`envprobe.glsl`):**
  ```glsl
  // r_envprobe_parallax: 1 = refine the box's guess against the distances in the probe's alpha, 0 = box only (and LDR).
  uniform int uEnvProbeParallax;
  const int PARALLAX_STEPS = 2;
  const float PARALLAX_LOD = 0.0;
  // At or beyond this, a probe texel is the sky: infinitely far, no correction.
  const float PROBE_DISTANCE_SKY = 60000.0;

  vec3 parallaxCorrectedDirection(samplerCube probe, vec3 worldPos, vec3 R, vec3 origin, vec3 boxMins, vec3 boxMaxs) {
    vec3 direction = boxProjectedDirection(worldPos, R, origin, boxMins, boxMaxs);   // plain R outside the box or debug 3
    if (uEnvProbeParallax == 0 || uEnvProbeDebug == 3) { return direction; }
    vec3 p = worldPos - origin;
    float pDotR = dot(p, R);
    float pDotP = dot(p, p);
    for (int i = 0; i < PARALLAX_STEPS; i++) {
      float seen = textureLod(probe, direction, PARALLAX_LOD).a;   // not `distance`: a GLSL built-in
      if (seen >= PROBE_DISTANCE_SKY) { return R; }
      // the point along the ray from worldPos whose distance from the origin is what the probe saw there
      float discriminant = pDotR * pDotR - pDotP + seen * seen;
      if (discriminant < 0.0) { break; }     // the ray never gets that close to the origin: keep the last guess
      direction = p + R * (sqrt(discriminant) - pDotR);
    }
    return direction;
  }
  ```
  `sampleEnvProbe` uses it for both probes, each with its own cube, origin and box. A fragment outside the box starts from
  the plain `R`, which the first step turns into a real guess, so the "outside the box" case needs no branch of its own.
  Debug mode 1 (mirror) goes through it; mode 3 turns off both box and distance; new **mode 5** shows
  `fract(distance / 128.0)` of the primary probe along the corrected direction as gray bands, which stay on the reflected
  walls while the camera moves when the correction is right.
- **Binding (`EnvProbes.bind`):** `uEnvProbeParallax` = `r_envprobe_parallax` > 0 and `EnvProbeBaker.isHDR` (`EnvProbes`
  already imports the baker), inside the cached part. Listed for the seven reflecting programs in `ShaderPrograms.ts`. One uniform vector more per
  fragment shader; no sampler.
- **Cost:** two `textureLod` per probe per fragment (four in the blend band), the depth texture instead of a renderbuffer
  in the bake, and the probe memory doubled (I). Measure with `gpu-bench` with the developer's go.

### R. The review's small fixes (Phase 13)

The numbers refer to the findings of "Review of Phases 0 to 12".

- **F0 0 is off (4).** `brush-shading.glsl`: the reflection block runs only `if (reflectionAmount > 0.0 && uReflectivity >
  0.0)`. Nothing else changes; the JSDoc and `docs/qsmat-format.md` already say it.
- **SSR gates (5).** New in `ssr.glsl`: `bool ssrWorthMarching(float weight, float roughness)`, true when `weight × (1 -
  smoothstep(SSR_ROUGH_START, SSR_MAX_ROUGHNESS, roughness)) > SSR_MIN_WEIGHT`, so a surface too rough to show a hit never
  marches. The three callers use it. Models pass `fresnel - ENTITY_F0` scaled by strength and `r_envprobe_entities` as the
  weight, with their own threshold `SSR_MIN_WEIGHT_ENTITY = 0.04`: at the model roughnesses that is the rim where the Fresnel
  has risen to about twice F0 (N·V under about 0.4), which is what the docs promised. The constant is judged in
  Phase 17 with `gpu-bench`.
- **Horizon (6).** `brush-shading.glsl`, where the reflection is computed: `vec3 R = reflect(-reflectionView,
  reflectionNormal)`, `float horizon = clamp(1.0 + HORIZON_FADE * dot(R, normalize(vNormal)), 0.0, 1.0); horizon *=
  horizon;` (`HORIZON_FADE = 1.3`, Russell's value, in `specular.glsl` with a comment and the source); `reflectionWeight
  *= horizon`; SSR marches along `R` bent above the plane: `R + n × max(0.0, 0.02 - dot(R, n))`, normalized, and only when
  `horizon > 0`. `turbulent.frag` needs none (its normal is tilted 0.15 at most) and models have no normal maps.
- **No bloom terms in a bake (7).** The six sites in `BrushModelRenderer` that set `uBloomDlightScale` and
  `uBloomSpecularScale` from `r_bloom_dlight_strength` and `r_bloom_specular_strength` go through two exported functions
  next to `resolveBrushBloomContributionStrength` (`brushBloomDlightScale()`, `brushBloomSpecularScale()`), which return 0
  while `EnvProbeBaker.baking`. Add them to the list of `baking` readers in the JSDoc of `EnvProbeBaker.baking`. The model
  programs write only glow to their emissive output (`alias.frag`): nothing to do there. `ReflectionHistory`'s class
  comment and `docs/reflections.md` say what the history over-brightens (highlights, reflections and dynamic light at
  1 + 0.33 × `r_envprobe_emissive`) and why it stays.
- **Glints by coverage (8).**
  - `EmissionMeter.Measure` returns `{ emission, coverage }` (a readonly record, cached as today): `coverage` = the share
    of the 1,024 read texels whose emission luminance is above `GLOW_TEXEL_THRESHOLD = 0.02` (a module constant with a
    JSDoc line), at least 1 / 1024 when any glows and 0 when none does; `emission` = the mean over the glowing texels only
    (the old mean ÷ coverage, the same power). A texture that does not glow keeps `MIN_EMISSION` dropping it.
  - `GlintFace` gets `coverage`; `MergeFaces` sums `area × coverage` (the glowing area) and weights the emission by it, so
    `radius = √(glowing area / π)`. Model sources: `radius × √coverage`, at least 2. `r_envprobe_glint_list` prints the
    coverage.
  - `glints.glsl`: D at the material's alpha with the representative point's N·H, times `(alpha / alphaWide)²` (Karis'
    normalization); the visibility term keeps `alphaWide`. The calibration comment stays true (at the peak both are `1 /
    (π alphaWide²)`); correct N's claim in this plan.
- **Docs and status (9).** `docs/reflections.md`: what marches SSR (5), the horizon fade (6), the history's limit (7),
  coverage (8).

### S. The probe atlas (Phase 15)

Storage only: draws still bind the pair of their leaf, the picture stays (apart from the octahedral resampling).

- **`lighting/EnvProbeAtlas.ts`** (new, static facade, GL): one `TEXTURE_2D_ARRAY`, edge `2 × size` (`r_envprobe_size`
  stays the bake's cube face size: 128 at 64), levels down to 8 × 8 (5 at 128, the cube's 4 × 4 face), one layer per
  probe, the probe format of today (`RGBA16F` with the distance in alpha, `RGBA8` on LDR), `LINEAR_MIPMAP_LINEAR`,
  `CLAMP_TO_EDGE`. Created by `EnvProbes.NewMap` for the probe count, recreated when the size changes, freed by `Clear`
  and on `gl.shutdown`. The placement's cap is clamped to `MAX_ARRAY_TEXTURE_LAYERS` (at least 256).
- **Octahedral mapping**, new chunk `include/octahedral.glsl` (`vec2 octahedralEncode(vec3 direction)` to 0..1 and `vec3
  octahedralDecode(vec2 uv)`), in Quake axes with the fold on −Z: the upper hemisphere fills the inner diamond, so floors,
  which reflect upward, never read near a fold. `CLAMP_TO_EDGE` and trilinear: across a fold, bilinear filtering is off by
  half a texel at most, which the blur of the rough levels hides. If a seam shows on a smooth ceiling in debug 1, add a
  one-texel gutter per level with two manual `textureLod` per read (record the decision).
- **Filter:** `envprobe-filter.frag` takes the texel's direction from `octahedralDecode(vTexCoord)` instead of
  `faceDirection`, one draw per level into the layer: `RenderTarget.attachColorLayer(texture, layer, level)` (new, next to
  `attachColorCubeFace`, `framebufferTextureLayer`). The bake's six faces, the scratch cube, the compose and the ambient
  measurement stay as they are.
- **Kept bakes:** the layer holds the bake that is shown; `EnvProbeVariantCache` keeps the others as 2D octahedral
  textures of the same size, levels and format. Before a finished bake is filtered into a layer whose current bake the
  cache keeps, that bake is copied out into a texture of the cache (a spare or a new one); showing a kept bake swaps it
  with the layer (`copyTexSubImage3D`/`copyTexSubImage2D` per level through a read framebuffer). No bake is held twice;
  with `r_envprobe_variants 1` nothing is copied. A bake in progress renders into the scratch cube only, as today.
- **Probe data texture** (`EnvProbeAtlas` owns it): `RGBA32F`, a row per probe of `PROBE_DATA_TEXELS` texels: origin and
  max lod, box mins and light, box maxs and whether the probe is shown (0 = black), the six ambient colors. A row is
  written (`texSubImage2D`) when its probe's bake, light or ambient changes (`#finishJob`, `#showKnownBake`, a landed
  readback), never per draw. Float textures are sampleable in core WebGL2 with `NEAREST`; `texelFetch` only.
- **Binding:** `EnvProbes.bind(program, primary, secondary)` writes `uProbeSlots` (`ivec2`: the two indices, -1 for none)
  and the frame-wide switches (strength, debug, blend, occlusion, ambient, parallax) instead of the per-probe uniform sets;
  the atlas is on unit 15 (`tEnvProbes`), the data on 16 (`tEnvProbeData`), the history on 17, in the seven reflecting
  programs. `DefaultTextures.blackCube` becomes a one-layer black array for no probe. Removed: `uProbeOrigin[B]`,
  `uProbeBoxMins[B]`/`Maxs[B]`, `uProbeMaxLod[B]`, `uProbeLight[B]`, `uProbeAmbient[B][0]`, `tEnvProbeB`: about 22 uniform
  vectors less per program. Every test of `uProbeOrigin.w` (whether a probe is bound) reads the primary slot instead,
  Phase 14's static-highlight gate in `brush-shading.glsl` and `entity-lighting.glsl` included: missing it brings the
  lightmap highlight back everywhere.
- **Shaders:** `envprobe.glsl` reads a probe by index (`probeOrigin(index)`, `probeBoxMins(index)`, ...), and
  `sampleProbe(int index, vec3 worldPos, vec3 R, float lod)` does the parallax and the atlas read; `sampleEnvProbe` blends
  the two slots as today.
- **Memory (I):** at size 64, 128² × 8 bytes × 4/3 = 175 KB per probe (the cube: 262 KB), 64 probes 11 MB instead of
  17 MB; the data texture is under 40 KB. `r_envprobe_list` prints the layer.

### T. Probe weights per vertex (Phase 16)

- **`lighting/EnvProbeWeights.ts`** (new, pure, no GL, tested on `test/support/bspTree.ts` worlds like
  `EnvProbePlacement`): `AtPoint(world, probes, point, leaf, fallback, out): number` writes up to `PROBES_PER_POINT` (3)
  pairs of probe index and weight into `out` and returns the count. Candidates are the probes whose leaf the point's leaf
  reveals, nearest first; at most `MAX_WEIGHT_TRACES` (8) traces; the first 3 with a clear line weigh `1 / max(distance,
  MIN_WEIGHT_DISTANCE = 32)²`, normalized. Without one: `fallback` (the leaf's primary from `AssignLeafs`, which has its
  own fallbacks) at weight 1. A face vertex's point: the vertex + the face normal × 8 + up to 8 units toward the face's
  center (at most half the way); in solid, the face's center + normal × 8. Cached per (position, normal), so every copy
  of a vertex gets the same weights.
- **World vertices:** a second vertex buffer parallel to the brush VBO (the same vertex order), 8 bytes a vertex: 8
  normalized `UNSIGNED_BYTE` weights, attributes `aProbeWeights0`/`aProbeWeights1` at locations 11 and 12
  (`ATTRIB_LOCATIONS`). The display-list builders record per vertex its face and per draw range its leaf or batch; after
  the placement, `EnvProbes.NewMap` computes the weights, gives each draw range a **probe list** (at most
  `PROBE_LIST_SIZE` = 8: the union of its vertices' probes, strongest by summed weight; more drops the weakest and
  renormalizes per vertex, counted in the `DPrint` line), writes every vertex's weights into the slots of its range's
  list and uploads the buffer. The VAOs (`opaqueVAO`, `turbulentVAO`) take the two attributes from it. A vertex listed by
  two leafs gets the same weights in both (finding 2).
- **Brush entities and models:** `AtPoint` at the lighting point once per entity, cached per entity, again when it moved
  more than 8 units, a map change or a new placement; the list is its probes. Brush entities draw with the weight
  attributes disabled and the values set with `gl.vertexAttrib4f(11, ...)` and `(12, ...)` before the draw; the model
  programs (`alias`, `mesh`, `player`, `skeletal`) take `uProbeWeights[2]` uniforms. The view model as today, at the
  camera's lighting point.
- **Draws:** `EnvProbes.bindLeaf`/`bindBatch`/`bindEntity` write `uProbeList` (two `ivec4`: indices, -1 unused), cached
  per program by list. `bind(primary, secondary)` and the pair go; `probeOfLeaf` stays (listing, tests, fallback).
- **Shader (`envprobe.glsl`):** the weights arrive as two `vec4` (brush and turbulent vertex shaders pass the attributes
  on; the model programs from the uniforms). `sampleEnvProbe` loops over the 8 slots, skips weights under 0.004, reads
  index, data, parallax and atlas, and divides by the sum of the weights it used. `envProbeOcclusion` takes the weighted
  probe light, `envProbeIrradiance` and the ambient ratio the weighted cubes. `envProbeBlendWeight` and `r_envprobe_blend`
  go. Debug mode 2 tints by the weighted probe colors. "A probe is bound" (the SSR gate, Phase 14's static-highlight gate)
  becomes "the list is not empty".
- **Glints:** `Glints.bind` takes the entity's list (the sources of up to 3 probes) instead of the pair.
- **Placement:** `AssignLeafs` keeps the primary; the secondary, `SECONDARY_MIN_CLEAR` and the pair types go.
- **Coverage:** `r_envprobe_max` goes to 128 if `NewMap` stays under about 1 s on hw_doom and the atlas memory is
  acceptable (22 MB at 128): the script prints the share of vertices without a visible probe (32% at 64, 11% at 128).
- **Load cost:** with the PVS filter and 8 traces the weights must take under 1 s on hw_doom; if not, they are computed
  over frames like the bake (until a range is done it uses its leaf's primary at weight 1). Record which.
- **`scripts/measure-probe-seams.mts`** (dev tool like `measure-bsp-memory.mts`, built first in the phase): loads a BSP,
  runs the placement and the weights in Node and prints the jump at shared coplanar edges (finding 1's metric; per vertex
  only T-junctions can jump), the share of vertices without a visible probe, the list sizes and overflows, and the time.
  Baseline: finding 1.

### U. Tuning (Phase 17)

- **One session with the developer in the browser** (the developer's go; one run at a time, no build next to it). The
  browser passes owed since Phase 3 come with it, on hw_doom, and an id1 map with torches if a build is at hand. Frozen
  views (`docs/browser-verification.md` §8, `scripts/renderer-capture/views/hw_doom-glass.json` plus new views: a glossy
  floor, a bumpy floor at a grazing angle, a row of lamps with the view model under them, a pool, a smooth ceiling).
- **Defaults to settle**, each with its reason in the log: `r_envprobe_reflectivity` and `r_envprobe_roughness` (keep as
  tuning cvars or remove, Phase 14's global test decides), whether glints come back (`r_envprobe_glints`, parked in Phase
  14), `r_envprobe_ambient`, `r_envprobe_environment`, `r_envprobe_emissive` (lamps in reflections are now the only
  highlight of static light), `r_envprobe_occlusion` and its curve, `AMBIENT_MAX_RATIO`, `LIQUID_ROUGHNESS`,
  `SSR_CONE_SPREAD`, `SSR_ROUGH_START`, `SSR_MIN_WEIGHT_ENTITY`, the model kinds' roughness, `ENTITY_F0`.
- **Materials:** every material of `data/hellwave/materials/doom.qsmat.json` and `test.qsmat.json` with a specular map
  or a reflection key gets its `roughness`, `reflectivity`, `reflectmask`, `environmentLight` and `lightSpecular` set
  on purpose (a table in the log: before, after, why). Phase 14's session gives the six materials with `reflectivity`
  their first values; this pass goes through all. Guide: F0 0.02 to 0.05 for stone, plaster, plastic and paint,
  0.04 to 0.08 with a low roughness for wet or polished surfaces; metals 0.5 to 1 (F0 is gray here, see Non-goals);
  roughness 0.25 or below where the reflection should show a picture at probe size 64.
- **Costs** with the developer's go (`gpu-bench`, MSAA 4): `r_ssr` 0 against 1, `r_envprobe_parallax` 0 against 1, the
  atlas loop against Phase 12's build (a worktree, never swapped files: the watch build picks them up).
- **Docs:** a short "Tuning reflections" section in `docs/qsmat-format.md` (ranges, which key shows how on screen).

### V. Cube maps are the specular (Phase 14)

The problem and the decisions: "Review of the look (2026-12-11)" and the two decision lists after it. Facts below checked
at `ce5dab12`.

- **What a brush surface shows** (`include/brush-shading.glsl`, so `brush` and `brush-refract`: world, brush entities,
  glass):

  | Term | A probe is bound | No probe bound (`r_envprobe 0`, before the first bake) | In a bake |
  | --- | --- | --- | --- |
  | Static highlight (lightstyles along the deluxemap) | none | as today: `specularTexel × ggxLobe4 × lightSpecular` | none |
  | Reflection (probe, SSR) | if `uReflectivity > 0`: Fresnel(F0 = `uReflectivity`, roughness) × `reflectionMask` × strength × horizon, the probe part × occlusion | none | none (as today) |
  | Dynamic-light highlight (brush entities; the world's `uDynamicShadeLight` is 0) | `highlightMask × ggxSpecular(F0 = highlightF0) × dynamicStrength × lightSpecular` | the same | none (no dlights) |

  with, in the shader:
  ```glsl
  // inside the uPerformDotLighting block (outside it tSpecular is not bound and stale, so the defaults below stay)
  vec4 specularSample = texture(tSpecular, vTexCoord.xy);
  float specularTexel = uReflectMask ? dot(specularSample.rgb, LUMINANCE_WEIGHTS) : specularSample.r;
  // before the block: specularTexel = 0.0, reflectionMask = 1.0
  float reflectionMask = uReflectMask ? specularTexel : 1.0;
  // a material that reflects lights its dynamic highlight like its reflection; any other keeps its specular map
  bool reflects = uReflectivity > 0.0;
  float highlightMask = reflects ? reflectionMask : specularTexel;
  float highlightF0 = reflects ? uReflectivity : DIELECTRIC_F0;
  bool staticHighlight = uStaticHighlight > 0.5 && uProbeOrigin.w < 0.5;   // uniform: no divergence
  ```
  `reflectionAmount` becomes `reflectionMask` (it was `specIntensity`, then `max(…, uReflectionFloor)`); the gate stays
  `reflectionAmount > 0.0 && uReflectivity > 0.0`. `styleSpecular` is computed only when `staticHighlight` (else
  `vec4(0.0)`). `DIELECTRIC_F0 = 0.04` goes into `specular.glsl` (the value of `ENTITY_F0`; `entity-lighting.glsl` may use
  it for that constant). Bloom, occlusion, horizon, SSR and the debug modes are unchanged.
- **`ggxSpecular`**, new in `include/specular.glsl` (`shader-chunks`):
  ```glsl
  /**
   * Specular of a light, in the units this engine's diffuse light uses (a white diffuse surface lit by it shows the
   * light's value): π × GGX D × height-correlated Smith visibility × Schlick Fresnel × N·L. π × D is a² / d².
   */
  float ggxSpecular(vec3 N, vec3 V, vec3 L, float roughness, float F0) {
    float NdotL = clamp(dot(N, L), 0.0, 1.0);
    float NdotV = max(dot(N, V), 1e-4);
    vec3 H = normalize(L + V);
    float NdotH = clamp(dot(N, H), 0.0, 1.0);
    float alpha = max(roughness * roughness, 0.002);
    float a2 = alpha * alpha;
    float d = NdotH * NdotH * (a2 - 1.0) + 1.0;
    float visibility = 0.5 / max(NdotL * sqrt(NdotV * NdotV * (1.0 - a2) + a2) + NdotV * sqrt(NdotL * NdotL * (1.0 - a2) + a2), 1e-4);
    float fresnel = F0 + (1.0 - F0) * pow(1.0 - clamp(dot(V, H), 0.0, 1.0), 5.0);

    return a2 / (d * d) * visibility * fresnel * NdotL;
  }
  ```
  Head-on its peak is `F0 / (4 α²)`: 0.09 at roughness 0.577 and F0 0.04, where `ggxLobe` gives 1. L is the vector
  today's code already treats as the light direction: `vDynamicLightVec`, which both vertex chunks build as
  `normalize(worldPos - uDynamicLightVec)` and the diffuse term dots with N (`entity-vertex.glsl`, `brush-vertex.glsl`).
  The sign reads backwards for a position; check what the uniform holds before touching it, and keep the highlight on
  the side the diffuse light is. Normalize it per fragment (an interpolated unit vector is not one). `ggxLobe`, `ggxLobe4`
  and `GGX_REFERENCE_ALPHA2` stay for the static fallback; say so in their comment.
- **Models** (`include/entity-lighting.glsl`): `dynamicSpecular = ggxSpecular(N, V, normalize(vDynamicLightVec),
  specularRoughness, ENTITY_F0) × uDynamicShadeLight × pointShadow` (no `specularIntensity`); the no-probe branch's
  `staticSpecular` gets `× uStaticHighlight`, so a static decoration draws no highlight into a probe. `specularIntensity`
  then only scales that branch: update `computeEntityLighting`'s JSDoc. The probe branch is unchanged.
- **`uStaticHighlight`:** `FrameUniformOverrides.staticHighlight` (readonly boolean with JSDoc), `false` in
  `ENV_PROBE_BAKE_UNIFORMS`; `FrameUniforms.Upload` writes 1, or 0 when the override is `false`, to every program that has
  the uniform, as it does `uSSR`. Listed for `brush`, `brush-refract`, `alias`, `mesh`, `player`, `skeletal`; declared in
  `brush-fragment-inputs.glsl` and `entity-lighting.glsl`.
- **The mask, `reflectmask`:**
  - `MaterialDefinition.reflectmask?: string` (an image path, FTE's key name), loaded by `QSMatLoader.load` like the four
    texture categories (`GLTexture.FromImageFile`, cached by path). The loop assigns `pbr[category]`: map the key to the
    property `PBRMaterial.reflectMask: GLTexture | null` (JSDoc: what it masks, that it takes the specular map's sampler)
    and free it in `free()`.
  - `MaterialBinder.#bindPBR` binds `material.reflectMask ?? material.specular ?? blacktexture` on `tSpecular` and writes
    `uReflectMask` 1 when it bound a mask, else 0; `#bindQuake` writes 0 (also without a deluxemap: a stale 1 from the
    previous material would turn the next one's black map into its reflection mask). Declared `uniform bool
    uReflectMask;` in `brush-fragment-inputs.glsl`, listed for `brush` and `brush-refract`.
- **Who reflects:** `#bindSurfaceParameters` writes `uReflectivity = material.reflectivity ??
  clamp(r_envprobe_reflectivity, 0, 1)` and `uRoughness = material.roughness ?? clamp(r_envprobe_roughness, 0.05, 1)`.
  New cvars in `RendererCvars` (archived, descriptions per `docs/console.md`): `r_envprobe_reflectivity` 0,
  `r_envprobe_roughness` 0.577 (`DEFAULT_ROUGHNESS`, whose JSDoc says it is the cvar's default now). A key always wins,
  also 0. Remove `DEFAULT_REFLECTIVITY`; fix the JSDoc of `BaseMaterial.reflectivity`/`roughness` and
  `MaterialDefinition.reflectivity` ("Default 0.04" is wrong since Phase 0's temporary values).
- **Removed:** `BaseMaterial.reflectionFloor`, `MaterialDefinition.reflectionFloor`, its branch in
  `QSMatLoader.applySurfaceParameters`, `uReflectionFloor` (chunk, `ShaderPrograms.ts`, binder), the cvar
  `r_envprobe_reflection_floor` and their tests. A file with the key still loads (the loader reads known keys only:
  check, and keep a test).
- **Glints:** `r_envprobe_glints` default 0. Tests that need glints set the cvar themselves. Nothing else changes.
- **Not touched:** `turbulent.frag`, `envprobe.glsl`, `ssr.glsl`, the bake and probe code, `environmentLight`.
- **Cost:** none by default (fewer highlights, the same reflections on fewer surfaces). With `r_envprobe_reflectivity`
  above 0 every brush surface reflects and marches SSR where `ssrWorthMarching` lets it: compare `r_ssr 0` in the session
  if it is slow; no `gpu-bench` needed for a test setting.
- **The look session**, the end of the phase, with the developer's go (one GPU run at a time, no build next to it):
  1. Headless, on the real GPU (`browser-ui-verification`, hellwave on hw_doom): every program compiles and links; frozen
     views (`docs/browser-verification.md` §8, `scripts/renderer-capture/views/hw_doom-glass.json` plus a METAL wall, the
     FLAT_FLAT5_4 floor, a bumpy floor at a grazing angle, DEV_GLASS) from Phase 13's commit `ce5dab12` (built in a
     worktree, never by swapping files: the watch build picks them up) against this phase; the same views in
     `r_envprobe_debug 1` (Phase 13's oddity: debug 1 identical to the normal view) and with `r_envprobe 0` (the old
     highlight back).
  2. The developer in their own browser: the global test (`r_envprobe_reflectivity` 0.04 and 0.1 with
     `r_envprobe_roughness` 0.577, 0.3 and 0.15); starting values for the six materials that set `reflectivity`. Their
     current values were raised against dark specular maps: with the mask at 1 they reflect 11 (METAL, STARTAN3) to 20
     (FLAT_FLAT5_4) times as strongly as before (DEV_GLASS 1.7 times). U's guide gives starting points. Values go into
     `data/hellwave` only with the developer's go (Status: its own repo, uncommitted edits); `reflectionFloor` keys there
     are harmless and can go with the developer's go.
  3. A look at `r_envprobe_size 128` on the sharpest floor (re-bakes everything): record the opinion for Open questions.
  4. Record what was seen, decided and not checked in the log.

### W. A temporal filter for SSR (Phase 14b)

**The problem.** While the camera moves, SSR reflections flicker and shimmer, most on bumped reflective floors and on
liquids (an example: Hellwave's Doom pack, FLAT_FLAT5_4 at a grazing view). The first fix (the follow-up to Phase 14,
`5170266b`: footprint-aware mip, firefly-weighted history) took part of it away. Nothing is kept across frames, so
everything left is a per-pixel, per-frame decision:
- **hit or miss:** 24 growing steps and 4 refinements against point-sampled history depth; a bumped normal changes the
  ray's direction from one texel of the normal map to the next, and with every sub-pixel move of the camera a pixel lands
  on another texel, so neighbors flip between hit and probe independently;
- **where the hit lands:** the refined point is coarse at the far steps (a step / 16);
- **the confidence fades:** edge, end of the march, facing, thickness.

**Step 1, attribution (before any design is picked).** `r_envprobe_debug 6` shows the confidence alone (gray; black a
miss, dark blue no march), `7` the hit's color at full strength (`ssrDebugColor` in `ssr.glsl`, on world surfaces,
brush entities and liquids). The developer moves the camera with both:
- **6 flickers** (the confidence flips): the hit test is the cause, not the read. Only something kept across frames, or
  a march whose decision changes smoothly, removes it.
- **only 7 flickers**: the read is the cause (where the hit lands, the mip); the history's own stability matters.
- **neither, but the lit view does**: the composition (probe against hit, where the two differ in brightness), or
  something outside SSR (the normal map's own shading aliasing, the highlight).

**Constraints found in the code** (they rule out two of the brief's shapes):
- **No sampler unit is free in `brush`**: it reads exactly 16 in its fragment stage (WebGL2's guaranteed minimum,
  guarded by a test; decisions for Phases 7 and 8). A forward shader cannot read a second, separate buffer of
  accumulated SSR next to the history.
- **SSR as a post pass was declined** (decisions with the developer, 2026-12-06): it has to take the probe's share back
  out per pixel, which needs two more MSAA attachments (about 80 MB at 1080p MSAA 4) written by every scene program.

**The forks** (for the developer after step 1; recommendation below):
1. **Accumulate the reflection itself, inside the history.** The history becomes a two-layer texture array, still one
   sampler on unit 17 (`sampler2DArray`): layer 0 is today's picture and depth, layer 1 the accumulated SSR result
   (hit color and confidence) at half resolution. The reflecting programs write their SSR result (`hit.rgb`, `hit.a`)
   to a third scene attachment, enabled with `gl.drawBuffers` only while they draw (other programs need no third
   output). The capture halves it into layer 1 next to layer 0. Next frame a reflecting fragment projects its own
   position with the history camera, reads layer 1 there, and blends: `ssr = mix(current, accumulated, α)`.
   - **Reprojection:** camera only (no motion vectors): the fragment's world position through the history camera, as
     the march already projects. Moving things reflect one frame late anyway.
   - **Rejection:** layer 0's depth at that spot must match the fragment's own view depth in the history camera (within
     about two history texels, as `SSR_PLANE_TEXELS`), else it is a disocclusion and the current result is taken alone;
     this also discards the third attachment's stale texels under a later non-reflecting draw (a pixel there has the
     occluder's depth). Off-screen, no data (depth 0), and a texel whose layer-1 alpha says "no march" are rejected too.
     A neighborhood clamp is not affordable in a forward shader (9 more reads per marching fragment); confidence is
     clamped to the current frame's ± a margin instead (to try, not settled).
   - **Blend factor:** α = 0.9 (about 10 frames), lower where the camera moved far (the reprojected uv's distance from
     the fragment's own uv, in history texels).
   - **Costs:** one more MSAA color attachment (RGBA16F: about 66 MB at 1080p MSAA 4; RGBA8 with the color stored as
     `c / (1 + c)` halves it, to try), its resolve, a second layer in the history (half resolution, +1 read per marching
     fragment), the `drawBuffers` switch around reflecting draws, ghosting where rejection misses.
   - Covers all three causes: hit/miss flips, the landing point and the fades average out.
2. **Accumulate the history picture only.** The capture blends each new layer-0 frame with the previous one,
   reprojected by the stored camera, depth-rejected. Cheap and contained (no new attachment, no shader change in the
   reflecting programs), but it steadies only what the rays read, not whether they hit.
3. **Jitter plus 1.** Interleaved gradient noise by pixel and frame index offsets the march's start (a fraction of the
   first step) and the refinement, so banding and stepping turn into noise that 1 averages away. Only with 1.
4. **Full TAA.** Out of scope unless the developer wants it.
5. **(not temporal) Make the decision stable instead of averaging it:** raise the roughness the march sees by the
   normal map's variance at the pixel's footprint (Toksvig: the mip of the normal map is shorter where it varies), so a
   distant bumped floor fades into the probe instead of flipping, and/or a hierarchical march (min-depth mips in the
   history's alpha, built by the capture instead of `generateMipmap`). No memory; does not cure a near floor.

**Step 1's result (2026-12-11):** 6 steady, 7 flickers: the read. Debug 8 and 9 split it further (the log of
Phase 14b): **none of 8 and 9 is jumpy, so the picture itself is the cause, and fork 2 is built** (the plan's mapping
below; the developer did not pick it in so many words: veto if you disagree). Fork 1's third attachment is not needed.
As built: the clamp is the 4 × 4 source texels around the block (min/max), not a margin on the confidence; both colors
are weighted 1 / (1 + luminance) in the blend; the depth test accepts any of the four texels of the bilinear read
within 5% of the depth; α 0.9 with no lowering by camera speed (the clamp and the depth test do that per texel). **Recommendation, depending on step 1:** if 6 flickers, **1** (with 3 as a second step if banding remains; 5's Toksvig
term is a cheap addition for far floors). If only 7 flickers, **2**. In both cases the plan needs the developer's go
on the memory of 1's attachment.

**Lifecycle (for 1 and 2):** the accumulated layer is invalid wherever the history is (map change, resize, `r_ssr` off
then on, GL restart: `ReflectionHistory.invalidate` and `Forget` clear it), and on a teleport-sized camera jump (the
reprojection's rejection does that per pixel, no special case). Inside a probe bake `uSSR` is 0: no march, no write to
the third attachment (the bake's target has none), no blend. A new cvar `r_ssr_temporal` (default 1, archived, not a
cheat; `docs/console.md`) turns the filter off for before/after comparisons: off, the shaders take the current result
alone and the capture skips layer 1.

**Cost to measure** (with the developer's go, one run): `gpu-bench` (`scripts/renderer-capture/gpu-bench.mjs`,
`views/hw_doom-reflections.json`) with `r_ssr_temporal` 0 and 1, and the section `reflection history` in `r_speeds 2`.

## Phasing

Each phase: ESLint clean, `npm run typecheck` zero, `npm test` green, docs of the phase updated, and for phases that
change pixels a browser pass (`browser-ui-verification`). GPU benchmarks and browser runs heat the developer's
notebook: ask before each, run one at a time, never in parallel with a build. Each phase ends with its log
(`### What actually shipped in Phase N (date)` at the end of this file) and an updated `## Status`, as
`plan-first-workflow` describes; commits only after the developer confirms, on the `reflections` branch.

### Phase 0: roughness, reflectivity, GGX highlights

A. Shippable alone: no frame cost, highlight shape changes, default-roughness brush surfaces keep their peak.
Verify on `hw_doom` (Doom pack spec maps) and an id1 map with a deluxemap compile: before/after screenshots of the
same frozen view (`docs/browser-verification.md` §8, `scripts/renderer-capture/`), plus a test material at roughness
0.2 and 0.9 to see the range.

### Phase 1: probe set (no pixels change)

B. Placement, boxes, leaf and batch assignment, style masks, `r_envprobe_list`, cvars, the id1 `env_cubemap`
entity (committed inside the id1 repository first, then the pointer). Load-time cost measured on `hw_beach` and an
id1 map (print it with `DPrint` in development builds). Unit tests carry this phase.

### Phase 2: baking and world reflections

C and the world part of D: formats, `RenderTarget` format and cube faces, `blackCube`, bake and filter programs,
`FrameUniforms` overrides, `LightStyles.BeginBake/EndBake/BakedValue`, `R.RenderProbeScene`/`R.DrawEntities`,
the `baking` reads, initial time-sliced bake, brush shading with probes, debug modes, the face-table test. Browser
pass with `r_envprobe_debug 1` on a floor (orientation, box projection), `2` (assignment), then normal view with
`r_bloom 1` (lamps glint and bloom). Measure the frame cost of shading and the bake cost per face
(`scripts/renderer-capture/gpu-bench.mjs`, `r_speeds 2` section `env probes`). Then two judgements for the
developer, with screenshots: `r_envprobe_size 64` against `128` on a glossy floor (keep 64 unless 128 is clearly
better, note the memory from `r_envprobe_list`), and whether leaf seams on a large floor need probe blending (a
follow-up phase if so).

### Phase 3: models

D's model part. Browser pass: a monster under a lamp and in the dark, the view model, `r_envprobe_entities 0` back
to today's look.

### Phase 4: re-bake on lightstyle changes

E. A map with a switched light (a `light` with `targetname` and `START_OFF`, toggled by a button or trigger): toggle it,
the reflection follows within a few frames with no frame-time spike beyond one face (`r_speeds 2`).

### Phase 5: liquid reflections

F. A map with `_qs_waterreflection "1"`: opaque water, translucent water, refracting water; looking straight down
shows little reflection, grazing much.

### Phase 6: SSR on liquids and glass

G. Ships with `r_ssr 1`. Measure with and without (`gpu-bench`, MSAA 4, 1080p) and record the cost. Browser pass:
a lamp next to a pool reflects at its place on screen and keeps reflecting (probe) when it leaves the screen.

### Phase 7: two-probe blending and specular occlusion

J and K. Browser pass: `r_envprobe_debug 2` on a large floor shows a gradient between two probes instead of an edge; hw_doom
at 941 -592 -7 (the room of the seam follow-up) still shows no other room; in the normal view the seam is gone, a dark corner
reflects less than the lit middle of its room, a monster walking between two probes does not pop, and
`r_envprobe_blend 0` plus `r_envprobe_occlusion 0` give Phase 6's picture. With the developer's go: the frame cost with
blending on and off (`gpu-bench`).

#### Phase 7 step by step

Do the steps in order; each names the file, what changes, and the trap to avoid. Paths are under
`source/engine/client/renderer/` unless they start with `source/`, `test/` or `docs/`. Facts below were checked against
the code on 2026-12-06; if a line moved, search for the quoted code.

1. **Start.** `git checkout reflections` (engine) and the same branch in `source/game/id1` (not touched in this phase).
   `git status` shows only the untracked `source/game/hellwave/`. Read `## Status`, J and K.
2. **Pairs: `lighting/EnvProbePlacement.ts`.**
   - Add `export interface EnvProbeLeafPairs { readonly primary: Int16Array; readonly secondary: Int16Array; }` and
     `const SECONDARY_MIN_CLEAR = 2;` next to `MAX_CANDIDATES`.
   - `AssignLeafs(world, probes)` returns `EnvProbeLeafPairs` (both arrays `leafCount` long, filled with -1). The primary
     is still `#chooseProbe(...)`. The secondary is a new `#chooseSecondary(world, probes, leaf, samples, primary)`.
   - Move the `byDistance`/`seen` lists at the top of `#chooseProbe` into one helper (for example
     `#rankCandidates(world, probes, leaf, samples)` returning both lists) and call it from both methods, so the ranking is
     not written twice.
   - `#chooseSecondary`: walk `seen.slice(0, MAX_CANDIDATES)` in distance order, skip `primary`, count the samples with
     `world.traceFraction(sample, probe.origin) >= 1`, return the first probe whose count is at least
     `Math.min(SECONDARY_MIN_CLEAR, samples.length)`. Return -1 if none. Only `seen` (the PVS list): never the
     all-probes fallback `#chooseProbe` has. Do not copy `#chooseProbe`'s early `break`.
   - `AssignBatches` stays as it is; it is called twice (step 3).
   - Update the JSDoc of `AssignLeafs` (it returns two probes per leaf, and why the secondary needs two clear points).
3. **`lighting/EnvProbes.ts`.**
   - `EnvProbe` gets `light: number` (JSDoc: luminance of the light at the probe for the bake that is shown, in shader
     units, 0 = unknown, no occlusion). `NewMap` initializes it to 0.
   - Keep `#leafProbes`/`#batchProbes` for the primary; add `#leafSecondary: Int16Array` and
     `#batchSecondary: Map<WorldSurfaceBatch, number>`. In `NewMap`: `const pairs = EnvProbePlacement.AssignLeafs(...)`,
     then `AssignBatches(chains, pairs.primary)` and `AssignBatches(chains, pairs.secondary)` with the same `chains`
     (compute that array once). `Clear()` resets the new fields too.
   - `bind(program, primary, secondary = -1)`. Resolve both indices with today's rule (baking, `r_envprobe 0`, -1 or an
     unbaked cube → none). Bind `tEnvProbe` and `tEnvProbeB` on **every** call (`(cube ?? DefaultTextures.blackCube)
     .bind(program.tEnvProbeB!)`), as `tEnvProbe` is today: the texture units are shared by all programs. Only the
     uniform writes are skipped on a repeat; the cache key covers both, for example `(keyA + 1) * 65536 + (keyB + 1)`.
     New uniforms per bind: `uProbeOriginB` (w = index + 1, or all 0 for none), `uProbeBoxMinsB`, `uProbeBoxMaxsB`,
     `uProbeMaxLodB`, `uProbeLight`, `uProbeLightB`, `uEnvProbeBlend` (the cvar clamped to 0..0.5), `uEnvProbeOcclusion`
     (the cvar clamped to 0..1). In the "no primary" branch also write `uProbeOriginB` w = 0.
   - **Trap:** while `EnvProbeBaker.baking`, B must be the black cube too. A kept bake's cube map can be the one being
     rendered into, and binding it would be a feedback loop.
   - New `leafOfEntity(entity): number` (the body of today's `probeOfEntity` without the last lookup, -1 without a
     world); `probeOfEntity` uses it. New `bindLeaf(program, leaf)` (-1 = none), `bindBatch(program, batch)`.
     `bindEntity` binds `bindLeaf(program, leafOfEntity(entity))` and then writes `uEnvProbeEntities` as now.
4. **Call sites: `models/BrushModelRenderer.ts`** (search `EnvProbes.bind(`): the leaf loop of `renderWorld` →
   `EnvProbes.bindLeaf(program, leaf)`; the two batch sites → `EnvProbes.bindBatch(...)`; the three entity sites →
   `EnvProbes.bindLeaf(program, EnvProbes.leafOfEntity(e))`. Do not call `bindEntity` there: brush programs have no
   `uEnvProbeEntities`. The model renderers already call `bindEntity` and need no change.
5. **The light at the probe: `lighting/EnvProbeBaker.ts`.**
   - Add `static #lightAt(origin: Vector): number`: `LightStyles.BeginBake(clientRuntimeState.clientEntities.lightstyle)`,
     then in `try` `const [light] = LightSampler.LightPoint(origin)`, return
     `(0.2126 * light[0] + 0.7152 * light[1] + 0.0722 * light[2]) / 128`, `finally` `LightStyles.EndBake()`.
   - **Units, already checked:** `RecursiveLightPoint` sums `byte × style × 22 / 256`; the shader's lightmap term is
     `byte / 255 × style / 255 × 43.828125`, which is the CPU value divided by 127.5. Models' `uAmbientLight` is the
     `LightPoint` value divided by 128 (`EntityLighting.CalculateLightValues`). So `/ 128` puts all three in one unit;
     write that as a comment above the division.
   - `BakeJob` gets `readonly light: number`, set in `#startJob` with `#lightAt(probe.origin)` (the styles then are the
     state the job bakes). In `#finishJob`, where `job.probe.texture = job.texture` is set, also set
     `job.probe.light = job.light`. In `#showKnownBake`, after `probe.texture = known`, set
     `probe.light = EnvProbeBaker.#lightAt(probe.origin)`: the current styles are the kept bake's state.
6. **Shaders** (load the `shader-chunks` skill first).
   - `shaders/include/envprobe.glsl`: add the uniforms of step 3 (`uniform samplerCube tEnvProbeB;` and so on) and
     `const vec3 LUMINANCE_WEIGHTS = vec3(0.2126, 0.7152, 0.0722);` (the same weights as step 5). Give
     `boxProjectedDirection` the box as parameters (`origin`, `boxMins`, `boxMaxs`) so both probes use it. Add:
     ```glsl
     float envProbeBlendWeight(vec3 worldPos) {
       if (uProbeOriginB.w < 0.5 || uEnvProbeBlend <= 0.0) {
         return 0.0;
       }

       float distanceA = length(worldPos - uProbeOrigin.xyz);
       float distanceB = length(worldPos - uProbeOriginB.xyz);

       return smoothstep(0.5 - uEnvProbeBlend, 0.5 + uEnvProbeBlend, distanceA / max(distanceA + distanceB, 1e-4));
     }

     float envProbeOcclusion(vec3 worldPos, float surfaceLight) {
       float probeLight = mix(uProbeLight, uProbeLightB, envProbeBlendWeight(worldPos));

       if (probeLight <= 0.0) {
         return 1.0;
       }

       return mix(1.0, clamp(surfaceLight / probeLight, 0.0, 1.0), uEnvProbeOcclusion);
     }
     ```
     `sampleEnvProbe` reads A as now, then `float weightB = envProbeBlendWeight(worldPos);` and, only
     `if (weightB > 0.001)`, reads B with its own box and `uProbeMaxLodB` and mixes. (The early return keeps
     `smoothstep` from getting equal edges when the blend is 0.)
   - `shaders/include/brush-shading.glsl`: after `lightmapStyles` exists, `float surfaceLight =
     dot(vLightstyleBrightness * lightmapStyles, LUMINANCE_WEIGHTS);`. Multiply the probe sample by
     `envProbeOcclusion(vWorldPos, surfaceLight)` **before** it goes into `refineReflection(...)`, so `brush-refract`'s
     screen-space hit stays unoccluded. Debug mode 2: mix the hash colors of A (`uProbeOrigin.w`) and B
     (`uProbeOriginB.w`) by `envProbeBlendWeight(vWorldPos)`.
   - `shaders/include/entity-lighting.glsl`: in the probe branch, multiply by
     `envProbeOcclusion(vWorldPos, dot(uAmbientLight, LUMINANCE_WEIGHTS))`.
   - `shaders/turbulent.frag`: nothing to change; it gets the blend through `sampleEnvProbe` and no occlusion.
7. **`programs/ShaderPrograms.ts`.** For `brush`, `brush-refract`, `turbulent`, `alias`, `mesh`, `player`, `skeletal`:
   append `'tEnvProbeB'` to the texture list (every one of these lists has 16 entries ending in `'tEnvProbe'` today, so
   it lands on unit 16), and append to the uniform list `'uProbeOriginB', 'uProbeBoxMinsB', 'uProbeBoxMaxsB',
   'uProbeMaxLodB', 'uProbeLight', 'uProbeLightB', 'uEnvProbeBlend', 'uEnvProbeOcclusion'`. A uniform a program does
   not use (turbulent's occlusion) gets a null location, and writing to it is a no-op.
8. **Cvars: `resources/RendererCvars.ts`.** `envProbeBlend` (`r_envprobe_blend`, `'0.15'`, `Cvar.FLAG.ARCHIVE`) and
   `envProbeOcclusion` (`r_envprobe_occlusion`, `'1'`, archive), descriptions in the style of the neighbors
   (`docs/console.md`). Register them after `r_envprobe_variants` and add both names, in the same order, to the list in
   `test/renderer/renderer-init.test.ts`. No change handler is needed: `EnvProbes.resetBinds()` runs every frame, so
   the next bind writes the new value.
9. **Tests** (load `writing-engine-tests`): exactly the Phase 7 list in `## Testing`. For the sampler budget test, in the
   "the shaders of the engine" block of `test/renderer/shader-library.test.ts`, for every
   `realLibrary.programIdentifiers` count the matches of
   `/^\s*uniform\s+(?:(?:highp|mediump|lowp)\s+)?sampler\w+\s+\w+/gm` in `realLibrary.build(id).fragment.source` and
   assert each is at most 16, naming the program in the message. Today `brush` declares 14, so it will be 15 after this
   phase and 16 after Phase 8.
10. **Docs**: the Phase 7 entry of `## Documentation`.
11. **Check:** `npx eslint --fix` on every changed `.ts`, `npm run typecheck` (zero), `npm test`
    (`test/physics/navigation.test.ts` may hit its 30 s limit in the full run; run it alone if so), and the
    glslang compile in `shader-library.test.ts` (needs `glslangValidator` on the PATH: it is on this machine).
12. **Browser pass** (`browser-ui-verification`) only after the developer says go; then log the phase, rewrite
    `## Status` and ask about the commit (`plan-first-workflow`).

### Phase 8: SSR on every reflecting surface, from the last frame

L. Browser pass: a glossy floor (Doom pack, hw_doom) reflects the lamps and walls on screen where they are and the probe
where they leave the screen, with no seam at the edge fade; strafing and turning do not smear (the history camera); an
opening door shows in the reflection at most a frame late; liquids and glass look as in Phase 6 (now from the history);
models pick up the scene at grazing angles; the view model never reflects; `r_ssr 0` gives Phase 7's picture. With the
developer's go: `gpu-bench` with and without `r_ssr` (MSAA 4, 1080p), the capture's own cost (`r_speeds 2`, section
`reflection history`), and half against full resolution history on a sharp floor (screenshots; keep half unless full is
clearly better).

#### Phase 8 step by step

Same conventions as Phase 7's steps. Phase 6 is one commit, `b3b2d6f8`: `git show b3b2d6f8 -- <file>` shows exactly
what it added to a file, which is the map for the removals in step 7.

1. **Start.** As Phase 7 step 1; read `## Status`, the Phase 7 log and L. Load `shader-chunks`.
2. **The history: new `postprocess/ReflectionHistory.ts`** (static facade; model the full-screen draw on
   `EnvProbeBaker.#compose`).
   - State: `#target: RenderTarget | null` (`name: 'reflection-history'`, `color: [{ storage: 'texture', filter: 'linear',
     format: 'rgba16f' }]`, `depth: null`), `#valid = false`, `maxLod = 0`, and the capture camera:
     `readonly viewOrigin = new Vector()`, `readonly viewAngles = new Float32Array(9)`,
     `readonly perspective = new Float32Array(16)` (copied, never referenced: the camera arrays change every frame).
   - `static wanted(): boolean`: `r_ssr` is on, `r_envprobe` is on and `EnvProbeBaker.isHDR` (no float extension → no
     SSR; `isHDR` already prints the LDR notice once).
   - `static get usable(): boolean`: `wanted() && #valid`.
   - `static capture(): void`: when not `wanted()`, set `#valid = false` and return (so turning `r_ssr` off and on again
     never shows an old frame; this polling replaces a cvar subscription, as `EnvProbeBaker.#checkSettings` polls). Size = `max(1, floor(PostProcess.width / 2))` ×
     `max(1, floor(PostProcess.height / 2))`; on a size change resize and set `#valid = false` before drawing.
     `Frame.beginPass('reflection-history', target, PostProcess.colorTexture, [PostProcess.emissiveTexture,
     PostProcess.depthTexture])`, bind, viewport to the size, disable depth test, cull and blend, use program
     `reflection-history`, bind the three textures, set `uEmissiveScale` (`r_envprobe_emissive`), draw 3 vertices,
     `Frame.endPass()`. Then bind the color texture, `gl.generateMipmap(gl.TEXTURE_2D)`, set `TEXTURE_MIN_FILTER` to
     `LINEAR_MIPMAP_LINEAR`, `maxLod = floor(log2(max(width, height)))`. Copy the camera (`Camera.refdef.vieworg`,
     `Camera.rotation`, a `number[]` of 9, and `Camera.perspective`), `#valid = true`, `RenderTarget.unbind()`.
   - `static invalidate(): void` (`#valid = false`) and `static Shutdown(): void` (free the target). Call `invalidate`
     from `R.NewMap` and `R.ClearAll`. Free the target on `gl.shutdown`, as `PostProcess.shutdown` does for its own.
   - `static bindForFrame(): void`: binds the history color texture when `usable`, else `DefaultTextures.blacktexture`,
     to unit 17 (`gl.activeTexture(gl.TEXTURE0 + 17)`, or the `bind(17)` of the texture class). Unit 17 belongs to this
     texture alone in every program, so once per frame is enough.
3. **The capture program:** new `shaders/reflection-history.vert` (a copy of `envprobe-compose.vert`) and
   `shaders/reflection-history.frag`. For each output texel read the four source texels `2 × gl_FragCoord.xy` +
   (0,0), (1,0), (0,1), (1,1) with `texelFetch` from `tColor`, `tEmissive`, `tDepth`. rgb = the average of
   `pow(color, 1 / uGamma) + pow(emissive, 1 / uGamma) * uEmissiveScale`. a = the smallest `linearizeDepth(depth)`
   (`#include "depth.glsl"`) among the texels whose depth is at least `VIEW_MODEL_DEPTH_FAR = 0.3` (the view model is
   drawn at `gl.depthRange(0.0, 0.3)`, `R.ts`); 0 when all four are below it ("no data"). Register it in
   `ShaderPrograms.ts`: uniforms `['uGamma', 'uPerspective', 'uEmissiveScale']`, textures
   `['tColor', 'tEmissive', 'tDepth']`. `FrameUniforms` already writes `uGamma` and `uPerspective` to every program that
   lists them.
4. **Wiring.**
   - `screen/ScreenFrame.ts`, `#resolve()`: `const drawn = PostProcess.active;` before `PostProcess.end();`, then
     `if (drawn) { ReflectionHistory.capture(); }` right after it. Check that `PostProcess.resolve` sets its own
     viewport; if not, restore the one `end()` left.
   - `R.ts`, where `PostProcess.requestSceneCapture(...)` is called (`PreRenderScene`): add
     `|| ReflectionHistory.wanted()` to that one expression. **Trap:** do not call `requestSceneCapture` a second time
     anywhere; the last call of the frame wins.
   - `R.SetupGL`, right after `FrameUniforms.Upload()`: `ReflectionHistory.bindForFrame()`.
   - `FrameUniforms.Upload`: when a program has them, write `uHistoryViewOrigin`, `uHistoryViewAngles`,
     `uHistoryPerspective` from `ReflectionHistory`, `uHistoryMaxLod` from `ReflectionHistory.maxLod`, and `uSSR` =
     `overrides?.ssr === false || !ReflectionHistory.usable ? 0 : 1`. `FrameUniformOverrides` gets `readonly ssr: boolean`
     and `ENV_PROBE_BAKE_UNIFORMS` gets `ssr: false`.
5. **`shaders/include/ssr.glsl`, rewritten.**
   - Drop `#include "refraction.glsl"` and the declarations of `tDepth`, `tSceneEmissive`, `uScreenSize`,
     `uViewOrigin`, `uViewAngles`, `uSSREmissive`. **Trap:** `brush` includes this chunk from now on (step 6), and every
     sampler it pulls in counts against `brush`'s 16. `tDepth` and `uScreenSize` are still needed by refraction in
     `brush-refract` and `turbulent`: move their declarations into `include/refraction.glsl`.
   - Declare `uniform sampler2D tReflectionHistory;`, `uniform vec3 uHistoryViewOrigin;`,
     `uniform mat3 uHistoryViewAngles;`, `uniform mat4 uHistoryPerspective;`, `uniform float uHistoryMaxLod;`,
     `uniform float uSSR;`, and the constants `SSR_ROUGH_START = 0.4`, `SSR_MAX_ROUGHNESS = 0.7`,
     `SSR_MIN_WEIGHT = 0.02`, `SSR_CONE_SPREAD = 0.5` (cone radius per unit of travel at roughness 1; tune in the
     browser). Remove `SSR_BLUR_*`.
   - `ssrDepthGap(position, uv)`: as now, but with `uHistoryViewAngles`, `uHistoryViewOrigin`, `uHistoryPerspective`, and
     `float historyDepth = textureLod(tReflectionHistory, uv, 0.0).a;` in place of `linearizeDepth(...)`; multiply
     `onScreen` by `step(0.0001, historyDepth)` so "no data" is never a hit.
   - `vec4 traceScreenSpaceReflection(vec3 origin, vec3 direction, float roughness)`: march, refinement and confidence
     as now (`facing` from `uHistoryViewAngles`). Replace the five taps with one mip read:
     ```glsl
     float hitDepth = max((uHistoryViewAngles * (far - uHistoryViewOrigin)).y, 1.0);
     float texelUnits = 2.0 * hitDepth / (uHistoryPerspective[1][1] * float(textureSize(tReflectionHistory, 0).y));
     float coneRadius = length(far - origin) * roughness * SSR_CONE_SPREAD;
     float lod = clamp(log2(max(coneRadius / texelUnits, 1.0)), 0.0, uHistoryMaxLod);
     vec3 color = textureLod(tReflectionHistory, uv, lod).rgb;
     confidence *= 1.0 - smoothstep(SSR_ROUGH_START, SSR_MAX_ROUGHNESS, roughness);
     ```
     The color is in lit units (the units of the probe), not display units.
6. **Composition.**
   - `include/brush-shading.glsl`: delete the `refineReflection` declaration; `#include "ssr.glsl"`. Where the reflection
     is built: `vec3 probeReflection = sampleEnvProbe(...) * envProbeOcclusion(...)`; then
     `float weight = reflectionFresnel * reflectionAmount * uEnvProbeStrength;` and, only
     `if (uSSR > 0.5 && uProbeOrigin.w > 0.5 && weight > SSR_MIN_WEIGHT)`,
     `vec4 hit = traceScreenSpaceReflection(vWorldPos, reflect(-reflectionView, reflectionNormal), uRoughness);
     probeReflection = mix(probeReflection, hit.rgb, hit.a);`. Then `reflection = probeReflection * weight`. (With no
     probe there is no screen-space reflection either: `r_envprobe 0` keeps the old picture.)
   - `brush.frag` and `brush-refract.frag`: delete their `refineReflection` definitions. `brush-refract.frag` drops
     `#include "ssr.glsl"` (it comes through `brush-shading.glsl` now).
   - `turbulent.frag`: today it gamma-corrects the probe, then mixes the display-unit hit. Mix first, in lit units, then
     gamma: `reflection = pow(mix(probe * uEnvProbeStrength, hit.rgb, hit.a), vec3(uGamma))` with
     `hit = traceScreenSpaceReflection(vWorldPos, reflect(-viewDirection, waveNormal), LIQUID_ROUGHNESS)` under
     `uSSR > 0.5`.
   - `include/entity-lighting.glsl`: `#include "ssr.glsl"`; in the probe branch, under
     `uSSR > 0.5 && fresnel * uEnvProbeStrength * uEnvProbeEntities > SSR_MIN_WEIGHT`, mix the hit into the probe sample
     (after the occlusion, before the Fresnel weight) with `specularRoughness`.
7. **Removals (see `git show b3b2d6f8`).**
   - `scene/TransparentPass.ts`: `#reflectsOnScreen`, the `reflects` argument of `PlanCopyRects`, `PlanEmissiveCopies` and
     its array; `#needsSceneCopy` goes back to refraction only.
   - `postprocess/PostProcess.ts`: `emissiveCopy` (init, resize, shutdown), the `withEmissive` parameter of
     `copySceneColor` and its blit; update the JSDoc.
   - `models/BrushModelRenderer.ts`: `reflectsWorldTurbulentChain`, `reflectsWorldBatch`, `reflectsEntity`,
     `#reflectsGlass`, `#reflectsLiquid`, every per-draw `uSSR`/`uSSREmissive` write (search `uSSR`), and the
     binding/unbinding of `tSceneEmissive`. **Trap:** after this, `FrameUniforms` must be the only writer of `uSSR`;
     `grep -rn "uSSR" source/engine` should show nothing else.
   - `programs/ShaderPrograms.ts`: `tSceneEmissive` → `null` in `brush-refract` (index 13) and `turbulent` (index 9), keep
     the list lengths; drop `uSSREmissive`; `uViewOrigin`/`uViewAngles` stay where the vertex stage uses them.
   - Tests that tested the removed behavior change with it (`## Testing`, Phase 8).
8. **Add the history to the reflecting programs** (`ShaderPrograms.ts`): `brush`, `brush-refract`, `turbulent`, `alias`,
   `mesh`, `player`, `skeletal` get `'tReflectionHistory'` at index 17 (each list has 17 entries after Phase 7) and the
   uniforms `'uHistoryViewOrigin', 'uHistoryViewAngles', 'uHistoryPerspective', 'uHistoryMaxLod', 'uSSR'`. Run the
   sampler budget test: `brush` must come out at exactly 16. If it is 17, something still pulls `tDepth` or
   `tSceneColor` into `brush`.
9. **Front-to-back walk: `scene/Visibility.ts`, `#walkMarkedNodes`.** For a node `reference`:
   `const plane = worldmodel.planes[worldmodel.nodeTable.planeNums[reference]];`
   `const near = Camera.refdef.vieworg.dot(plane.normal) - plane.dist > 0 ? 0 : 1;` (the same side test as
   `BrushModel.getLeafIndexForPoint`), then recurse into `children[reference * 2 + near]` first and
   `children[reference * 2 + 1 - near]` second. The list is rebuilt only when the view leaf changes, so the order is
   that of the origin at marking time: good enough for depth rejection, nothing depends on it being exact. During a bake
   `vieworg` is the probe origin, which is right. Check the readers of `visibleLeafs` (`renderWorld`, `ShadowMap`,
   `Sky`, the transparent collection); none should depend on the order. Update the JSDoc of
   `WorldRenderState.visibleLeafs`.
10. **Profiling:** wrap `ReflectionHistory.capture()` in `FrameProfiler.begin('reflection history')` /
    `FrameProfiler.end()`.
11. **Tests, docs, check, browser, log:** as Phase 7 steps 9 to 12, with the Phase 8 entries.

### Phase 9: glint sources (no pixels change)

M. The glowing faces and decorations of a map become glint sources, linked to their light entities and listed per probe;
`r_envprobe_glint_list` shows them. Browser pass (with the developer's go, one short run): on hw_doom the lamps of the Doom
pack are listed as a few merged face sources with plausible radii (a lamp is one source, not six), and on a map with wall
torches (a LibreQuake or id1 map) the flames are listed as model sources once the map is in; `r_envprobe_list` shows sources
per probe and none from a closed-off room; the picture is unchanged; no GL error in the console.

#### Phase 9 step by step

Same conventions as Phase 7's steps. Paths are under `source/engine/client/renderer/` unless they start with `source/`,
`test/` or `docs/`. Facts below were checked against the code on 2026-12-06 (before Phase 8); if a line moved, search for
the quoted code.

1. **Start.** `git checkout reflections`, `git status` (only the untracked `source/game/hellwave/`), read `## Status`, the
   Phase 8 log, and M. Load `writing-engine-tests` and `shader-chunks`.
2. **Pure logic: new `lighting/GlintSources.ts`**, exactly the API of M. Constants at module level with a JSDoc line each
   (`MERGE_MIN_DOT`, `MERGE_DISTANCE`, `MAX_MERGED_RADIUS`, `MIN_EMISSION`, `MAX_SOURCES`, `LINK_DISTANCE`,
   `DEFAULT_LIGHT_VALUE` = 300, `MAX_SOURCES_PER_PROBE`, `MAX_PROBE_TRACES`, `MAX_GLINTS` = 8; export `MAX_GLINTS`, Phase 10
   needs it). `GlintSelection` is an exported class with `readonly positions = new Float32Array(MAX_GLINTS * 4)` and
   `readonly radiance = new Float32Array(MAX_GLINTS * 4)`. Luminance with the weights `0.2126, 0.7152, 0.0722` (the
   shaders' `LUMINANCE_WEIGHTS`). **Traps:** `Select` runs per model draw: no `new`, no array literals, no closures, no
   `for...of` over a temporary; use module-level scratch arrays (`Float32Array(MAX_GLINTS)` scores, `Int32Array(MAX_GLINTS)`
   indices) and plain index loops. Vectors are `shared/Vector.ts`; do not mutate a source's vectors.
3. **The measuring program.** New `shaders/emission-measure.vert` (a copy of `envprobe-compose.vert`) and
   `shaders/emission-measure.frag` (M; follow `shader-chunks` for the header and style). Register it in
   `programs/ShaderPrograms.ts` next to `envprobe-compose`: uniforms `['uLuminanceBias']`, no attributes beyond what
   `envprobe-compose` lists, textures `['tDiffuse', 'tLuminance']`.
4. **New `lighting/EmissionMeter.ts`** (static facade). Model the target and the draw on `EnvProbeBaker` (how it creates its
   `RenderTarget`, `Frame.beginPass`, the full-screen draw in `#compose`). `Measure(diffuse, luminance, bias)`: cached result
   first; else bind the target, `gl.viewport(0, 0, 32, 32)`, disable depth test, blend and cull, `GL.UseProgram
   ('emission-measure')`, bind both textures to the program's units, `gl.uniform1f(program.uLuminanceBias, bias)`, draw 3 vertices, `gl.readPixels(0, 0, 32, 32, gl.RGBA,
   gl.UNSIGNED_BYTE, scratch)`, `Frame.endPass()`/`RenderTarget.unbind()`, average rgb over the 1024 pixels / 255.
   `Clear()` empties the cache; free the target on `gl.shutdown` (subscribe like `EnvProbes.ts` does for `gl`).
5. **`lighting/EnvProbeBaker.ts`:** turn the test inside `#collectEntities` for static entities into
   `static IsStaticDecoration(entity: ClientEdict): boolean` (`#isDrawable(entity) && entity.movetype ===
   moveType.MOVETYPE_NONE`), JSDoc it, and use it in `#collectEntities`.
6. **New `lighting/Glints.ts`** (static facade), as M: `NewMap`, `Update`, `Clear`, `sources` (getter, readonly array),
   `listOf(probe)`, `List_f`. The face walk: for `face` of `worldmodel.facesIter()`, vertices as
   `BrushEnvProbeWorld.#faceOf` walks them (copy the walk into a private helper here; do not make that private method
   public), area = Σ |(v[i] − v[0]) × (v[i+1] − v[0])| / 2. One `Measure` per material (keep a `Map<BaseMaterial, ...>` for
   the map). Keep the `GlintWorld` that `NewMap` got for `Update`. `Update` rebuilds only the model sources and then all
   probe lists; the face sources stay.
7. **Wiring.**
   - `lighting/EnvProbes.ts`: at the end of `NewMap` (after the batches), `Glints.NewMap(worldmodel, world,
     EnvProbes.probes)`; in `Clear`, `Glints.Clear()`; in `Init`, `Cmd.AddCommand('r_envprobe_glint_list',
     Glints.List_f)`; in `List_f`, `, N glint sources` per probe from `Glints.listOf(index)`. **Trap:** `EnvProbes` imports
     `Glints`, so `Glints` must not import `EnvProbes` (take the probes as a parameter, as M says).
   - `R.ts`, `RenderView`: `Glints.Update()` right after `EnvProbeBaker.Step()`, inside the same `env probes` profiler
     section. It may draw (measuring a new skin), which is fine there: the frame sets its state after it.
8. **Tests** (`writing-engine-tests`): the Phase 9 list in `## Testing`. Fake worlds as in
   `test/renderer/env-probe-placement.test.ts` (`createWorld`), cut down to `GlintWorld`.
9. **Docs:** the Phase 9 entry of `## Documentation`.
10. **Check:** `npx eslint --fix` on every changed `.ts`, `npm run typecheck` (zero), `npm test`, the glslang compile in
    `shader-library.test.ts`.
11. **Browser pass** only after the developer says go (the run above); then log the phase, rewrite `## Status` (next:
    Phase 10) and ask about the commit.

### Phase 10: glints on models

N. Browser pass (with the developer's go): on hw_doom, the view model (any weapon) shows a sharp glint of the lamp above or
ahead, which moves over the weapon as the view turns; a monster walking under a row of lamps picks up a glint from each in
turn; a lamp in the next room, behind a wall, gives none; a flickering light's glint flickers and a switched-off light
(a triggered light) loses its glint; `r_envprobe_glints 0` gives Phase 9's picture; no shader error in the console. Then
judge the default: screenshots of the view model under one lamp at `r_envprobe_glints` 4, 8 and 16, in one run; the
developer picks. With the developer's go: `gpu-bench` with glints on and off (a view with the view model and several
monsters).

#### Phase 10 step by step

Same conventions as Phase 9's steps.

1. **Start.** As Phase 9 step 1; read the Phase 9 log and N. Load `shader-chunks` and `writing-engine-tests`.
2. **New chunk `shaders/include/glints.glsl`**, exactly as N. `MAX_GLINTS` must equal the TypeScript `MAX_GLINTS`; write that
   in a comment on both. Search the includes for an existing `PI` before defining one.
3. **`shaders/include/entity-lighting.glsl`:** `#include "glints.glsl"`; add `computeGlints(vWorldPos, N, V,
   specularRoughness, ENTITY_F0)` to `specular` after both branches; extend the JSDoc of `computeEntityLighting` (the
   `specular` output now also holds the glints of the glowing things the probes see).
4. **`programs/ShaderPrograms.ts`:** `'uGlintPosition[0]'`, `'uGlintRadiance[0]'`, `'uGlintCount'` in the uniform lists of
   `alias`, `mesh`, `player`, `skeletal`.
5. **Cvar** in `resources/RendererCvars.ts`: `envProbeGlints` (`r_envprobe_glints`, `'8'`, `Cvar.FLAG.ARCHIVE`), JSDoc and
   description in the style of the neighbors, registered after `r_envprobe_occlusion`; add it in the same place to the
   list in `test/renderer/renderer-init.test.ts`.
6. **Upload.** `Glints.bind(program, point, primary, secondary)` as N, with one `GlintSelection` owned by `Glints` and a
   module-level `Float32Array(MAX_GLINTS * 4)` for the scaled radiance (do not scale `selection.radiance` in place if a test
   reads it; either is fine otherwise, but say which in the JSDoc). In `EnvProbes.bindEntity`: compute the lighting point
   once, take the leaf from it (split `leafOfEntity` into a `#leafOfPoint(point)` the two share), `bindLeaf`, then
   `Glints.bind(program, point, EnvProbes.probeOfLeaf(leaf), <the secondary of that leaf>)`. **Trap:** `bindLeaf` falls
   back to "no probe" while baking or with an unbaked primary; `Glints.bind` checks `EnvProbeBaker.baking` and
   `r_envprobe` itself and writes count 0, so a stale count from the last draw never survives into a bake draw.
   **Trap:** `GetEntityLightSamplePoint` may return a shared scratch vector; copy it into a module-level `Vector` before
   anything else can call it.
7. **Tests:** the Phase 10 list in `## Testing`.
8. **Docs:** the Phase 10 entry of `## Documentation`.
9. **Check:** as Phase 9 step 10.
10. **Browser pass** with the developer's go (above); record the chosen default in the plan's decisions, the cvar and the docs.
    Log the phase, rewrite `## Status` (the PR is next, with the developer's go) and ask about the commit.

### Phase 11: light from the surroundings, and material keys to tune with

O and P. With every new cvar and key at 0 the picture is Phase 10's, except models: they take the ambient cube at
`r_envprobe_ambient 1`. Browser pass (with the developer's go, one run): on hw_doom, `r_envprobe_debug 4` shows each wall
lit by what faces it (a floor shows the ceiling's color, a wall the opposite wall's); a monster or item next to a strongly
colored wall picks up its color on that side, and the side facing away is darker than before; `r_envprobe_ambient 0` gives
Phase 10's models; `r_envprobe_list` prints six colors per probe, none all zero once the bakes are done. Then the tuning
session the phase is for: the developer sets `environmentLight` and `reflectionFloor` on materials in
`data/hellwave/materials/test.qsmat.json` and `doom.qsmat.json` and tries the cvars live (no rebuild needed for qsmat
changes after a map reload). With the developer's go: `gpu-bench` with `r_envprobe_reflection_floor` 0 against 0.3 (SSR on
the whole world) and `r_envprobe_ambient` 0 against 1.

#### Phase 11 step by step

Same conventions as Phase 9's steps.

1. **Start.** As Phase 9 step 1; read the Phase 10 log, O and P, and the Phase 11 decisions. Load `shader-chunks` and
   `writing-engine-tests`.
2. **Material keys (P, data):** `Materials.ts` (`environmentLight`, `reflectionFloor`), `QSMatLoader.ts`
   (`MaterialDefinition`, `applySurfaceParameters` and its JSDoc), `MaterialBinder.#bindSurfaceParameters` (import
   `rendererCvars` from `resources/RendererCvars.ts`).
3. **Cvars** in `resources/RendererCvars.ts`, after `r_envprobe_glints`, archived, in the style of the neighbors:
   `envProbeAmbient` (`r_envprobe_ambient`, `'1'`), `envProbeEnvironment` (`r_envprobe_environment`, `'0'`),
   `envProbeReflectionFloor` (`r_envprobe_reflection_floor`, `'0'`); add them in the same place to the list in
   `test/renderer/renderer-init.test.ts`. Extend the `r_envprobe_debug` description with mode 4.
4. **Chunk `shaders/include/cube-face.glsl`** with `faceDirection` moved out of `envprobe-filter.frag` (which includes it
   now). Recompile check: `envprobe-filter` must give the same probes.
5. **Program `envprobe-ambient`** (`.vert` copied from `envprobe-compose.vert`, `.frag` as O), registered in
   `ShaderPrograms.ts`.
6. **`lighting/EnvProbeAmbient.ts`** as O. **Traps:** `readPixels` into a pack buffer takes a byte offset, not an array;
   unbind `PIXEL_PACK_BUFFER` afterwards, or a later `readPixels` into an array (`EmissionMeter`) fails with
   `INVALID_OPERATION`. `getBufferSubData` needs the buffer bound to a target, bind it to `COPY_READ_BUFFER` there. With the
   RGBA8 target read `UNSIGNED_BYTE` into a `Uint8Array` and divide by 255.
7. **`EnvProbeBaker` and `EnvProbeVariantCache`:** the `EnvProbeBake` record, `Measure` after `#filter` in `#finishJob`,
   `probe.ambient` in `#finishJob` and `#showKnownBake`, `Poll` at the start of `Step` (before the early returns, so a
   readback lands also when nothing is to be baked), `Cancel` where O says. `EnvProbe.ambient` in `EnvProbes.ts` (created
   as 18 zeros where the probes are made), the upload in `bind`, the six colors in `List_f`.
8. **Shaders:** `envprobe.glsl` as O; `entity-lighting.glsl` (ambient ratio; move `N` up); `brush-fragment-inputs.glsl`
   (`uEnvironmentLight`, `uReflectionFloor`); `brush-shading.glsl` (floor after the block, the add-on, debug mode 4).
   Uniform lists in `ShaderPrograms.ts` (O and P).
9. **Tests:** the Phase 11 list in `## Testing`.
10. **Docs:** the Phase 11 entry of `## Documentation`.
11. **Check:** as Phase 9 step 10.
12. **Browser pass** with the developer's go (above). Record the values the developer settles on (defaults of the three
    cvars, `AMBIENT_MAX_RATIO` if it changes) in the decisions, the cvars and the docs. Log the phase, rewrite `## Status`
    (the PR is next, with the developer's go) and ask about the commit.

### Phase 12: parallax-corrected reflections

Q. With `r_envprobe_parallax 0` the picture is Phase 11's except where the box fixes apply (floors, walls and alcoves now
box-projected). Browser pass (with the developer's go, one run): on hw_doom, `r_envprobe_debug 1` on a glossy floor, the
camera moved along it in a few steps (frozen views, `docs/browser-verification.md` §8): the reflected wall-floor seam stays
on the real seam and door frames line up with the real ones; the same views with `r_envprobe_parallax 0` and with debug 3
for comparison (3 should slide); a room with a pillar near its probe; mode 5 shows bands that stay on the reflected walls; the
sky in a reflection does not shift with the camera; a model in a mirror-like spot (debug 1) shows the room where it is. Then
the normal view: no new seams at the blend band, no tearing at door frames on rough surfaces (if there is, try the color's
level for the distance, Q). With the developer's go: `gpu-bench` with `r_envprobe_parallax` 0 against 1, and the bake cost
per face against Phase 11's.

#### Phase 12 step by step

Same conventions as Phase 9's steps. Facts below were checked against the code on 2026-12-06 (Phase 11 uncommitted in the
tree); if a line moved, search for the quoted code.

1. **Start.** `git checkout reflections`; Phase 11 must be committed first (ask if it is not). Read `## Status`, the Phase 11
   log, Q and the Phase 12 decisions. Load `shader-chunks` and `writing-engine-tests`.
2. **Box (Q, pure logic):** `lighting/EnvProbePlacement.ts`: `BOX_DIRECTIONS`, `BOX_MARGIN` (module constants with a JSDoc
   line each), `ProjectionBox` by median, `GrowBoxes`. Update their JSDoc (the 26 directions, the median, the margin, why the
   margin: the trace backs off `DIST_EPSILON`).
3. **`lighting/EnvProbes.ts`, `NewMap`:** boxes after `AssignLeafs` (`ProjectionBox` per site, then `GrowBoxes` with the
   primary assignment), then the `EnvProbe` records. `AssignLeafs` takes `EnvProbeAnchor`s (origin and leaf), so it can run
   on anchors made from the sites before any record exists; today the records are pushed first and the assignment reads
   them. Check that `r_envprobe_list`'s box size still prints the box the shader gets.
4. **Bake (Q):** `EnvProbeBaker.ts`: `#probeFormat()` HDR → `RGBA16F`/8 bytes; the bake target's depth as a texture;
   `#compose` binds `tDepth` and uploads `uPerspective` from `Camera.perspective` (the face's projection is still set).
   `envprobe-compose.frag` (include `include/depth.glsl`, write the distance in alpha, `PROBE_DISTANCE_INFINITE`), its uniform
   and texture lists in `ShaderPrograms.ts`. `envprobe-filter.frag` carries alpha. `R.RenderProbeScene` (`source/engine/client/R.ts`,
   around `SkyBox.Draw()`): no depth writes for the sky while baking. **Traps:** whether `RenderTarget`'s texture depth
   attachment is sampleable as is (it is for `PostProcess`'s scene, which uses the same descriptor); the depth texture must
   not be bound while it is the attachment being drawn into (compose draws into `cubeTarget`, so it is not; keep it so).
5. **Shader (Q):** `include/envprobe.glsl`: `uEnvProbeParallax`, the constants, `parallaxCorrectedDirection`, used by
   `sampleEnvProbe` for A and B; debug mode 5 in `brush-shading.glsl` next to modes 1 to 4. Do not name a local `distance`
   (a GLSL built-in).
6. **Binding and cvar:** `RendererCvars.ts`: `envProbeParallax` (`r_envprobe_parallax`, `'1'`, archived) after
   `envProbeReflectionFloor`, and in the same place in `test/renderer/renderer-init.test.ts`; the `r_envprobe_debug`
   description names mode 5. `EnvProbes.bind` writes `uEnvProbeParallax`. Uniform lists of the seven reflecting programs in
   `ShaderPrograms.ts`.
7. **Tests:** the Phase 12 list in `## Testing`.
8. **Docs:** the Phase 12 entry of `## Documentation`.
9. **Check:** as Phase 9 step 10.
10. **Browser pass** with the developer's go (above). Record the judgements (steps, the level the distance is read at) in
    the decisions; log the phase, rewrite `## Status` (the PR is next, with the developer's go) and ask about the commit.

### Phase 13: the review's small fixes

R. Pixels change only where something was wrong: no reflection at F0 0, no sparkle at grazing views of bumpy floors, probe
highlights at their true brightness, sharper and brighter glints, fewer SSR marches. Browser pass with the developer's go,
or folded into Phase 17 if the developer prefers (say which in the log): a bumpy floor at a grazing angle, a material set
to `reflectivity 0`, the view model under a lamp (glints), `r_speeds` with the view model filling the screen.

#### Phase 13 step by step

Facts checked against the code on 2026-12-07 at `ae557fcf`; if a line moved, search for the quoted code.

1. **Start.** `git checkout reflections` (engine and id1). Read `## Status`, the review and its decisions, and R. Load
   `shader-chunks` and `writing-engine-tests`.
2. **F0 gate:** `include/brush-shading.glsl`: `if (reflectionAmount > 0.0)` (before `reflectionWeight`) also tests
   `uReflectivity > 0.0`.
3. **Horizon:** `HORIZON_FADE` in `include/specular.glsl`; the fade and the bent SSR direction in `brush-shading.glsl`
   (the geometric normal is `normalize(vNormal)`, already computed as `reflectionNormal`'s start value).
4. **SSR gates:** `ssrWorthMarching` and `SSR_MIN_WEIGHT_ENTITY` in `include/ssr.glsl`; callers in `brush-shading.glsl`
   (`uSSR > 0.5 && uProbeOrigin.w > 0.5 && reflectionWeight > SSR_MIN_WEIGHT`), `include/entity-lighting.glsl` (`fresnel *
   uEnvProbeStrength * uEnvProbeEntities > SSR_MIN_WEIGHT`), `turbulent.frag` (`fresnel > SSR_MIN_WEIGHT`).
5. **Bloom terms in the bake:** `brushBloomDlightScale()`/`brushBloomSpecularScale()` next to
   `resolveBrushBloomContributionStrength` (`models/BrushModelRenderer.ts`, around line 71); the six pairs of
   `gl.uniform1f(program.uBloomDlightScale!, ...)`/`uBloomSpecularScale` (around lines 933, 1008, 1165, 1578, 1624, 1693)
   use them; the `baking` JSDoc lists the new reader.
6. **Glints:** `EmissionMeter.Measure` (`{ emission, coverage }`, `GLOW_TEXEL_THRESHOLD`) and its two callers in
   `Glints.ts` (around lines 268 and 291); `GlintFace.coverage`, `MergeFaces`, the model source radius, `List_f`;
   `sphereLightSpecular` in `include/glints.glsl`.
7. **Docs** (the Phase 13 entry of `## Documentation`), **tests** (the Phase 13 entry of `## Testing`), then ESLint,
   `npm run typecheck`, `npm test`. Log the phase, rewrite `## Status` (next: Phase 14), ask about the commit.

### Phase 14: cube maps are the specular

V. Pixels change on purpose: no lightmap highlight where a probe is bound, reflections only on materials that set
`reflectivity` and masked by `reflectmask` instead of the specular map, a dimmer Fresnel-weighted dynamic-light highlight
on brush entities and models, no glints. Probes re-bake without the highlight they had in them. Materials with only a
specular map (most of the Doom pack: the rocks, BROWN1, COMPSPAN, the floors) turn matte while probes are on, until they
get a `reflectivity` (the session, or Phase 17); `r_envprobe_reflectivity` shows them reflecting. `r_envprobe 0` keeps
the old picture of the world (the dynamic-light highlight aside). Ends with the look session of V.

#### Phase 14 step by step

Facts checked against the code on 2026-12-11 at `ce5dab12`; if a line moved, search for the quoted code.

1. **Start.** `git checkout reflections` (engine; id1 is not touched). Read `## Status`, "Review of the look", its two
   decision lists, and V. Load `shader-chunks` and `writing-engine-tests`. Check `git -C data/hellwave status`: the
   developer's uncommitted material edits must be there and stay untouched.
2. **Material data:** `MaterialDefinition.reflectmask`, the loader's texture loop (`QSMatLoader.ts` around line 161,
   `materialTextureCategories`) and `PBRMaterial.reflectMask` with `free()`; `reflectionFloor` out of `BaseMaterial`,
   `MaterialDefinition`, `applySurfaceParameters`; `DEFAULT_REFLECTIVITY` out of `Materials.ts` (only `MaterialBinder`
   imports it).
3. **Cvars and binding:** `r_envprobe_reflectivity`, `r_envprobe_roughness` in `RendererCvars.ts`,
   `r_envprobe_reflection_floor` out, `r_envprobe_glints` to 0; `MaterialBinder.#bindPBR` (mask on `tSpecular`,
   `uReflectMask`), `#bindQuake` (`uReflectMask` 0 before its early return), `#bindSurfaceParameters` (the two cvars,
   `uReflectionFloor` out).
4. **Frame uniform:** `FrameUniformOverrides.staticHighlight`, `ENV_PROBE_BAKE_UNIFORMS`, the upload next to `uSSR`
   (`scene/FrameUniforms.ts` around line 92).
5. **Shaders:** `include/specular.glsl` (`DIELECTRIC_F0`, `ggxSpecular`, the fallback comment on `ggxLobe`);
   `include/brush-fragment-inputs.glsl` (`uReflectMask`, `uStaticHighlight` in, `uReflectionFloor` out);
   `include/brush-shading.glsl` per V's table (line 90 `reflectionAmount = specIntensity`, 120 `dynSpecFactor`, 139
   `styleSpecular`, 149 the floor, 160 `specularColor`); `include/entity-lighting.glsl` (`dynamicSpecular`, the no-probe
   branch at line 89); `ShaderPrograms.ts` uniform lists of `brush`, `brush-refract`, `alias`, `mesh`, `player`,
   `skeletal`. Compile all through `shader-library.test.ts` (glslang).
6. **Docs** (the Phase 14 entry of `## Documentation`), **tests** (the Phase 14 entry of `## Testing`), then ESLint on
   every touched file, `npm run typecheck`, `npm test`.
7. **The look session** (V, last bullet), only with the developer's go; one GPU run at a time.
8. Log the phase (the session's results and the developer's decisions, a table of any material values set), move
   decisions into Context, rewrite `## Status` (next: Phase 15), ask about the commit (engine only; never in
   `data/hellwave`).

### Phase 14b: a temporal filter for SSR

W. Comes before Phase 15 (no renumbering: "14b"). Steps: (1) attribution: `r_envprobe_debug` 6 and 7, the developer's
look while moving; (2) the developer picks a fork of W (recorded under its decisions); (3) build it with
`r_ssr_temporal`; (4) the developer's look, before and after, with the toggle; (5) one `gpu-bench` with the go. Step 1
is done in code (see its log); steps 2 to 5 wait for the look.

### Phase 15: the probe atlas

S. The picture stays except for the octahedral resampling. Browser pass with the developer's go: `r_envprobe_debug 1`
on a floor, a wall and a smooth ceiling (the fold), the normal view against the same frozen views captured from
Phase 14's commit (Phase 14 changed the picture on purpose; in a worktree, never by swapping files;
`views/hw_doom-reflections.json` has its views), debug 5's bands, a switched light (a kept bake swapped in and back),
`r_envprobe_list`'s memory line, an `r_envprobe_size` switch and back (Phase 14 saw whiter probes right after one).

#### Phase 15 step by step

1. **Start** as Phase 13. Phase 14 committed first (ask if not).
2. **`RenderTarget.attachColorLayer`** and its test; the 2D-array texture class if `GLTextureArray` (RGBA8 only, filled
   from layer data) does not fit: a float, renderable, mipped array allocated with `texStorage3D`, without data.
3. **`include/octahedral.glsl`**, `envprobe-filter.frag` on octahedral texels, `EnvProbeAtlas` (array and data texture),
   the filter writing a layer, `EnvProbeVariantCache` holding 2D textures and the swaps.
4. **Binding and shaders:** `EnvProbes.bind` (slots, data rows), `envprobe.glsl` by index, `ShaderPrograms.ts` (units
   15 to 17, uniforms removed), `DefaultTextures`. The ambient measurement still reads the scratch cube: check it does.
5. **Docs and tests** (their Phase 15 entries); the check; log; `## Status` (next: Phase 16); ask about the commit.

### Phase 16: probe weights per vertex

T. The fix of the zigzag. Browser pass with the developer's go: the spot of the developer's zigzag screenshot (ask for
its position if the log does not have it) in the normal view and in debug 2; hw_doom at 941 -592 -7 (no other room); a
large floor between probes (debug 2 a gradient); a monster walking between probes (no pop); the load time (`developer
1`, the `Env probes:` line).

#### Phase 16 step by step

1. **Start** as Phase 13. Phase 15 committed first.
2. **`scripts/measure-probe-seams.mts`** first, with today's leaf pairs, and check it reproduces finding 1's baseline.
3. **`EnvProbeWeights`** and its tests; add it to the script, which must then show no jumps but at T-junctions.
4. **Builders:** record faces per vertex and leaf or batch per range; the weight buffer, the attributes, the VAOs;
   `EnvProbes.NewMap` fills and uploads; the lists.
5. **Binding and shaders:** `uProbeList`, the weights in the vertex shaders and the model uniforms, the loop in
   `envprobe.glsl`, occlusion, ambient, glints, debug 2; brush entities' constant attributes; the pair and
   `r_envprobe_blend` removed.
6. **Coverage and load time** measured with the script and in the browser; `r_envprobe_max` and the time-slicing decided
   and recorded.
7. **Docs and tests**; the check; log; `## Status` (next: Phase 17); ask about the commit.

### Phase 17: tuning

U. A session with the developer at the browser: the developer looks and decides, the session sets values, captures the
frozen views and records every choice. Ends with the defaults and materials committed (with the developer's go), the
owed passes logged as done or not, and the PR offered.

## Documentation

- **Phase 0:** `docs/qsmat-format.md`: `roughness`, `reflectivity` (table rows, defaults, what F0 means, example).
- **Phase 1:** new `docs/reflections.md` (probes: `env_cubemap`, automatic placement, `_qs_envprobe_spacing`,
  cvars, `r_envprobe_list`, known limits), linked from `docs/README.md`. No README feature line yet (nothing visible).
- **Phase 2:** `docs/reflections.md` (baking, HDR and `r_envprobe_emissive`, debug modes, memory);
  `README.md` rendering feature list (reflection probes); `docs/frame-profiling.md` if it lists sections;
  JSDoc of `RenderTarget`, `FrameUniforms.Upload`, `LightStyles`, `R.DrawEntities`/`RenderProbeScene`,
  `EnvProbeBaker.baking` (the list of readers).
- **Phase 3:** `docs/reflections.md` (models, `r_envprobe_entities`).
- **Phase 4:** `docs/reflections.md` (when probes re-bake, the settle time, `r_envprobe_rebake`).
- **Phase 5:** `docs/reflections.md` and `docs/refraction.md` (`_qs_waterreflection`, liquid `reflectivity`, the
  Fresnel mix with refraction), `docs/qsmat-format.md` (`reflectivity` on liquids).
- **Phase 6:** `docs/reflections.md` (SSR, `r_ssr`), `docs/post-process-effects.md` or `docs/refraction.md`
  (copy scheduling with emissive and full-screen rects), README feature line (screen-space reflections).
- **Phase 7:** `docs/reflections.md` (blending and `r_envprobe_blend`, specular occlusion and `r_envprobe_occlusion`, what
  debug mode 2 shows now, the limit where a third probe meets the band); JSDoc of `EnvProbes.bind`/`bindLeaf`/`bindBatch`,
  `EnvProbe.light`, `EnvProbePlacement.AssignLeafs`.
- **Phase 8:** `docs/reflections.md` (the SSR section rewritten: last-frame history, every reflecting surface including
  models, the one-frame lag and uncovered areas, `r_ssr`, the cost and memory of the capture, the code list);
  `docs/refraction.md` (scene copies are for refraction only again); `docs/post-process-effects.md` (the history is taken
  before the effects); the `README.md` feature line (SSR on every reflecting surface); JSDoc of `ReflectionHistory`,
  `PostProcess.copySceneColor` (parameter removed) and `WorldRenderState.visibleLeafs` (front to back).
- **Phase 9:** `docs/reflections.md`, new section "Glint sources": what counts as glowing (luminance maps, fullbright
  texels, `MF_FULLBRIGHT`, static decorations with `EF_FULLBRIGHT` or a glowing skin; not sky, liquids, brush entities), merging, the link to
  light entities (`_surface`, nearest within 96 units, `light`/`_light`, `style`), that a light entity alone never makes
  one, the per-probe lists, `r_envprobe_glint_list`; say plainly that nothing draws them before Phase 10 (or write it so
  it is true once Phase 10 ships: then Phase 10 only adds). The code list of the page (`GlintSources`, `Glints`,
  `EmissionMeter`). JSDoc of `EnvProbeBaker.IsStaticDecoration`.
- **Phase 10:** `docs/reflections.md` ("Glints": how models show them, up to 8 per draw, flicker, `r_envprobe_glints`, cost,
  limits: per-probe occlusion, models only, static sources only); the cvar table of the page; `README.md` feature line of
  reflections (glints of glowing surfaces on models); JSDoc of `computeEntityLighting` and `EnvProbes.bindEntity` (it binds
  the glints too).
- **Phase 11:** `docs/qsmat-format.md`: `environmentLight` and `reflectionFloor` (table rows, ranges, what each adds, that
  the lightmap already has the light `environmentLight` adds, the cvars that stand in without the key, an example; the
  `reflectivity` row says a spec map or `reflectionFloor` is what makes a world surface reflect). `docs/reflections.md`: new
  section "Light from the surroundings" (the ambient cube, how it is measured and when it appears, models and
  `r_envprobe_ambient`, the world add-on, the floor, debug mode 4, the `r_envprobe_list` output, cost and memory), the cvar
  table, the code list (`EnvProbeAmbient`, `envprobe-ambient`, `cube-face.glsl`). `README.md` reflections feature line
  (models lit by their surroundings). JSDoc of `EnvProbe.ambient`, `EnvProbes.bind`, `EnvProbeVariantCache` (what it
  stores), `computeEntityLighting`, `BaseMaterial.environmentLight`/`reflectionFloor`, `MaterialDefinition`,
  `QSMatLoader.applySurfaceParameters`.
- **Phase 12:** `docs/reflections.md`: the box projection part rewritten as "Parallax correction" (why a reflection must
  depend on the camera's position, the box and how it is fitted now, the distance in the probe and the two refinement steps,
  the sky as infinitely far, what it cannot show: a surface hidden from the probe reflects what the probe sees in that
  direction; LDR probes keep the box only), `r_envprobe_parallax` in the cvar table, debug modes 3 and 5, the memory numbers
  (probes doubled). `README.md` reflections feature line if it names box projection (parallax-corrected). JSDoc of
  `EnvProbePlacement.ProjectionBox`/`GrowBoxes`, `EnvProbe.boxMins`/`boxMaxs` (what the box is now), `EnvProbes.bind`, the
  probe format in `EnvProbeBaker`'s class comment, and the compose shader's header comment (what alpha holds).
- **Phase 13:** `docs/reflections.md` (which surfaces march SSR, the horizon fade, what the history over-brightens and why,
  glint sources by coverage and the coverage column of `r_envprobe_glint_list`); JSDoc of `EmissionMeter.Measure`,
  `GlintFace`, `EnvProbeBaker.baking` (the new reader), the comment of `sphereLightSpecular`.
- **Phase 14:** `docs/qsmat-format.md`: new `reflectmask` row (FTE's `reflectmask`, Source's `$envmapmask`; a gray image,
  counted by its luminance; it takes the specular map's place for the material's highlights too, and why: the sampler
  budget); `reflectivity` (opt-in, `r_envprobe_reflectivity` without the key, 0 is off, a key wins over the cvar);
  `roughness` (`r_envprobe_roughness`; a picture needs 0.25 or less at probe size 64); `specular` (the highlights of
  lights only: where no probe is bound, and dynamic lights on materials that do not reflect; never the reflection);
  `lightSpecular` (what it scales now); the `reflectionFloor` row removed; the example updated. `docs/reflections.md`:
  "Reflections on surfaces" rewritten as V's table (who reflects, the mask, no lightmap highlight where a probe is bound
  or in a bake, the dynamic-light highlight), the cvar table (`r_envprobe_reflectivity` and `r_envprobe_roughness` in,
  `r_envprobe_reflection_floor` out, `r_envprobe_glints` 0), "Glints" says parked (off by default, why, how to turn them
  on), the known limits (no dynamic-light highlight on the world). `README.md`: the reflections feature line if it names
  glints or spec-map reflections. JSDoc: `BaseMaterial.reflectivity`/`roughness`/`lightSpecular`,
  `PBRMaterial.reflectMask`, `MaterialDefinition`, `QSMatLoader.applySurfaceParameters`, `DEFAULT_ROUGHNESS`,
  `FrameUniformOverrides.staticHighlight`, `computeEntityLighting`, `ggxSpecular`/`ggxLobe`.
- **Phase 15:** `docs/reflections.md` (storage rewritten: the atlas, octahedral layers and the fold, the data texture, kept
  bakes swapped in and out, memory, units 15 to 17, `r_envprobe_list`); JSDoc of `RenderTarget.attachColorLayer`,
  `EnvProbeAtlas`, `EnvProbeVariantCache` (what it holds now), `EnvProbes.bind`.
- **Phase 16:** `docs/reflections.md` ("Blending two probes" rewritten as weights per vertex: visibility per vertex, lists
  of 8, entities, the T-junction limit, coverage and `r_envprobe_max`, debug 2; `r_envprobe_blend` removed from the cvar
  table; the code list with `EnvProbeWeights` and the script); JSDoc of `EnvProbeWeights`, `EnvProbes.bindLeaf`/
  `bindBatch`/`bindEntity`, `ATTRIB_LOCATIONS`, `EnvProbePlacement.AssignLeafs` (primary only).
- **Phase 17:** `docs/qsmat-format.md` ("Tuning reflections", the default of `reflectivity`), `docs/reflections.md` (the
  defaults), `README.md` only if a feature line changes.
- No event added or changed (`docs/events.md` untouched): lightstyle changes are polled.
- **Phase 1, id1:** the `QUAKED env_cubemap` comment is the mapper-facing definition; no other game docs.

## Testing

Follow `writing-engine-tests`. Tests that would catch real bugs, not copies of the code:

- **Phase 0:** `QSMatLoader.applySurfaceParameters`: roughness and reflectivity clamped, non-finite skipped, defaults
  kept; `MaterialBinder` sets `uRoughness`/`uReflectivity` for PBR and Quake materials (existing
  `material-binder.test.ts`).
- **Phase 1:** `EnvProbePlacement` on worlds from `test/support/bspTree.ts`: two rooms joined by a corridor; grid
  points in solid and too close to walls are dropped; the cap grows the spacing and stays deterministic; coverage
  adds a probe for a closed room no grid point reached; `FromEntities` reads `env_cubemap` origins and ignores other
  classes; `AssignLeafs` prefers a probe in the PVS with a clear trace over a nearer one behind a wall;
  `ProjectionBox` spans the room; `StyleMask` has the styles of the faces seen from the probe and not of a sealed
  room. `probeOfBatch` takes the lowest leaf for a batch listed by two leafs. id1: `env_cubemap` resolves to
  `EnvCubemapEntity` and removes itself on spawn (next to `source/game/id1/test/props/fog.test.ts`).
- **Phase 2:** face-table test in `test/renderer/camera.test.ts` or a new `env-probe-faces.test.ts`: for each face,
  random directions in that face's cone go through the real `Camera.UpdateMatrices` and the projection of the
  vertex shader to NDC that equal `(sc/|ma|, tc/|ma|)` of the GL table (this is the bug that makes reflections
  mirrored or rotated, and it is invisible until someone stands on a reflective floor). `LightStyles.BakedValue`
  (flicker string, `''`, single letter). `FrameUniforms.Upload` with bake overrides writes gamma 1, fog mode -1 and
  radius 0 (extend `frame-uniforms.test.ts`). `RenderTarget` with `rgba16f` uses `RGBA16F`/`HALF_FLOAT`
  (`render-target.test.ts`). The bake restores `Camera.refdef`, `perspective` and `Visibility.viewleaf`
  (fake renderers, `test/support/renderer.ts`). `EntityLighting` ignores dlights and smoothing while baking.
  `ShaderPrograms`: every program that has `tEnvProbe` has it at index 15 (`shader-programs.test.ts`).
- **Phase 3:** probe binding per entity picks the leaf of the lighting point (an entity in the other room gets the
  other probe).
- **Phase 4:** `EnvProbeSchedule`: a changed string dirties only the probes with its bit; a flicker string that
  does not change dirties nothing; settle time; re-dirty during a bake; priority order; `markAll`.
- **Phase 5:** `ResolveLiquidReflection` like the refraction resolver tests; material `reflectivity` 0 wins over
  the map.
- **Phase 6:** `PlanCopyRects` gives a full-screen rect for a reflecting item and keeps the grown rect for a
  refracting-only one; `PlanSceneCopies` copies before a reflecting item (`transparent-sorting.test.ts` or a new
  file).
- **Phase 7:** `env-probe-placement.test.ts`: two leafs on either side of the plane equally far from two probes in one
  room get the same pair, swapped; a probe behind a wall that sees one of three points is no secondary; with one probe the
  secondary is -1; the secondary never equals the primary; its scan goes on after a primary that sees every point.
  `env-probes.test.ts`: `bind` with a pair sets B's uniforms and cube on unit 16, the black cube for -1, the cache key
  includes B; baking binds none for both; `bindLeaf`/`bindBatch`/`bindEntity` pass the pair. `env-probe-baker.test.ts`:
  the light is taken between `BeginBake` and `EndBake` and kept per variant (switching back to a kept bake restores its
  light). `shader-programs.test.ts`: every program with `tEnvProbe` has `tEnvProbeB` at 16. New **sampler budget** test in
  `shader-library.test.ts`: the samplers each program's fragment shader uses after includes are at most 16. `brush` sits
  exactly at the limit, and glslang's default resource limits would not catch a 17th.
- **Phase 8:** `visibility.test.ts`: `visibleLeafs` is front to back for views on either side of a node. New
  `reflection-history.test.ts`: captured after `PostProcess.end()` with that frame's camera, half size, invalid after a
  resize, a map change and `r_ssr` turned on; without the float extension it never captures or requests the scene capture.
  `frame-uniforms.test.ts`: the history camera (not the current one) is uploaded; `uSSR` is 0 with the bake overrides or an
  invalid history. `transparent-sorting.test.ts`: a reflect-only item no longer gets a copy, a refracting one keeps its
  grown rectangle (replaces Phase 6's tests). `post-process-color-copy.test.ts`: the emissive copy tests go with the
  feature. `shader-programs.test.ts`: `tReflectionHistory` at 17 in every reflecting program. `shader-library.test.ts`:
  the duplicate `refineReflection` allowance is gone.
- **Phase 9:** new `glint-sources.test.ts` against `GlintSources` with fake worlds:
  - `LightsFromEntities`: reads `light` and `light_fluoro`, ignores `lightning` and `info_null`; defaults (300, style 0,
    no surface); `_light` with four numbers takes the last; a style outside 0..63 is 0; `_surface` is lower-cased.
  - `MergeFaces`: two adjacent coplanar faces of one material become one source with the summed area and
    `radius = √(area / π)`; the same faces with different keys, facing opposite ways, or 200 units apart stay two; a
    dim face (below `MIN_EMISSION`) is dropped; a chain of faces stops growing at `MAX_MERGED_RADIUS`.
  - `LinkLights`: a `_surface` light of the matching texture wins over a nearer plain light; the nearest light within 96
    with a clear line links; one behind a wall (trace blocked) or 200 units away does not; factor clamped (light 30 →
    0.25, light 3000 → 4); the input sources are unchanged.
  - `ForProbes`: a source in a room the probe's leaf does not reveal, or behind a wall in a revealed leaf, is not listed;
    at most 32 per probe, the strongest kept; lists sorted by index.
  - `Select`: picks the 8 strongest of 12; a source in both lists counts once; a face source the point is behind is
    skipped; a style at 0 ('a', switched off) is skipped and one at 24 doubles the radiance; nearer sources score higher;
    calling it twice with the same `out` and a smaller set leaves no stale count (the return value is the count).
  - `env-probe-baker.test.ts`: `IsStaticDecoration` keeps a `MOVETYPE_NONE` static entity and drops a free one and one with
    `EF_NODRAW`.
  - New `glints.test.ts` (stub `EmissionMeter.Measure` with `mock.method`, recording its arguments): `Glints.Update` after
    signon 4 makes a model source of a static `EF_FULLBRIGHT` alias entity whose skin has **no** luminance layer, measured
    with bias 1 (the torch case: missing it means torches never glint); a static alias entity with neither the flag nor a
    luminance layer makes none; one with a luminance layer and no flag is measured with bias 0; nothing is built before
    signon 4, and a second `Update` with the same count builds nothing again. If the face walk is not covered otherwise:
    one square face of known size gives the expected area and center.
- **Phase 10:** `glints.test.ts` (or `env-probes.test.ts`): `bindEntity` uploads the count and 32 floats for positions and
  radiance, the radiance scaled by `r_envprobe_glints`; count 0 while baking, with `r_envprobe_glints 0`, with
  `r_envprobe 0` and for an entity without a probe; a later draw with fewer sources writes the smaller count.
  `shader-programs.test.ts`: the four model programs list the three glint uniforms. `shader-library.test.ts`, new
  **uniform budget** test: for every program's fragment source after includes, count the uniform vectors of its
  declarations (scalars and vectors 1, `mat2` 2, `mat3` 3, `mat4` 4, samplers 0, arrays times their length, resolving a
  `const int` length in the same source) and assert at most 224 (WebGL2's `MAX_FRAGMENT_UNIFORM_VECTORS` minimum),
  naming the program. Without packing it overcounts, which is the safe side. `renderer-init.test.ts`: the cvar order.
- **Phase 11:**
  - `test/common/qsmat-surface-parameters.test.ts`: `environmentLight` and `reflectionFloor` clamped to
    0..1, non-finite skipped, `null` kept without the key, and an explicit `0` stored as 0 (not taken as missing).
  - `material-binder.test.ts`: the key wins over the cvar, also a key of 0 against a cvar of 0.5; without the key the cvar's
    value, clamped; both for a PBR and a Quake material; a program without the uniforms gets no call.
  - New `env-probe-ambient.test.ts` (fake GL recording calls, as `reflection-history.test.ts`): `Measure` queues one readback
    and leaves `out` untouched; `Poll` before the fence signals writes nothing and returns false; after it signals it writes
    the RGB of the six pixels in order (+X first; a swapped axis would light models from the wrong side) and deletes sync and
    buffer; the RGBA8 path divides by 255; the pack buffer is unbound after `Measure`; `Cancel` deletes every pending one.
  - `env-probe-baker.test.ts`: a finished bake measures the ambient cube of its own texture's scratch right after the filter;
    switching back to a kept bake (Phase 4) shows that bake's `ambient`, not the last one measured; a readback landing resets
    the binds.
  - `env-probes.test.ts`: `bind` uploads 18 floats per array; B's array is zeros without a secondary; a bind after the
    previous probe had a cube writes zeros for a probe without one (the trap in O); a cached bind writes nothing.
  - `shader-programs.test.ts`: the ambient uniforms on the seven reflecting programs, `uEnvironmentLight` and
    `uReflectionFloor` on `brush` and `brush-refract`, `envprobe-ambient` registered. The uniform budget test covers the 13
    new vectors. `renderer-init.test.ts`: the cvar order.
- **Phase 12:**
  - `env-probe-placement.test.ts`: the fake world's trace must stop `DIST_EPSILON` short of the wall like the real one (today
    it stops on it, which is why the existing ±1 tests never saw the bug); then a point on the floor and on each wall the
    traces hit is inside the box. A pillar in front of the probe on +X does not move `maxs[0]` to the pillar. `GrowBoxes`:
    a served leaf with a clear line stretches the box to its representative point; a served leaf behind a wall does not; a
    leaf served by another probe does not.
  - `env-probe-baker.test.ts`: HDR probes are allocated `RGBA16F` and `memoryBytes` counts 8 bytes per texel; LDR stays
    RGBA8; the bake target's depth is a texture and `#compose` binds it as `tDepth` and uploads the face's projection (a test
    that compares it to the view's projection after the restore would catch uploading the wrong one); the sky draws with
    depth writes off while baking and the depth mask is restored after.
  - `env-probes.test.ts`: `uEnvProbeParallax` 1 with the cvar on and HDR, 0 with the cvar 0, 0 on LDR; a cached bind writes
    nothing.
  - `shader-programs.test.ts`: `uEnvProbeParallax` on the seven reflecting programs, `tDepth` and `uPerspective` on
    `envprobe-compose`. `shader-library.test.ts` compiles the changed chunks; the uniform budget test covers the new vector.
    `renderer-init.test.ts`: the cvar order.
  - The GLSL math has no unit test (a TypeScript copy would only test itself); the browser pass with debug 1 and 5 checks it.
- **Phase 13:**
  - `glint-sources.test.ts`: a face with coverage 0.1 becomes a source of radius `√(0.1 × area / π)` with ten times the
    emission (the same power); two faces of one material merge by their glowing areas.
  - `glints.test.ts` (fake GL whose `readPixels` fills the scratch): a quarter of the texels glowing gives coverage 0.25
    and the glowing texels' mean; nothing glowing gives coverage 0 and no source; the cache returns the same record.
  - `brush-model-renderer.test.ts`: a world draw while `EnvProbeBaker.baking` writes 0 to `uBloomDlightScale` and
    `uBloomSpecularScale`, outside a bake the cvar values (would catch a seventh site that reads the cvar directly).
  - The GLSL changes (F0 gate, horizon, SSR gates, Karis) only compile in `shader-library.test.ts`; the browser pass
    checks them.
- **Phase 14:**
  - `material-binder.test.ts`: a PBR material with a `reflectMask` binds the mask on the `tSpecular` unit and writes
    `uReflectMask` 1; without one its specular map and 0; with both keys the mask; a Quake material after a masked PBR one
    writes 0 (a stale 1 would make its black map the reflection mask), with and without a deluxemap. `uReflectivity`:
    the key, else `r_envprobe_reflectivity` clamped; a key of 0 against a cvar of 0.1 stays 0; a Quake material takes the
    cvar. `uRoughness` likewise with `r_envprobe_roughness`. No `uReflectionFloor` call.
  - `qsmat-surface-parameters.test.ts` (or the loader's test): a `reflectmask` path is loaded into `reflectMask`; a
    definition with `reflectionFloor` still applies its other keys.
  - `frame-uniforms.test.ts`: `uStaticHighlight` 1 without overrides, 0 with `ENV_PROBE_BAKE_UNIFORMS` (this is what keeps
    the highlight out of the probes).
  - `shader-programs.test.ts`: `uStaticHighlight` on the six programs, `uReflectMask` on `brush` and `brush-refract`,
    `uReflectionFloor` nowhere. The sampler budget (still 16 in `brush`) and uniform budget tests pass unchanged.
    `renderer-init.test.ts`: the cvar order; glint tests set `r_envprobe_glints` themselves.
  - The GLSL (`ggxSpecular`, the gates) only compiles in `shader-library.test.ts`; the look session checks it.
- **Phase 15:** `render-target.test.ts`: `attachColorLayer` calls `framebufferTextureLayer` with the layer and level.
  New `env-probe-atlas.test.ts` (recording GL): the array has a layer per probe, the probe format and 5 levels at size 64;
  a data row holds origin, box, light and the six ambient colors at the documented texels and is written when a bake
  finishes, a kept bake is shown and a readback lands, never by a draw. `env-probe-baker.test.ts`: the filter draws one quad
  per level into the probe's layer; a finished bake over a kept one copies the kept one out first; showing a kept bake
  swaps; with one variant nothing is copied; `memoryBytes` counts the array and the kept textures once each.
  `env-probes.test.ts`: `bind` writes the two slots and binds the atlas and data on 15 and 16, black for none.
  `shader-programs.test.ts`: units 15 to 17 in the seven programs, the removed uniforms gone; the sampler and uniform
  budget tests pass. The octahedral math has no unit test (a TypeScript copy would only test itself): debug 1 checks it.
- **Phase 16:** new `env-probe-weights.test.ts` on `bspTree` worlds: a point in a room weighs its probe 1; two visible
  probes weigh by inverse squared distance; a probe behind a wall gets nothing; a probe the point's leaf does not reveal
  is never traced; no visible probe gives the fallback; a start point in solid moves to the face's center; the cache gives
  both copies of a vertex the same weights. List building (pure): the union of a range's vertices, overflow keeps the
  strongest and renormalizes, slots match the list. `brush-model-renderer.test.ts`: the weight buffer has 8 bytes per
  vertex in the VBO's order, a face drawn by two leafs has the same weights in both; a brush entity draws with the weight
  attributes disabled and its weights as constant values. `env-probes.test.ts`: `bindLeaf`/`bindBatch`/`bindEntity` write
  the list, cached; an entity that moved less than 8 units is not traced again. `env-probe-placement.test.ts`: the
  secondary tests go with the secondary. `renderer-init.test.ts`: the cvar order without `r_envprobe_blend`.
- **Phase 17:** the changed defaults in `renderer-init.test.ts` and the materials' tests if any read their values.
- **Browser:** see each phase. Shader compile errors only show in a browser: compile all programs there after every
  shader change (`renderer-init`), and say so if a pass could not run.

## Open questions

For the developer, from Phase 14 (none blocks Phase 15):
- **The six materials' starting values** (Phase 14's log): keep, change, or leave to Phase 17?
- **The global test** (`r_envprobe_reflectivity`, `r_envprobe_roughness`): worth keeping as an option? Headless, 0.04 at
  roughness 0.3 put faint reflections on SUPPORT3's walls; the developer's own look (0.04 and 0.1 at 0.577, 0.3 and 0.15)
  has not happened. Phase 17 decides at the latest (U).
- **`r_envprobe_size 128`:** headless, the FLAT_FLAT5_4 floor at roughness 0.25 showed no visible gain over 64 (one view;
  in the atlas, S, 128 means 256² layers: about 700 KB a probe, 45 MB for 64 probes). Recommendation: keep 64 unless the
  developer's own look disagrees.
- From the review: whether the developer can confirm the zigzag in `r_envprobe_debug 2` at the screenshot's spot (finding
  1 predicts color changes along the same lines).

Phase 17 settles the defaults listed in U.
- **Phase 14b:** `docs/reflections.md` (step 1: `r_envprobe_debug` 6 and 7 in the cvar table and the debug paragraph;
  later: the filter in the SSR section, its reprojection, rejection and limits, `r_ssr_temporal` in the cvar table);
  `docs/shader-chunks.md` (`ssr.glsl`'s new functions); JSDoc of `ReflectionHistory` if it holds a second layer.

Older notes: Judgements scheduled for the browser passes: the width of the blend band and the curve of specular occlusion
(Phase 7), half against full resolution history (Phase 8), the default of `r_envprobe_glints` (Phase 10), and in Phase 11
the defaults of `r_envprobe_ambient`, `r_envprobe_environment` and `r_envprobe_reflection_floor` (removed in Phase 14), `AMBIENT_MAX_RATIO`, and
whether glowing surfaces should count in the ambient cube at their `r_envprobe_emissive` boost (a lamp then turns the side
of a model facing it brighter; without the boost would need a second scratch read of the color alone), and in Phase 12 the number of refinement steps
and the level the distance is read at on rough surfaces. Glints on
world surfaces, liquids and glass, and glints from dynamic lights and the sky, are for a later round once Phase 10 has been
seen. The earlier two are settled: probe size 64 stays, and leaf
seams get blending (Phase 7).

- **Phase 14b (W):** which fork, after the look at `r_envprobe_debug` 6 and 7 while moving; the memory of fork 1's third
  attachment (RGBA16F about 66 MB at 1080p MSAA 4, RGBA8 half).

## What actually shipped

### What actually shipped in Phase 0 (2026-12-06)

- **Shipped** (uncommitted, branch `reflections`): `DEFAULT_ROUGHNESS`/`DEFAULT_REFLECTIVITY` and
  `BaseMaterial.roughness`/`reflectivity` (`Materials.ts`); `roughness`/`reflectivity` in `MaterialDefinition`,
  clamped in `QSMatLoader.applySurfaceParameters`; `MaterialBinder` sets `uRoughness`/`uReflectivity` for PBR and
  Quake materials (`#bindSurfaceParameters`); new chunk `include/specular.glsl` (`ggxLobe`, `ggxLobe4`,
  `fresnelSchlickRoughness`); `brush-shading.glsl` uses GGX for the baked styles and the dynamic light;
  `entity-lighting.glsl` takes a roughness and uses GGX, with the per-program constants from the table in A
  (`alias`, `mesh`, `player`, `skeletal`). `uRoughness`/`uReflectivity` are declared in
  `brush-fragment-inputs.glsl` and listed for `brush` and `brush-refract` in `ShaderPrograms.ts`.
- **Deviations:** none. `uReflectivity` is bound but no shader reads it yet (the driver drops it; the location is
  null and the upload a no-op) until Phase 2.
- **Tests:** new `test/common/qsmat-surface-parameters.test.ts` (clamping, non-finite skipped, defaults kept);
  `material-binder.test.ts` extended (defaults for a stock texture, PBR values incl. reflectivity 0).
  `npm test` 3524 pass, `npm run typecheck` zero, ESLint clean. `shader-library.test.ts` compiles and links every
  program with glslangValidator (present on this machine).
- **Verification:** shaders compile and link in glslang only. **No browser before/after screenshots yet**: GPU
  browser runs heat the notebook, so they wait for the developer's go (hw_doom, an id1 map with a deluxemap, a test
  material at roughness 0.2 and 0.9). The default-roughness peak equals the old one by construction, the shape of
  the tail differs (GGX has longer tails than Blinn-Phong).
- **Docs:** `docs/qsmat-format.md` (`roughness`, `reflectivity` rows).
- **Left open:** the browser pass above; the commit.

### What actually shipped in Phase 1 (2026-12-06)

- **Shipped** (uncommitted; engine branch `reflections`, id1 branch `reflections`): `EnvProbePlacement.ts` (pure:
  `FromEntities`, `Automatic`, `ProjectionBox`, `RepresentativePoint`, `AssignLeafs`, `StyleMask`, `AssignBatches`);
  `EnvProbes.ts` (the `EnvProbe` type, `BrushEnvProbeWorld` adapter over `BrushModel` and the client collision,
  `NewMap`/`Clear`/`probeOfLeaf`/`probeOfBatch`/`probeOfEntity`, `r_envprobe_list`); `R.Init` registers the command,
  `R.NewMap` places the probes after `PrepareModels`, `R.ClearAll` clears; cvars `r_envprobe`, `r_envprobe_max`,
  `r_envprobe_spacing`, worldspawn `_qs_envprobe_spacing`. id1: `EnvCubemapEntity` (`QUAKED env_cubemap`) in
  `entity/props/Misc.ts`, registered in `GameAPI.ts`.
- **Deviations:**
  - `EnvProbeWorld` differs from the sketch: it has `leafContents`, `leafBounds` and `leafFaces` (face center, normal,
    styles) instead of `representativePoint` and `faceStylesOfLeaf`, so the representative-point rule and the style
    collection are real, tested code in `EnvProbePlacement` and not inside the adapter. `AssignLeafs` takes
    `{ origin, leaf }` anchors, not `EnvProbe`s, to stay free of the facade. `AssignBatches` is a pure helper behind
    `probeOfBatch`.
  - Only the cvars Phase 1 reads exist (`r_envprobe`, `_max`, `_spacing`); the others of section H arrive with the phase
    that reads them (an unread cvar would promise a feature that is not there).
  - Leafs that are slime or lava take a probe too (not solid, not sky); the grid only places in air and water. A leaf
    without faces or with non-finite bounds (found on hw_village: `NaN` from empty bounds) is ranked by its bounds center,
    and gets no probe when it has no finite bounds either.
  - The id1 branch `reflections` was created as the workflow asks for a game repo.
- **Measured load time** (`NewMap`, one-off script against the BSPs; `hw_beach.bsp` in `data/` is a tiny 18-leaf map):
  hw_village 2630 leafs, 37 probes, 55 to 100 ms; hw_doom 4108 leafs, 25 probes, 75 to 110 ms; lqdm1 1123 leafs, 33
  probes, 40 ms. Only solid and sky leafs stay without a probe. Acceptable; no optimization.
- **Tests:** new `test/renderer/env-probe-placement.test.ts` (20: entity parsing, grid filtering by contents and wall
  distance, cap and determinism, coverage of an unseen room, projection box, representative point, assignment preferring
  the PVS over a nearer probe behind a wall, fallbacks, style mask incl. 255 and the second word, batch assignment) and
  `test/renderer/env-probes.test.ts` (face center from signed edges, entity probes only, spacing override, `r_envprobe 0`,
  batch lookup, `Clear`) and `source/game/id1/test/props/env-cubemap.test.ts`; `renderer-init.test.ts` cvar order. ESLint
  clean, `npm run typecheck` zero, `npm test` 3552 of 3553: `test/physics/navigation.test.ts` hits its 30 s limit in the
  full run and passes alone (40 of 40); unrelated to this phase.
- **Verification:** no browser pass (no pixels change). The probes in a running game were not looked at;
  `r_envprobe_list` in a browser console is the first thing to check in Phase 2.
- **Docs:** new `docs/reflections.md`, linked from `docs/README.md`.
- **Left open:** the commits (id1 first, then the pointer in the engine); the Phase 0 browser pass.

### What actually shipped in Phase 2 (2026-12-06)

- **Shipped** (uncommitted, engine branch `reflections`): `RenderTarget` color formats (`format: 'rgba16f'`) and
  `attachColorCubeFace`; `DefaultTextures.blackCube`; `LightStyles.BakedValue/BeginBake/EndBake`;
  `FrameUniforms.Upload(overrides)` with `ENV_PROBE_BAKE_UNIFORMS`; new `EnvProbeBaker.ts` (time-sliced bake: six faces
  into a scratch cube, compose with the glow, GGX prefilter into the probe's mip chain; `baking`, `ENV_PROBE_FACE_ANGLES`,
  `memoryBytes`); `EnvProbes.bind/resetBinds` and `EnvProbe.maxLod`; `R.DrawEntities` (split out of `DrawEntitiesOnList`),
  `R.RenderProbeScene`, `EnvProbeBaker.Step()` at the start of `R.RenderView` (section `env probes`); the three `baking`
  reads (`EntityLighting.CalculateLightValues`, `BrushModelRenderer._setupBrushShaderCommon`, `EnvProbes.bind`); probe
  binding in `renderWorld` (per leaf), `renderWorldTransparentBatch` (per batch), `_renderOpaqueSurfaces` and
  `_renderTransparentSurfaces` (per entity); shaders `include/envprobe.glsl`, `envprobe-compose.*`, `envprobe-filter.*`,
  reflection and debug modes in `brush-shading.glsl`; `tEnvProbe` on unit 15 and the probe uniforms in `brush` and
  `brush-refract`; cvars `r_envprobe_size`, `_strength`, `_emissive`, `_faces`, `_debug`; `r_envprobe_list` prints the
  texture memory.
- **Deviations:**
  - **Liquids are not in a probe** (plan: "world liquids"). The turbulent pass reads refraction state and PostProcess
    inputs; drawing it into a probe belongs with Phase 5, which needs that path anyway. Documented as a known limit.
  - Only `brush` and `brush-refract` got `tEnvProbe`; `turbulent` (Phase 5) and the model programs (Phase 3) follow with
    their phase. `r_envprobe_entities` arrives with Phase 3.
  - `uProbeOrigin.w` carries the probe index plus one (not a plain 1), so debug mode 2 can tint by probe.
  - Reflection on a surface without a normal map (`uPerformDotLighting` false) is weighted by 0: the specular map is only
    sampled inside that branch, a stock texture reflects nothing, which is the decision. Debug modes 1 and 3 still show
    the mirror there.
  - The bake restores the camera, view leaf, target, viewport and four GL switches itself (`#save`/`#restore`), and
    uploads the frame uniforms once at the end of a step, not per face.
  - `Step()` takes `initial` (six faces a frame) from whether the probe had a cube map when its job started; the first
    version read it after the texture was created and baked one face a frame (found by the baker test).
- **Tests:** new `env-probe-faces.test.ts` (each face against the GL ES cube selection table through the real
  `Camera.UpdateMatrices` and the vertex-shader projection, plus a negative control) and `env-probe-baker.test.ts`
  (size and levels; six faces from the probe origin with the table's angles, camera/view leaf/baking restored, also when a
  face throws; lightstyles bracket each face; rebake after size and glow changes); extended `light-styles`,
  `render-target`, `frame-uniforms` (bake overrides and the unchanged default), `entity-lighting` (no dlights and no
  smoothing while baking), `env-probes` (`bind`: cube and uniforms, black cube for none or unbaked or while baking,
  repeat and reset), `shader-programs` (`tEnvProbe` on unit 15), `renderer-init` (cvar order);
  `recordingContext` knows more constants. `npm test`: 3583 of 3584, only `test/physics/navigation.test.ts` fails on its
  30 s limit in the full run, as in Phase 1 (passes alone). `npm run typecheck` zero, ESLint clean.
- **Verification:** one headless Chromium run on software GL, `hw_doom` (hellwave on librequake), paused, camera moved
  client-side only. 25 probes, all baked after about 3 s; `r_envprobe_debug 1` shows a coherent mirror of the room, upright,
  walls where they are (`d1-pane.png`, `d1-spot.png`); `2` tints by probe, different per room; the normal picture is not
  broken and `r_envprobe 0` gives the old one; no shader, GL or page errors in the console. **Not confirmed:** handedness
  with an asymmetric landmark at a grazing mirror (the face test proves the table, a real scene would prove the shaders'
  `faceDirection`), the lamp glint with `r_bloom 1` (no view showed one), the memory line of `r_envprobe_list` (scrolled
  off), any timing (software GL). Sky reflections can blow out to white in debug 1 (probe sky plus the water-like normal
  map on that material); not judged.
- **Docs:** `docs/reflections.md` (baking, HDR, prefiltering, memory, reflections on surfaces, cvars, limits), `docs/README.md`,
  `README.md` feature line. `docs/frame-profiling.md` lists no sections statically: untouched.
- **Left open:** the commit; the 64 vs 128 comparison and the seam judgement (real GPU, screenshots); frame cost and bake
  cost per face (`gpu-bench.mjs`); a look at the `r_envprobe_list` memory line and the bloom glint; handedness on a real scene.
  Phase 3 starts from `EnvProbes.bind` and `include/envprobe.glsl`; the model programs need `tEnvProbe` on unit 15 (pad
  their texture lists) and the uniforms.

### Follow-up to Phase 2: leaf seams (2026-12-06)

The developer judged the seams on a real GPU: rooms showed the cube map of other rooms (hw_doom, origin 941.1 -592.1 -7.3:
the outside in a room with no connection to it). Measured on the map: the leaf took a coverage probe that sat in an 8 unit
gap and had no line to it, because coverage only asked for "in the PVS", the assignment fell back to "nearest in the PVS"
when the single traced point (the leaf's center) was blocked, and the grid has 3204 thin leafs of 4108. Changed
(`EnvProbePlacement`, uncommitted): coverage needs a clear line, not just the PVS; coverage probes are centered in their room
and skipped in gaps under 48 units; `AssignLeafs` traces three points per leaf and takes the probe that sees most of them
among the eight nearest. hw_doom: 25 probes became 64 (the cap), no probe has a thin box, the leaf above takes a probe it
sees; `NewMap` 100 ms became about 470 ms on that map. Tests in `env-probe-placement.test.ts`. Not done: blending two probes,
and the check on a real GPU that the room in the screenshot is fixed. Leaf seams inside one big room remain a possible
follow-up.

### What actually shipped in Phase 3 (2026-12-06)

- **Shipped** (uncommitted, engine branch `reflections`): `include/entity-lighting.glsl` includes `envprobe.glsl`; with a
  probe bound and `uEnvProbeEntities > 0` the static highlight is replaced by
  `sampleEnvProbe(...) * fresnelSchlickRoughness(NdotV, ENTITY_F0 = 0.04, roughness) * shadow * uEnvProbeStrength *
  uEnvProbeEntities`; the dynamic highlight stays, the old static highlight is the fallback. `tEnvProbe` on unit 15 and the
  probe uniforms (plus `uEnvProbeEntities`) in `alias`, `mesh`, `player`, `skeletal` (`ShaderPrograms.ts`, lists padded with
  `null`; `skeletal` already had 15 entries). `EnvProbes.bindEntity(program, entity)` (probe of the lighting point's leaf
  plus the scale) called by `AliasModelRenderer` (alias and player), `MeshModelRenderer`, `SkeletalModelRenderer`. Cvar
  `r_envprobe_entities` (default 1).
- **Deviations:** none. The scale uniform is written on every `bindEntity`, because `bind` skips repeats per program and the
  cvar is not part of its cache key. Debug modes 1 and 2 are not implemented for models (they are for surfaces); mode 3 works.
- **Tests:** `env-probes.test.ts` (`bindEntity`: the probe of the leaf the entity stands in, black cube and a probe that is
  off in a leaf without one, scale written on a repeat); `shader-programs.test.ts` (model programs have `tEnvProbe` at 15 and
  `uEnvProbeEntities`); `renderer-init.test.ts` (cvar order); `skeletal-model-renderer.test.ts` mocks `bindEntity`.
  `npm run typecheck` zero, ESLint clean, `npm test` 3590 of 3591 (only `test/physics/navigation.test.ts` at its 30 s limit
  in the full run, as before). `shader-library.test.ts` compiles and links all programs with glslangValidator.
- **Verification:** **no browser pass.** Shaders compile in glslang only. Still to look at, with the developer's go: a monster
  under a lamp and in the dark (reflection of the lamps, not just one highlight), the view model, `r_envprobe_entities 0`
  against today's look, and that a model in a leaf without a probe looks as before.
- **Docs:** `docs/reflections.md` (models section, `r_envprobe_entities`, wording of the limits).
- **Left open:** the browser pass above; the commits; at F0 0.04 the reflection on models may be too faint to notice on
  matte skins, which is a tuning call for the developer (a per-model strength is not planned).

### What actually shipped in Phase 4 (2026-12-06)

- **Shipped** (uncommitted, engine branch `reflections`): `EnvProbeSchedule.ts` (pure: dirty probes, settle time, priority,
  signatures), `EnvProbeVariantCache.ts` (pure, generic: kept bakes per probe by light state, LRU), wired into
  `EnvProbeBaker` (`Step` notes the lightstyles each frame, shows a kept bake at once or queues a bake; one job holds the
  cube map it bakes into, which is not shown until done and still wanted); `EnvProbeBaker.ForgetProbes()` (called by
  `EnvProbes.Clear`) and `RebakeAll()`; command `r_envprobe_rebake`; cvar `r_envprobe_variants` (default 4, 1 to 8);
  `memoryBytes` counts every variant.
- **Deviations / decisions:**
  - **Kept bakes** (the developer's request: some lightstyles cycle, so do not bake again for a state seen before). A probe's
    state is the *signature* of the baked brightness (`LightStyles.BakedValue`) of the styles in its mask; a bake is kept per
    signature in its own cube map. Returning to a kept state costs nothing and ignores the settle time.
  - The schedule compares **baked values, not strings** (plan: "strings compare by value"): a new string with the same mean
    does not change the bake, so it dirties nothing.
  - Style masks are the probe's PVS styles (Phase 1); styles outside a probe's mask do not enter its signature.
  - `markAll` (size, emissive, `r_fullbright`, `r_envprobe_rebake`) invalidates the kept bakes (they stay as cube maps to
    bake over) and rebakes in place, at `r_envprobe_faces` per frame, as before.
  - A bake finished for a state that is no longer wanted is kept but not shown, unless the probe had nothing to show.
- **Tests:** new `env-probe-schedule.test.ts` (schedule: dirty only the probes with the bit, second word, settle, flicker and
  same-mean strings, re-dirty during a bake, `clean`, `markAll`, priority; variant cache: lookup, LRU, shown bake last to
  go, lowered limit, replaced value, `invalidate`); `env-probe-baker.test.ts` (a switched light waits for the settle time,
  re-bakes one face a frame keeping the old picture, switching back shows the kept cube map with no face rendered; one
  variant rewrites the shown cube map); `renderer-init` cvar order. `npm run typecheck` zero, ESLint clean, `npm test` 3607
  of 3607.
- **Verification:** **no browser pass.** To do with the developer's go: a map with a switched light (`light` with
  `targetname` and `START_OFF`, button or trigger): toggle it, the reflection follows after about a quarter second and
  toggling back is instant; `r_speeds 2` section `env probes` shows no spike beyond one face; `r_envprobe_list` memory with
  variants. The cost of a face was not measured here.
- **Docs:** `docs/reflections.md` (new "Re-baking" section, cvars and command, limits, code list).
- **Left open:** the browser pass above; the commit. Doors and platforms are baked where they are at bake time and do not
  trigger a re-bake (not planned).

### What actually shipped in Phase 5 (2026-12-06)

- **Shipped** (uncommitted, engine branch `reflections`): `turbulent.vert` takes the face normal from the bitangent slot
  (`aBitangent`, written in both display-list builders from `surf.normal`, which is already flipped for back-side faces;
  `CalculateTangentBitangents` stops at the opaque cutoff and does not touch it) and passes `vFaceNormal`, `vViewVec`,
  `vWorldPos`; `turbulent.frag` reflects the probe with the Fresnel mix of F (`uReflection` is F0, 0 = the old path;
  `LIQUID_ROUGHNESS` 0.08, `WAVE_NORMAL_TILT` 0.15) as `alpha' = 1 - (1 - alpha)(1 - F)` with the color weighted to match,
  so the blend, the opaque draw and the refraction composition all give the plan's formulas; the reflection also goes to
  the emissive (`uBloomSpecularScale`). `ShaderPrograms.ts`: `turbulent` lists `aTangent`/`aBitangent`, `tEnvProbe` on unit
  15 and the probe uniforms; `GL.ts`: `ATTRIB_LOCATIONS.aBitangent = 5`. `BrushModelRenderer`:
  `ResolveLiquidReflection(value, scale)`, `LiquidReflectance(material, mapStrength, enabled)`, `#liquidReflectionOf`,
  `uReflection` set in `_setTurbulentDrawUniforms`, probe bound per batch (`renderWorldTurbulentChain`) and per entity
  (`_renderTurbulentSurfaces`), `uBloomSpecularScale` set in both turbulent passes.
- **Deviations:**
  - `uReflection` carries F0 (not a strength): resolved in JS as material `reflectivity` if set (0 = off, wins over the
    map, works on a map without the key), else `0.02 × _qs_waterreflection`. `r_envprobe 0` turns it off (the `scale`
    argument of the resolver is that switch).
  - The shader skips the reflection when no probe is bound (`uProbeOrigin.w` 0: leaf without a probe, not baked yet,
    `r_envprobe 0`), otherwise the Fresnel mix would darken the liquid toward black.
  - The wave tangent frame is derived from the normal and a world axis, not from the texture axes; only the slope
    direction of the tilt needs it.
  - The reflection is put through `pow(., uGamma)` before it is mixed, because the probe is baked at gamma 1 and this
    shader does not gamma its lit color (the lightmap values it samples are display-referred).
  - No new cvar. Liquids are still not drawn into probes (decided in Phase 2).
- **Tests:** `brush-model-renderer.test.ts` (`ResolveLiquidReflection`, `LiquidReflectance`: map strength, material wins,
  0 off, probes off; the `uReflection` the draw sets for map and material combinations; the world builder writes the face
  normal into the bitangent slot of every liquid vertex and the dlight coordinates stay in the tangent slot);
  `shader-programs.test.ts` (`turbulent` has `tEnvProbe` at 15, the uniforms and `aBitangent`). `npm test` 3615 of 3615,
  `npm run typecheck` zero, ESLint clean; `shader-library.test.ts` compiles and links all programs in glslang.
- **Verification:** **no browser pass.** Shaders compile in glslang only. To do with the developer's go: a map with
  `_qs_waterreflection "1"` (opaque, translucent and refracting water): looking straight down shows little reflection,
  a grazing angle much; no darkening in leafs without a probe; `r_envprobe 0` gives the old water; a switched light
  changes the reflection; `r_bloom 1` with a lamp over water. Also unchecked: that the face normal is the right way up for
  back-side liquid faces seen from below.
- **Docs:** `docs/reflections.md` (liquids section, limits, code), `docs/refraction.md` (the mix with refraction),
  `docs/qsmat-format.md` (`reflectivity` on liquids).
- **Left open:** the browser pass; the commit; Phase 6 starts from the `turbulent` reflection (it will take the SSR color
  where a ray hits, the probe elsewhere).

### What actually shipped in Phase 6 (2026-12-06)

- **Shipped** (uncommitted, engine branch `reflections`): `include/ssr.glsl` (`traceScreenSpaceReflection`: 24 growing
  world-space steps, 4 binary refinements, `SSR_THICKNESS` 32, confidence from the screen edges, march progress, facing and
  the thickness of the hit; owns `tDepth`, `tSceneEmissive`, `uScreenSize`, `uViewOrigin`, `uViewAngles`, `uSSR`,
  `uSSREmissive`); `turbulent.frag` mixes the probe with the hit by its confidence; `brush-refract.frag` does the same for glass
  through a new hook, `refineReflection`, declared in `brush-shading.glsl` and defined in `brush.frag` (the probe, unchanged)
  and `brush-refract.frag`; `PostProcess.emissiveCopy` and `copySceneColor(rect, withEmissive)` (the emissive blitted from
  attachment 1 into its own target, only when asked); `TransparentPass`: an item that reflects needs a copy like a
  refracting one (`#needsSceneCopy`), over the whole screen (`PlanCopyRects(..., reflects)`), with the emissive
  (`PlanEmissiveCopies`); `BrushModelRenderer`: `reflectsWorldTurbulentChain`, `reflectsWorldBatch`, `reflectsEntity`, the
  `uSSR`/`uSSREmissive` uniforms, `tSceneEmissive` bound and unbound with the other scene inputs; `ShaderPrograms.ts`
  (`tSceneEmissive` on unit 13 of `brush-refract` and 9 of `turbulent`, `uSSR`, `uSSREmissive`); cvar `r_ssr` (default 1).
- **Deviations:**
  - `brush` cannot sample the scene (its 14 sampler units plus three more would pass 16), so the glass hook is a function
    declared by the chunk and defined per program; `shader-library.test.ts` lists `refineReflection` as deliberately
    defined twice.
  - Glass reflects the screen only where it already refracts (`brush-refract`, at the distance where it still refracts) and
    has a specular map; translucent glass drawn by `brush` keeps the probe.
  - Glass fades out of SSR with roughness (sharp below 0.1, gone at 0.4); a liquid is always sharp.
  - The hit is in display units (the scene is gamma'd); the glass hook converts it back with `pow(c, 1 / uGamma)` because
    the brush shader adds its reflection before gamma, the liquid shader mixes after.
  - Brush entities' liquids and glass reflect the screen only in the transparent pass (translucent entities); the opaque
    entity pass has no copies. `TransparentPass.Render` now also clears the pass's refraction and reflection state when
    there are no items (it stayed set before).
  - No `r_ssr_*` tuning cvars: the constants are in `ssr.glsl`.
- **Tests:** `transparent-sorting.test.ts` (a reflecting-only item is copied for; its copy covers the whole screen, a
  refracting-only one keeps the grown rectangle; which copies include the emissive), `post-process-color-copy.test.ts` (the
  emissive blit reads attachment 1 into its own target and only when asked, multisampled too), `brush-model-renderer.test.ts`
  (`r_ssr`, the liquid's own reflectivity and being outside the pass decide `reflects...`; the draw's `uSSR` agrees with it),
  `shader-library.test.ts` (allowed duplicate), `renderer-init.test.ts` (cvar order). `npm test` 3623 of 3623,
  `npm run typecheck` zero, ESLint clean; `shader-library.test.ts` compiles and links every program in glslang.
- **Verification:** **no browser pass and no timing.** Shaders compile and link in glslang only. To do with the developer's go:
  a lamp next to a pool (`_qs_waterreflection "1"`) reflects at its place on screen and keeps reflecting (probe) when it
  leaves the screen, no seam at the edge fade; glass with a specular map; `r_ssr 0` gives the probe alone; the emissive
  blit of a multisampled frame (browsers can be picky about blits from attachment 1); `gpu-bench` with and without
  `r_ssr` at MSAA 4, 1080p for the cost to record here.
- **Docs:** `docs/reflections.md` (new "Screen-space reflections" section, `r_ssr`, limits, code), `docs/refraction.md`
  (copies for reflecting items), `README.md` feature line.
- **Left open:** the browser pass and the cost measurement above; the commit; fogged hits over-brighten (the emissive of a
  fogged pixel holds the fog color); particles are not in the depth copy so they are not reflected. Then the PR (engine and
  id1 branches, cross-linked), and the parked Phase 7.
- **Follow-up (2026-12-06, after the developer's look: "pretty good, a bit blurrier"):** `LIQUID_ROUGHNESS` 0.08 to 0.2 (the probe
  part and Fresnel), and the SSR hit is five taps whose radius grows with the travelled distance (`SSR_BLUR_*` in `ssr.glsl`).
  Not re-checked in a browser; shaders compile and link in glslang.

### What actually shipped in Phase 7 (2026-12-06)

- **Shipped** (uncommitted, branch `reflections`):
  - `EnvProbePlacement.AssignLeafs` returns `EnvProbeLeafPairs { primary, secondary }`; the secondary is the nearest other
    PVS probe with a clear line to at least two of the leaf's sample points (`SECONDARY_MIN_CLEAR`), never the primary, found
    by a scan that does not stop at a primary seeing every point. The ranking is shared (`#rankCandidates`).
  - `EnvProbes`: `bind(program, primary, secondary = -1)` binds both cubes (`tEnvProbeB`, unit 16; black for none, while
    baking and when the primary is unusable) and writes the B uniforms plus `uProbeLight`/`uProbeLightB`,
    `uEnvProbeBlend` (clamped 0..0.5), `uEnvProbeOcclusion` (0..1); new `bindLeaf`, `bindBatch`, `leafOfEntity`; the six call
    sites in `BrushModelRenderer` use them. `EnvProbe.light`.
  - `EnvProbeBaker`: `#lightAt` (luminance of `LightPoint(origin)` at the baked styles, divided by 128: the unit of
    `uAmbientLight` and the lightmap term), stored per job and restored with a kept bake.
  - Shaders: `envprobe.glsl` (B uniforms, `envProbeBlendWeight`, `envProbeOcclusion`, box projection with parameters,
    `LUMINANCE_WEIGHTS`), `brush-shading.glsl` (occlusion on the probe part only, before `refineReflection`; debug mode 2 mixes
    both probes' colors; `probeDebugColor`), `entity-lighting.glsl`. `ShaderPrograms.ts`: `tEnvProbeB` and the new uniforms in
    the seven programs. Cvars `r_envprobe_blend`, `r_envprobe_occlusion`.
- **Deviations:** none. Models use `uAmbientLight` alone for the surface light (it already is the whole `LightPoint` value;
  `uShadeLight` is a copy), not the sum K sketched.
- **Tests:** `env-probe-placement.test.ts` (pairs: nearer primary/other secondary, none with one probe, no secondary across a
  wall, two clear points needed, scan continues after a primary that sees all, swapped pair across a plane),
  `env-probes.test.ts` (pair binding, black B for none/unbaked/baking/unusable primary, clamps, cache key includes B),
  `env-probe-baker.test.ts` (light between `BeginBake`/`EndBake`, kept per variant), `shader-programs.test.ts`
  (`tEnvProbeB` at 16 and its uniforms), `shader-library.test.ts` (new sampler budget: at most 16 per fragment shader),
  `renderer-init.test.ts` (cvar order). `npm test` 3637 of 3637, `npm run typecheck` zero, ESLint clean, glslang compiles and
  links every program.
- **Verification:** **no browser pass, no timing.** Needs the developer's go: `r_envprobe_debug 2` on a large floor shows a
  gradient; hw_doom at 941 -592 -7 still shows no other room; a dark corner reflects less than the lit middle; a monster walking
  between two probes does not pop; `r_envprobe_blend 0` plus `r_envprobe_occlusion 0` gives Phase 6's picture; then the
  `gpu-bench` cost of blending. Shaders were only compiled in glslang. The occlusion curve (plain clamp) is not judged yet.
- **Docs:** `docs/reflections.md` (pairs, "Blending two probes", "Specular occlusion", cvars, debug mode 2, limits, code), JSDoc of
  `EnvProbes.bind`/`bindLeaf`/`bindBatch`, `EnvProbe.light`, `EnvProbePlacement.AssignLeafs`.
- **Left open:** the browser pass and cost above; the commit. `brush` now samples 15 textures, Phase 8 takes it to 16.
- **Cost (2026-12-06, `gpu-bench`, AMD Radeon 890M, MSAA 4, 1080p, hw_doom, 2 rounds, production build of the uncommitted
  tree):** scene GPU ms, range over the rounds. The noise on this GPU is about 0.1 ms.

  | View | blend 0, occlusion 0 | blend only | occlusion only | both |
  | --- | ---: | ---: | ---: | ---: |
  | seam-room (941 -592 40, pitch 20, yaw 0) | 3.09–3.20 | 3.34–3.35 | 3.18–3.21 | 3.21–3.28 |
  | seam-room-2 (yaw 180) | 4.34–4.38 | 4.42–4.46 | 4.32–4.44 | 4.36–4.41 |
  | spot | 8.17–8.28 | 8.23–8.32 | 8.22–8.36 | 8.30–8.37 |
  | floor-down | 4.81–4.82 | 4.91–5.01 | 4.77–4.82 | 4.82–4.89 |

  Blending costs 0 to 0.2 ms, occlusion nothing measurable, both together 0.05 to 0.15 ms: at or just above the noise. "Off" is
  the new shader with both cvars at 0, not a build from before Phase 7, so the second cube's bind is in every column. No
  pixels were looked at. `bench-p7.json` is in the session scratchpad, not in the repo.
- **Browser pass (2026-12-06, headless Chromium on SwiftShader, so software GL, hw_doom at 941 -592 40, pitch 20, four yaws):**
  debug 2 shows a smooth gradient with blending on and hard edges with `r_envprobe_blend 0`; the normal view shows no seam and no
  other room's reflection; `r_envprobe_blend 0` plus `r_envprobe_occlusion 0` gives the one-probe look; no shader compile or link
  error in the console. Specular occlusion darkens by about 0.5 per channel on average (at most 28 of 765 summed RGB per pixel),
  strongest on dim surfaces, not visible by eye on these red surfaces, and **no dark corner against lit middle pair was found**,
  so the strength and the curve are not judged. Not checked: models walking between probes, lightstyle re-bakes, other rooms.
  Real-GPU look still wanted for the occlusion judgement.

### What actually shipped in Phase 8 (2026-12-06)

- **Shipped** (uncommitted, branch `reflections`):
  - `postprocess/ReflectionHistory.ts` (static facade: `wanted()`, `usable`, `capture()`, `bindForFrame()`, `invalidate()`,
    `Shutdown()`, `Forget()`, and the capture camera `viewOrigin`/`viewAngles`/`perspective`, `maxLod`), the program
    `reflection-history` (`.vert` copied from `envprobe-compose`, `.frag` averages the 2×2 source texels to lit units, alpha =
    nearest linear depth, 0 for the view model), registered in `ShaderPrograms.ts`. Target RGBA16F, half size, mipped, `persistent`.
  - Wiring: `ScreenFrame.#resolve` captures right after `PostProcess.end()` when the scene was drawn (profiled as
    `reflection history`); `R.PreRenderScene` ORs `ReflectionHistory.wanted()` into the one `requestSceneCapture` call;
    `R.SetupGL` binds the history to unit 17; `R.NewMap` and `R.ClearAll` invalidate; `FrameUniforms.Upload` writes
    `uHistoryViewOrigin/ViewAngles/Perspective/MaxLod` and `uSSR` (`FrameUniformOverrides.ssr`, `false` in the bake).
  - `ssr.glsl` rewritten against the history (mip by cone, roughness fade 0.4 to 0.7, `SSR_MIN_WEIGHT` gate); composition in
    `brush-shading.glsl` (probe × occlusion, mixed with the hit, then weighted), `turbulent.frag` (mixed in lit units before
    gamma), `entity-lighting.glsl`. `tDepth` and `uScreenSize` moved into `refraction.glsl`; `brush-refract.frag` includes it itself.
    The seven reflecting programs got `tReflectionHistory` on unit 17 and the history uniforms.
  - Removed (Phase 6's reverse patch, `git show b3b2d6f8`): `refineReflection`, reflect-only scene copies and rectangles
    (`TransparentPass`), `PlanEmissiveCopies`, `PostProcess.emissiveCopy`/`withEmissive`, `tSceneEmissive`, `uSSREmissive`,
    `BrushModelRenderer.reflects*` and every per-draw `uSSR` write. Kept from Phase 6: the `prepareRefraction(null)` for an empty pass.
  - `Visibility.#walkMarkedNodes` walks the near child first and the `visibleLeafs.sort` is gone, so the list is front to back.
- **Deviations:** (1) the sort by leaf index had to go for the front-to-back order to survive; the readers (`renderWorld`, sky,
  `ShadowMap`, transparent collection) only loop, none needs index order. (2) The surface reflection in `brush-shading.glsl` is now
  skipped entirely where the specular map is 0 (the weight was 0 anyway). (3) `ReflectionHistory.Forget()` on `gl.shutdown`
  instead of freeing: `RenderTarget`'s own shutdown handler runs first and nulls its context.
- **Tests:** new `reflection-history.test.ts` (half size, mip, own camera copy, forgets while off, no probe no draw, resize,
  unit 17); `frame-uniforms.test.ts` (`uSSR` follows the history, none in a bake, history camera vs frame camera);
  `shader-programs.test.ts` (unit 17 and uniforms in the seven programs); `visibility.test.ts` (front to back both ways);
  `shader-library.test.ts` (the duplicate allowance is gone); the Phase 6 tests of the removed behavior left with it.
  `npm test` 3640 of 3640, `npm run typecheck` zero, ESLint clean, glslang compiles and links every program, `brush` is at 16 samplers.
- **Verification:** one browser pass (headless Chromium, software GL, hw_doom spawn room, `r_ssr 0` and `1`): renders, no shader
  compile/link or GL errors in about 107 console messages. **No reflecting surface was in view**, so no reflection was seen: the
  glossy floor, glass and pool checks of the Phase 8 browser pass, the history's lag, the edge fade, models and the view model
  still need a look (use `scripts/renderer-capture/capture.mjs` or `gpu-bench.mjs` with `views/hw_doom-glass.json`). No timing:
  `gpu-bench` with and without `r_ssr`, the capture's own cost (`r_speeds 2`), half against full resolution, still owed (the
  developer's go).
- **Docs:** `docs/reflections.md` (SSR section rewritten, cvar row, limits, code), `docs/refraction.md`, `README.md`, JSDoc of
  `WorldRenderState.visibleLeafs`, `FrameUniformOverrides`.
- **Left open:** the commit; the real look and the cost above; tuning of `SSR_CONE_SPREAD`/`SSR_ROUGH_START`. No events changed.

### What actually shipped in Phase 9 (2026-12-06)

- **Shipped** (committed on branch `reflections`):
  - `lighting/GlintSources.ts`: exactly the API of M (`LightsFromEntities`, `MergeFaces`, `LinkLights`, `ForProbes`, `Select`,
    `GlintSelection`, exported `MAX_GLINTS` and `MIN_EMISSION`). `Select` allocates nothing (module scratch arrays, index loops).
  - `lighting/EmissionMeter.ts` plus program `emission-measure` (`.vert` copied from `envprobe-compose`, registered in
    `ShaderPrograms.ts`): 32 × 32 RGBA8 draw and read back, cached per diffuse, luminance and bias; restores the target,
    viewport and the three GL switches. `ForgetMeasurements()` for a new map (called from `Glints.Clear`), `Clear()` on `gl.shutdown`.
  - `lighting/Glints.ts`: `NewMap`, `Update`, `Clear`, `sources`, `listOf`, `List_f`. `EnvProbeBaker.IsStaticDecoration` made public and used by the bake.
  - Wiring: `EnvProbes.NewMap` ends with `Glints.NewMap`, `Clear` clears it, `r_envprobe_glint_list` registered in `Init`,
    `r_envprobe_list` prints glint sources per probe; `R.RenderView` calls `Glints.Update()` after `EnvProbeBaker.Step()` (inside the `env probes` section).
- **Deviations:** none from M. A `_surface` light that matches wins by nearest origin among matches (M did not say which when several match).
- **Tests:** new `glint-sources.test.ts` (20 tests, the whole Phase 9 list) and `glints.test.ts` (face area and center with mixed edge signs,
  no source for a dull material, torch measured with bias 1, bias 0 with a luminance layer, nothing before signon 4 and no rebuild at an unchanged
  count, `IsStaticDecoration`). `npm test` 3666 of 3666, `npm run typecheck` zero, ESLint clean, glslang compiles and links `emission-measure`.
- **Verification:** one browser pass (headless Chromium, software GL, hellwave on librequake, `developer 1`, hw_doom). Passed: `Glint sources: 310 faces in 79 to 87 ms`
  (above the 100 ms line only on a slow day: it is under it), the models line after signon 4 (0 models: hellwave draws flames as sprites); `r_envprobe_glint_list` lists
  310 faces with emission 0 to 0.37 (never all zero), radii 2.8 to 125; `r_envprobe_list` prints glint sources per probe (14 of 64 probes see none, 7 sources are in no probe);
  no shader compile or link error and no GL error; the screenshot looks normal. Not verified: **model sources** (the torch flames need the id1 game, which needs a build
  with `VITE_GAME_DIR=id1`; `?game=` does not switch a built client), the picture pixel for pixel against the previous build, the cost on a real GPU.
  Seen and judged as designed: some LITE4 lamps are four sources of radius 6.4, 8 units apart in a diamond: the four sides of a small fixture face four ways (dot below 0.7), so they do not merge, and a face lights only its front side.
- **Docs:** `docs/reflections.md` (new section "Glint sources", cvar table, code list). `README.md` is Phase 10's.
- **Left open:** model sources on a torch map (id1 build); whether the 32 × 32 measurement at the texture's mip chain averages well on large lamp textures (judge in the pass).

### What actually shipped in Phase 10 (2026-12-06)

- **Shipped** (uncommitted in the working tree of branch `reflections`):
  - `shaders/include/glints.glsl` (`sphereLightSpecular`, `computeGlints`, uniforms `uGlintPosition[8]`, `uGlintRadiance[8]`, `uGlintCount`), included by `entity-lighting.glsl`, which adds the glints to `specular` in both branches (unshadowed, unoccluded). The chunk has its own `GLINT_PI` (a plain `PI` is declared in `envprobe-filter.frag`, a program of its own, but the name is kept distinct to stay safe against later includes). `sphereLightSpecular` clamps `NdotL` inside the visibility term and masks a light below the surface with `step`, instead of M's early return (style rule 1).
  - `Glints.bind(program, point, primary, secondary)`: `GlintSources.Select` into one module-level `GlintSelection`, radiance scaled by `r_envprobe_glints` into a separate `Float32Array` (the selection stays unscaled), count 0 and nothing else written while baking, with `r_envprobe_glints ≤ 0`, `r_envprobe 0` or no primary.
  - `EnvProbes.bindEntity` copies the lighting point into a module scratch `Vector`, takes the leaf from it (`#leafOfPoint`, shared with `leafOfEntity`), binds the leaf's probes and the glints. The four model renderers are unchanged.
  - `ShaderPrograms.ts`: the three glint uniforms on `alias`, `mesh`, `player`, `skeletal`. Cvar `r_envprobe_glints` (default 8, archived) in `RendererCvars.ts`.
- **Deviations:** none of substance (see the shader note above).
- **Tests:** `env-probes.test.ts` (upload of count and 32 floats with the scaled radiance, the per-draw lighting point, count 0 for no probe / glints 0 / probes off / baking, a smaller later count); `shader-programs.test.ts` (glint uniforms on the four programs); `shader-library.test.ts` new uniform-budget test (at most 224 vectors; the model programs sit at 63 to 65); `renderer-init.test.ts` cvar order. ESLint clean, `npm run typecheck` zero, glslang compiles and links every program. `npm test` 3671 of 3671.
- **Verification:** **no browser pass.** Nothing was seen on screen: the shader compiles and links under glslang only. Owed with the developer's go (GPU runs heat the notebook): the pass listed under Phase 10 (view model glint under a lamp on hw_doom, a monster under a row of lamps, no glint through a wall, flicker, `r_envprobe_glints 0` equals Phase 9's picture, no shader error), a live look to pick the default, and the model sources on an id1 build (torches).
- **`gpu-bench` (2026-12-06, with the developer's go, AMD Radeon 890M, MSAA 4, 2 rounds, hellwave on hw_doom, `r_envprobe_glints` 0 against 8, the five views of `hw_doom-glass.json`):** scene GPU ms between 4.72 and 6.17 in every view, and the ranges of the two settings overlap in all five (for example spot 5.49 to 5.53 off, 5.45 to 5.56 on; two-panes 4.72 to 4.90 off, 4.80 to 4.87 on). No cost measurable above the noise of 0.1 to 0.2 ms. Caveats: those views show the view model but no monsters, and they were not chosen for lamps, so the glints may have been few or faint; the number says the shader's cost is small where it runs, not that it was lit. A view with the view model under several lamps and monsters would settle it.
- **Browser pass (2026-12-06, with the developer's go; headless Chromium on the AMD Radeon 890M, hellwave on hw_doom, 1280 × 720, game paused, player placed at fixed views, `r_envprobe_glints` switched in one session; scripts in the session scratchpad, not committed):**
  - **Works mechanically:** no shader compile or link error; `uGlintCount` is uploaded as 8 at views with lamps in sight (hooked `uniform1i`), 0 in the red alarm room where no source is listed; the uploaded positions and radiance are the strongest sources of the two probes (for example radiance 1.96 for a LITE4 lamp at scale 8). The picture changes along the rim of the view model (the axe) with the scale: a pixel difference against `r_envprobe_glints 0` is zero at 4 and 8, a few pixels at 32 and 128 (up to 18 to 30 of 255 at 128, visible only when the difference is amplified).
  - **Not seen as designed:** at the default 8, and at 4 and 16, **no glint is visible by eye in any view I tried** (view model under and beside LITE4 and TLITE6 lamps, item models 80 to 130 units from a lamp); even at 512 the axe shows only a faint rim. Reasons found: the nearest sources are often not in the probe's list (the strongest 8 chosen for the draw were 500 to 1200 units away, a solid angle of about 0.005), and a mirror-like lobe needs the lamp to lie in the mirror direction of the surface, which a hand-picked view rarely gives. Radiance is `emission × factor × style/12 × scale`, about 0.25 × scale at a LITE4 lamp, times F0 0.04 at the peak: at 8 a perfect alignment reflects 0.08, below what a probe adds.
  - **So the default of 8 is too low to be seen, and the plan's "judge 4, 8 and 16" does not reach the range where it shows.** Not changed: the developer picks. A live look (walk under a lamp, turn the weapon) is needed to pick a value; candidates to try are 32 to 128, and whether a lamp should be brighter than its texture's average (the emission is measured as the texture's average, 0.37 for LITE4) is a design question for the developer.
  - Not verified: monsters, flicker and a switched-off light, a glint through a wall, `r_envprobe_glints 0` equal to Phase 9's picture (only that the difference at 0 is the animation noise), the id1 torch model sources (needs an id1 build and server, not run).
- **Docs:** `docs/reflections.md` (new "Glints" section, cvar row, code list, the Glint sources intro), `README.md` feature line. JSDoc of `computeEntityLighting` and `EnvProbes.bindEntity`.
- **Left open:** the browser pass and the default of `r_envprobe_glints` above; the shader loop breaks on a uniform count (coherent per draw).

### What actually shipped in Phase 11 (2026-12-06)

- **Shipped** (uncommitted in the working tree of branch `reflections`):
  - **Material keys (P):** `BaseMaterial.environmentLight` / `reflectionFloor` (`null` = the cvar), `MaterialDefinition`, `QSMatLoader.applySurfaceParameters` (clamp 0..1, skip non-finite), `MaterialBinder.#bindSurfaceParameters` (`uEnvironmentLight`, `uReflectionFloor`; key wins over cvar, also 0).
  - **Cvars:** `r_envprobe_ambient` (1), `r_envprobe_environment` (0), `r_envprobe_reflection_floor` (0), all archived; `r_envprobe_debug` text names mode 4.
  - **Shaders:** new chunk `include/cube-face.glsl` (`faceDirection`, moved out of `envprobe-filter.frag`, which includes it); new program `envprobe-ambient` (`.vert` copy of compose, `.frag` sums 8 x 8 texels of the six faces at mip `log2(size/8)` for each of six axes, divides by pi); `envprobe.glsl` (`uProbeAmbient[6]`, `uProbeAmbientB[6]`, `uEnvProbeAmbient`, `AMBIENT_MAX_RATIO` 4, `ambientCubeA/B`, `ambientAverageA/B`, `envProbeIrradiance`, `envProbeAmbientRatio`); `entity-lighting.glsl` (`N` and `V` moved up, ambient light scaled by the ratio); `brush-shading.glsl` (`max(reflectionAmount, uReflectionFloor)` outside the dot-lighting block, the `environmentLight` add-on before gamma and not in the emissive output, debug mode 4); uniforms in `brush-fragment-inputs.glsl`; uniform lists for all seven programs in `ShaderPrograms.ts`.
  - **`lighting/EnvProbeAmbient.ts`:** `Measure(scratch, size, hdr, out)` (6 x 1 target, `readPixels` into a `PIXEL_PACK_BUFFER`, fence, `flush`), `Poll()` (never waits, returns whether anything landed), `Cancel()`, `Clear()`.
  - **`EnvProbeBaker`:** `Poll` first in `Step` (resets the binds when something landed), `Measure` right after `#filter` in `#finishJob`, `Cancel` in `ForgetProbes` and `#markAll`, `probe.ambient` set in `#finishJob` and `#showKnownBake`. `EnvProbe.ambient` (18 floats), uploaded in `EnvProbes.bind` (zeros for no secondary), six colors in `r_envprobe_list`.
- **Deviations:** (1) no `EnvProbeBake` record: the variant cache stays `EnvProbeVariantCache<GLCubeTexture>` and the baker keeps a `WeakMap<GLCubeTexture, Float32Array>` (`#ambientOf`), since a texture and its cube always go together; `probe.ambient` is that array itself, so a result landing later shows after `resetBinds` without reassignment. (2) `Measure` takes `hdr` as a parameter (the baker owns `isHDR`; importing it would be a cycle). (3) The no-probe branch of `bind` writes no `uEnvProbeAmbient` (the shader gates on `uProbeOrigin.w`).
- **Tests:** new `env-probe-ambient.test.ts` (readback into a buffer, pack buffer unbound, nothing written before the fence, the six pixels in order, partial polls, RGBA8 divided by 255, `Cancel`); `env-probe-baker.test.ts` (measure after the sixth face into the probe's own array, kept bake shows its own cube, a landing readback resets binds also with `r_envprobe 0`); `env-probes.test.ts` (18 floats per array, zeros overwrite the previous probe's cube, the cvar clamp); `material-binder.test.ts`, `qsmat-surface-parameters.test.ts`, `shader-programs.test.ts`, `renderer-init.test.ts`. ESLint clean, `npm run typecheck` zero, glslang compiles and links every program (the uniform budget test passes). `npm test`: 3688 of 3689 on the first run, the one failure a timing test in `network-drivers.test.ts` (RTT smoothing) that passed twice on its own right after; renderer and qsmat tests 920 of 920.
- **Verification:** **no browser pass and no `gpu-bench` yet**: the shaders are only compiled and linked under glslang, and the fake-GL tests do not show that the readback, the 6 x 1 draw or the face orientation of the cube are right on a real GPU. Owed with the developer's go (GPU runs heat the notebook, one at a time): the pass in the Phase 11 section above (`r_envprobe_debug 4` on hw_doom: floor shows the ceiling's color, wall the opposite wall's; models picking up a colored wall; `r_envprobe_ambient 0` equals Phase 10; `r_envprobe_list` with six colors per probe), then the tuning session and the `gpu-bench` comparisons. Watch especially: a swapped or mirrored axis (debug 4 shows it at once), and `INVALID_OPERATION` from `readPixels` with the pack buffer.
- **Docs:** `docs/qsmat-format.md` (two rows, the `reflectivity` row), `docs/reflections.md` ("Light from the surroundings", cvar table, code list), `README.md` feature line; JSDoc of `EnvProbe.ambient`, `EnvProbes.bind`, `BaseMaterial`, `MaterialDefinition`, `QSMatLoader.applySurfaceParameters`, `computeEntityLighting`.
- **Added on request after the log above:** qsmat key `lightSpecular` (0..1, default 1, no cvar) scales the highlights of lights (`specularColor` in `brush-shading.glsl`: baked styles and dynamic lights, not the probe reflection); `BaseMaterial.lightSpecular`, `uLightSpecular` on `brush` and `brush-refract`, tests in the qsmat, binder and shader-programs files, row in `docs/qsmat-format.md`.
- **Left open:** the browser pass and tuning session, the defaults of the three cvars and `AMBIENT_MAX_RATIO` (decide from them, then record here), and whether glowing surfaces should count in the cube at their boost.

### What actually shipped in Phase 12 (2026-12-07)

- **Shipped** (uncommitted in the working tree of branch `reflections`):
  - **Box (Q):** `EnvProbePlacement.ProjectionBox` traces `BOX_DIRECTIONS` (26, unit length), `BOX_MARGIN` 1; new `GrowBoxes(world, probes, boxes, primary)`; `EnvProbes.NewMap` builds anchors, assigns leafs, boxes, grows them, then the records.
  - **Bake:** probes are `RGBA16F` for HDR (`memoryBytes` 8 bytes per texel); the bake target's depth is a texture; `#compose` binds it as `tDepth` and uploads `Camera.perspective`; `envprobe-compose.frag` writes the distance in alpha (`PROBE_DISTANCE_INFINITE` 65000 for depth 1); `envprobe-filter.frag` filters all four channels; `R.RenderProbeScene` draws the sky with `depthMask(false)`.
  - **Shader:** `uEnvProbeParallax`, `PARALLAX_STEPS` 2, `PARALLAX_LOD` 0, `parallaxCorrectedDirection` (out parameter `seen`), used by `sampleEnvProbe` for both probes; `envProbeDistanceBands` for debug mode 5 (`brush-shading.glsl` now a `switch`).
  - **Cvar and binding:** `r_envprobe_parallax` (1, archived), `EnvProbes.bind` writes `uEnvProbeParallax` (cvar on and HDR); uniform lists of the seven reflecting programs; `envprobe-compose` lists `uPerspective` and `tDepth`.
- **Deviation from the design:** the sides of the box are **not** the median of the nine hit coordinates. A ray that hits the floor before the wall stops short of the wall in that axis, so the median pulled a plain room's box in (the first test run showed a side at 99 instead of 0). Each side is now the **farthest** extent of the nine directions along its axis (plus the margin): a convex room cannot have a hit beyond its wall, a pillar on the axis ray does not matter because the diagonals pass it. Cost: an opening (doorway) can make the box larger than the room; the distance refinement corrects the guess. A pillar case still leaves the box at the reach of the diagonals (the side walls), short of the end wall; `GrowBoxes` and the distances cover it.
- **Tests:** `env-probe-placement.test.ts` (the fake trace now stops `DIST_EPSILON` short with a bisected wall; box holds the surfaces the traces hit, not pulled in by a floor-first ray, not shrunk to a pillar, reach; `GrowBoxes`: clear line, behind a wall, other probe's leaf, alcove), `env-probe-baker.test.ts` (RGBA16F and 8 bytes per texel with the exact total, depth texture and the face's own projection at compose time, `R.RenderProbeScene` sky without depth writes), `env-probes.test.ts` (parallax 1/0, LDR 0, cached bind writes nothing), `shader-programs.test.ts`, `renderer-init.test.ts`. ESLint clean, `npm run typecheck` zero, `npm test` 3702 of 3702 (glslang compiles and links every program).
- **Verification:** **no browser pass and no `gpu-bench` yet**: the shaders are only compiled under glslang. Owed with the developer's go (one GPU run at a time): the pass in the Phase 12 section above. Watch: the sign and scale of the distance (`r_envprobe_debug 5` bands must stay on the reflected walls when the camera moves; a shift of one band per step means the distance is wrong), a depth texture that cannot be sampled (a `INVALID_OPERATION`/feedback warning in the bake), tearing at door frames on rough surfaces (then read the distance at the color's level), and whether 2 steps are enough.
- **Docs:** `docs/reflections.md` (box part rewritten, new section "Parallax correction", HDR format, memory numbers doubled, cvar table, debug modes 3 and 5, code list), `README.md` feature line; JSDoc of `ProjectionBox`, `GrowBoxes`, `EnvProbe.boxMins`/`boxMaxs`, `EnvProbes.bind`, the baker's probe format, the compose shader header.
- **Follow-up (2026-12-07), from a screenshot of a zigzag wobble on rough floors and walls:** the distance is now read at the color's mip level (`lod * maxLod`), not at level 0 (`PARALLAX_LOD` removed; debug mode 5 still reads level 0). Not confirmed on a GPU: if the pattern stays, check `r_envprobe_parallax 0`; if it vanishes the refinement is still at fault (try one step), if not it is the surface's normal map.
- **Follow-up 2 (2026-12-07), reverted:** flattening the reflection normal toward the surface normal (`r_envprobe_bump`) did not change the zigzag. It follows the polygon edges, so the cause is not the normal map's content; still open.

### Review and planning of Phases 13 to 16 (2026-12-07)

- **Shipped:** no code. The review (Context, "Review of Phases 0 to 12"), the decisions, design R to U, Phases 13 to 16 and
  their documentation and testing entries; `## Status` rewritten. The plan change is uncommitted unless the log below says
  otherwise.
- **How:** reading the code, and a scratch script (session scratchpad, not in the repo) that runs `EnvProbePlacement` and
  `BrushEnvProbeWorld` with a `ClientCollision` over the loaded BSP in Node: the seam metric, shared faces, coverage, the
  leak share and list sizes of the alternatives. Phase 15 rebuilds it as `scripts/measure-probe-seams.mts`.
- **Verification:** no browser run and no GPU (none asked for in that session). The zigzag's cause is inferred from the
  measurements; `r_envprobe_debug 2` at the screenshot's spot would confirm it.

### What actually shipped in Phase 13 (2026-12-07)

- **Shipped** (committed on branch `reflections`, 2026-12-07; no id1 change):
  - **F0 gate (4):** `include/brush-shading.glsl` runs the reflection block only `if (reflectionAmount > 0.0 &&
    uReflectivity > 0.0)`.
  - **Horizon (6):** `include/specular.glsl` gains `HORIZON_FADE` 1.3, `HORIZON_MARCH_LIFT` 0.02 and
    `horizonOcclusion(R, faceNormal)` (Russell's fade, squared). `brush-shading.glsl` multiplies `reflectionWeight` by it
    and marches SSR along `R` bent above the face's plane. The probe is still sampled along the unbent R (only its weight
    fades).
  - **SSR gates (5):** `include/ssr.glsl` gains `ssrRoughnessFade` (shared with the confidence term, which used the same
    smoothstep inline), `ssrWorthMarching(weight, roughness, threshold)` and `SSR_MIN_WEIGHT_ENTITY` 0.04. Callers:
    `brush-shading.glsl` (weight × horizon, `SSR_MIN_WEIGHT`), `turbulent.frag` (Fresnel at `LIQUID_ROUGHNESS`),
    `entity-lighting.glsl` (`(fresnel - ENTITY_F0) × strength × r_envprobe_entities`, `SSR_MIN_WEIGHT_ENTITY`).
  - **Bloom terms in the bake (7):** `brushBloomDlightScale()`/`brushBloomSpecularScale()` exported from
    `models/BrushModelRenderer.ts`, 0 while `EnvProbeBaker.baking`; all six uniform sites use them (no other reader of
    the two cvars is left). `EnvProbeBaker.baking`'s JSDoc lists them; `ReflectionHistory`'s class comment states the
    history's over-brightening and why it stays.
  - **Glints by coverage (8):** `EmissionMeter.Measure` returns `EmissionMeasurement { emission, coverage }`
    (`GLOW_TEXEL_THRESHOLD` 0.02 on the luminance of a texel). `GlintFace.coverage`; `GlintSource.coverage` (new, for the
    listing: glowing area ÷ face area of a cluster, the skin's coverage for a model); `MergeFaces` weights center, normal,
    emission and the merge radius limit by the glowing area; model sources `radius × √coverage`, at least 2;
    `r_envprobe_glint_list` prints the coverage. `glints.glsl`: D at the material's alpha × `(alpha / alphaWide)²`,
    visibility keeps `alphaWide`; the comment says why and that the peak calibration still holds.
- **Deviations:** the emission per glowing texel divides the sum of **all** texels by the glowing count (the plan: "the
  mean over the glowing texels only (the old mean ÷ coverage)"; the two differ by the faint texels under the threshold).
  This is the plan's parenthesis taken literally, so the power stays exact. `GlintSource` got a `coverage` member so the
  listing can print it (the plan named only `GlintFace`). The test of the meter went into a new
  `test/renderer/emission-meter.test.ts` (one file per module) instead of `glints.test.ts`.
- **Tests:** new `emission-meter.test.ts` (a quarter glowing → coverage 0.25 and the glowing emission; faint texels keep
  their power; nothing glowing → 0 and black; one texel → 1/1024; the cache returns the same record and a new bias
  draws). `glint-sources.test.ts`: the old test "a tenth of the texels glow gives a tenth of the light" replaced by the
  coverage radius test, a merge by glowing areas (area and power), coverage 0 dropped. `glints.test.ts`: a face at
  coverage 0.25 has a quarter of the area; a model source shrinks by √coverage down to 2. `brush-model-renderer.test.ts`:
  the two functions and a world turbulent pass (`beginWorldTurbulentPass`) write the cvar values outside a bake and 0
  inside (only that one of the six sites is driven; the others go through the same functions). The GLSL changes compile
  and link under glslang (`shader-library.test.ts`). ESLint clean on every touched file, `npm run typecheck` zero,
  `npm test` 3713 of 3713.
- **Verification (2026-12-07, one headless run, developer's go):** Chromium on **swiftshader** (software GL, not the real
  GPU), hw_doom on the Hellwave dedicated server already running on port 3000, the watch build's `dist/browser/` (checked
  newer than every source file, so it held the working tree). Results:
  - **Every program compiled and linked**; no shader, `renderer-init` or page errors. Noise only: about 80 resource 404s
    (not identified), the master server on 8787 refused (not running), swiftshader's ReadPixels stall warnings.
  - **`r_envprobe_glint_list` prints the coverage column**, all values in 0..1 and mostly under 1: LITE4 0.938 (radius 6.2),
    FLAT_TLITE6_1 0.109 (radius 22.3, emission 0.91 0.76 0.67), FLAT_CONS1_1 0.127, `+0basebtn` 0.110, COMPTALL 0.009
    (radius 4.9). Sources are smaller and brighter as designed.
  - **Grazing floor shots** (camera z 28 to 30, pitch 0 to 3; screenshots in that session's scratchpad, not kept): a
    glossy tiled floor shows a soft reflection of the lit panels, no sparkle, no black or NaN pixels; a rusty corner clean.
    **No before/after pair**, so "the sparkle is gone" is not proven, only "nothing broke".
  - **Oddity to check:** the `r_envprobe_debug 1` shot of the rusty corner looked identical to the normal view (the
    agent compared only that one pair). Either the surface had no probe bound (debug draws only where
    `uProbeOrigin.w > 0.5`), or the cvar did not reach the shader. Check on the real GPU in Phase 14's pass, which needs
    debug 1 anyway.
  - `r_speeds 2` (software GL, CPU-side only, 1.7 to 1.9 fps): 359 draws, 3136 tris, 1712 texture binds; `env probes`
    about 46 ms CPU while baking right after load. Says nothing about the SSR march cost.
  - **Still owed on a real GPU** (Phase 16, or Phase 14's pass): a before/after pair of a bumpy floor at a grazing angle
    (Phase 12's commit in a worktree, never by swapping files), a material with `reflectivity 0`, the view model under a
    lamp (glints), `r_speeds`/`gpu-bench` with the view model filling the screen (fewer marches), a lamp's highlight in a
    probe at its true brightness.
- **Docs:** `docs/reflections.md` (the bake's `baking` readers, the F0 gate and the horizon fade under "Reflections on
  surfaces", where SSR runs and its gates, what the history over-brightens, the meter's coverage, glowing area of
  sources, the listing's coverage column, Karis in "Glints", the known limit about the history); JSDoc of
  `EmissionMeter.Measure`/`EmissionMeasurement`, `GlintFace`, `GlintSource`, `EnvProbeBaker.baking`,
  `ReflectionHistory`; the `sphereLightSpecular` comment; N's inline note in this plan.
- **Left open:** `SSR_MIN_WEIGHT_ENTITY` and the horizon constants are judged in Phase 16 (`gpu-bench`, the browser).
  Nothing half-finished.

### Review of the look and planning of Phase 14 (2026-12-11)

- **Shipped:** no code. "Review of the look (2026-12-11)" and its two decision lists under Context, design V, Phase 14 in
  Phasing, its Documentation and Testing entries, the Goals and Non-goals lines, the cvar table rows, U updated, S and T
  told to carry the static-highlight gate over; phases 14 to 16 renumbered to 15 to 17 everywhere but in the dated logs
  (`## Status` says so). The plan change is uncommitted unless a later log says otherwise.
- **How:** reading `brush-shading.glsl`, `entity-lighting.glsl`, `envprobe.glsl`, `specular.glsl`, `glints.glsl`,
  `MaterialBinder`, `QSMatLoader`, `FrameUniforms` and `BrushModelRenderer.renderWorld`; the mean brightness of the Doom
  pack's specular maps (PIL over `data/hellwave/textures`); FTE's `defaultwall.glsl` and its HL2 plugin for the
  conventions. The developer's uncommitted keys in `data/hellwave/materials` were read, not changed.
- **Verification:** no browser run and no GPU. The numbers in the review are computed from the shader formulas and the
  maps' means, not measured on screen; Phase 14's look session is where they meet the picture.

### What actually shipped in Phase 14 (2026-12-11)

- **Shipped** (committed on branch `reflections` with the developer's go, 2026-12-11, with its follow-up; no id1 change;
  the planning before it is `b9a6d0a4`):
  - **Material data:** `Materials.ts` loses `DEFAULT_REFLECTIVITY` and `BaseMaterial.reflectionFloor`, gains
    `PBRMaterial.reflectMask` (freed in `free()`); the JSDoc of `roughness`, `reflectivity`, `lightSpecular`, `specular`
    and `DEFAULT_ROUGHNESS` says what each does now. `QSMatLoader.ts`: `MaterialDefinition.reflectmask`, no
    `reflectionFloor`; the texture loop runs over `MATERIAL_TEXTURE_LAYERS` (qsmat key → `PBRMaterial` property, so
    `reflectmask` lands in `reflectMask`); a file with `reflectionFloor` loads and ignores it.
  - **Cvars:** `RendererCvars.ts` gains `r_envprobe_reflectivity` (0) and `r_envprobe_roughness` (0.577), both archived,
    where `r_envprobe_reflection_floor` was; `r_envprobe_glints` defaults to 0.
  - **Binding:** `MaterialBinder.#bindPBR` binds `reflectMask ?? specular ?? black` on `tSpecular` and writes
    `uReflectMask`; `#bindQuake` writes `uReflectMask` 0 before its early return; `#bindSurfaceParameters` takes
    roughness and reflectivity from the key, else from the cvar clamped (0.05 to 1, 0 to 1); `uReflectionFloor` is gone.
  - **Frame uniform:** `FrameUniformOverrides.staticHighlight`, `false` in `ENV_PROBE_BAKE_UNIFORMS`; `FrameUniforms.Upload`
    writes `uStaticHighlight` next to `uSSR`. Listed in `ShaderPrograms.ts` for `brush`, `brush-refract` (with
    `uReflectMask` in place of `uReflectionFloor`), `alias`, `mesh`, `player`, `skeletal`.
  - **Shaders:** `specular.glsl`: `DIELECTRIC_F0`, `ggxSpecular`, the fallback comments on `ggxLobe`/`GGX_REFERENCE_ALPHA2`.
    `brush-fragment-inputs.glsl`: `uReflectMask`, `uStaticHighlight` in, `uReflectionFloor` out. `brush-shading.glsl` per
    V's table (`reflectionMask`, `highlightMask`/`highlightF0`, `dynamicSpecular` through `ggxSpecular`, the static
    highlight only where `staticHighlight`). `entity-lighting.glsl`: the dynamic highlight is `ggxSpecular` at `ENTITY_F0`
    (now `DIELECTRIC_F0`), the no-probe branch × `uStaticHighlight`. `entity-vertex.glsl`, `brush-vertex.glsl`: the dynamic
    light's direction fixed (below).
  - **View file:** `scripts/renderer-capture/views/hw_doom-reflections.json`, the nine views of the look session with
    "probes on" and "probes off", for `gpu-bench` and Phase 17's session.
  - **Hellwave materials** (`data/hellwave`, its own repo, uncommitted, with the developer's go after the headless look;
    only `reflectivity` changed and `reflectionFloor` removed, the other keys kept; **not seen on screen yet**):

    | Material | `reflectivity` before | after | Why |
    | --- | --- | --- | --- |
    | FLAT_FLAT5_4 | 0.67 | 0.06 | Polished floor (U: 0.04 to 0.08 at a low roughness); 0.67 blew out at a grazing angle. Roughness 0.25 kept. |
    | STARTAN3 | 0.33 | 0.04 | Painted panels (U: 0.02 to 0.05). Roughness 0.67 kept: a wash, no picture. |
    | STARG3 | 0.33 | 0.04 | As STARTAN3 (the same maps). |
    | SUPPORT3 | 0.33 | 0.05 | No specular map, a painted support; `reflectionFloor` 0.05 removed. |
    | METAL | 0.33 | 0.33 | Kept: metal, though under U's metal range (0.5 to 1), for the developer to judge; `reflectionFloor` 0.05 removed. |
    | DEV_GLASS | 1.0 | 0.6 | About its old strength (the mask at 1 made it 1.7 times as strong); `reflectionFloor` 0.3 removed. |

- **Deviations:**
  - **The dynamic light's direction** (V asked to check the uniform): `uDynamicLightVec` is the light's position, so
    `normalize(worldPos - uDynamicLightVec)` lit the far side. Fixed in both vertex chunks with the developer's go (Context,
    decisions of 2026-12-11). This changes the diffuse light of dynamic lights on models and brush entities, not only the
    new highlight; with `r_envprobe 0` it is the one intended difference from the old picture.
  - **`ggxSpecular`'s half vector** is `halfSum / max(length(halfSum), 1e-4)`, not `normalize(L + V)`: no NaN where the
    light is straight behind the eye (`shader-chunks`, rule 3).
  - **The static highlight** is `ggxLobe4(…) × float(staticHighlight)`, not computed only when needed: a branchless factor
    (`shader-chunks`, rule 1); the lobe is cheap math with no texture read.
  - **The loader's test** went into `bsp38-loader.test.ts`, where the existing `QSMatLoader.load` tests live (the plan
    allowed "or the loader's test").
  - **No "`uReflectionFloor` nowhere" test:** it would only fail if someone added the name back on purpose (a copy of
    this change, `.claude/rules/unit-tests.md`); the declared-means-listed invariant already covers the lists.
  - **The before build** came from a copy of the tree with the 12 changed source files restored from `b9a6d0a4` (code as
    at `ce5dab12`), not a `git worktree`; the live tree was never touched, which is what the rule protects.
  - **`README.md`** dropped glints from the reflections line (V said "if it names glints": it did).
- **Tests:** `material-binder.test.ts`: the mask on the specular unit with `uReflectMask` 1 (the material has both
  keys), the specular map and 0 without a mask, a Quake material after a masked one writes 0 with and without a deluxemap;
  the cvar stand-ins clamped for Quake and PBR materials; a key wins over the cvar, also `reflectivity` 0 against a cvar of
  0.1; `environmentLight` without the floor. `bsp38-loader.test.ts`: a `reflectmask` image lands in `reflectMask` next to
  the specular map, a `reflectionFloor` key is ignored and the other keys still apply. `frame-uniforms.test.ts`: a probe
  bake writes `uStaticHighlight` 0, the frame's own view 1. `shader-programs.test.ts`: `uStaticHighlight` on the six lit
  programs, `uReflectMask` on the brush programs. `qsmat-surface-parameters.test.ts`: the floor tests out, the clamp tests
  on `environmentLight` only. `renderer-init.test.ts`: the cvar order. The glint tests already set `r_envprobe_glints`
  themselves. Every program compiles and links under glslang (`shader-library.test.ts`). ESLint clean on every touched
  file, `npm run typecheck` zero, `npm test` 3718 of 3718.
- **Verification (2026-12-11, headless on the real GPU, the developer's go, one run at a time, no build next to one):**
  - **Setup:** two production builds (`VITE_GAME_DIR=hellwave VITE_BASE_DIR=librequake`) into scratch folders, before
    (bundle checked to hold `uReflectionFloor`) and after (`uStaticHighlight`); the dedicated server
    (`dist/dedicated/dedicated.mjs -basedir librequake -game hellwave -port 3000`) started for the session and stopped
    after it. A scratch script on `harness.mjs` (`--use-angle=vulkan`, `?serverthread`, the player placed at each view,
    1280×720) took one shot per view and setting: normal, `r_envprobe_debug 1` (with `sv_cheats 1`), `r_envprobe 0`, the
    global test (`r_envprobe_reflectivity 0.04`, roughness 0.3), and `r_envprobe_size` 128 against 64 at the end. The views
    are the file above. ANGLE on Vulkan, AMD Radeon 890M (RADV).
  - **Both builds:** every program compiled and linked, no page or shader errors, 64 probes baked (16.3 MB).
  - **Mean difference of the gray values, before against after** (0 to 255):

    | View | normal | debug 1 | probes off |
    | --- | --- | --- | --- |
    | glass-spot | 10.0 | 9.2 | 0.6 |
    | glass-pane | 12.9 | 5.3 | 0.1 |
    | flat5-floor | 18.5 | 6.5 | 0.1 |
    | flat5-grazing | 28.9 | 8.7 | 0.1 |
    | metal-a | 1.1 | 1.7 | 0.0 |
    | metal-b | 1.4 | 0.8 | 0.0 |
    | support3 | 1.5 | 1.4 | 0.9 |
    | starg3-wall | 8.7 | 4.1 | 0.1 |
    | startan3-wall | 8.8 | 3.4 | 0.0 |

    `r_envprobe 0` gives the old picture back (the 0.6 and 0.9 not looked into: lights flicker and pickups spin between
    runs, `docs/browser-verification.md` §9).
  - **Seen:** METAL lost its sparkling lightmap highlights and reads matte, with no picture of the room in it (a dark room,
    roughness 0.33). FLAT_FLAT5_4 at 0.67 reflects far more strongly, blown out to white near the door's light at the
    grazing view, with an arc-shaped edge near the door (a probe's box or SSR's edge, not identified): too strong, as the
    review predicted (about 20 times). In the glass-pane view the floor shows a sharp reflection of the wall's light.
    STARG3 and STARTAN3 at roughness 0.67: a faint wash, almost as before. The global test put faint reflections on
    SUPPORT3's walls. Size 128 showed no visible gain over 64 on the FLAT_FLAT5_4 floor. No black or NaN pixels.
  - **Phase 13's oddity explained:** `r_envprobe_debug` is a cheat; without `sv_cheats 1` the console refuses it ("Cheats
    are not enabled on this server."), so Phase 13's debug 1 never reached the shader. With `sv_cheats 1` debug 1 differs
    from the normal view at every view, in both builds. Nothing to fix.
  - **Runs that went wrong:** the first after-run stopped at `r_envprobe_list`: `harness.mjs`'s `createConsole` looks for
    the echo in the last six console lines, and the listing pushes it out (the script then typed that command without the
    check). The first complete after-run switched `r_envprobe_size` 128 → 64 in the middle, which changed the views after
    it (whiter probes); it was run again with the size step last, and the table is from that run.
  - **Not checked:** a dynamic-light highlight, and the fixed direction, on screen (no dlight in any view: a rocket or
    muzzle flash next to a model and a door); DEV_GLASS (not on hw_doom); a `reflectmask` image (no material has one; unit
    tests only); the new material values (set after the look); `gpu-bench` (V: not needed by default; the global test's
    SSR cost unmeasured); the developer's own browser look (V's session step 2).
- **Docs:** `docs/qsmat-format.md` (`specular`, the new `reflectmask`, `roughness`, `reflectivity`, `lightSpecular` rows,
  `reflectionFloor` out, a FLOOR_TILE example with a mask); `docs/reflections.md` ("Reflections on surfaces" rewritten as
  V's table, the bake without static highlights, SSR on what reflects, models' dynamic highlight, glints parked, the cvar
  table, the known limits: matte without `reflectivity`, no dynamic highlight on the world); `README.md` (the reflections
  line); the JSDoc listed under `## Documentation`.
- **Left open:**
  - The six materials' values: the developer's own look, then Phase 17 (Open questions).
  - The arc-shaped edge on FLAT_FLAT5_4 at the grazing view: look again at the new value before chasing it. (Found
    and fixed the same day: "Follow-up to Phase 14: the white floor".)
  - Right after `r_envprobe_size 128` → 64 the probes looked whiter, chrome-like in debug 1 (a re-bake in progress, or
    storage re-created wrong). Phase 15 replaces the storage with the atlas: check there that a size switch re-bakes
    cleanly.
  - `createConsole`'s echo check fails for a command with a long output; worth a fix when the harness is next touched.
  - Nothing half-finished.

### Follow-up to Phase 14: the white floor (2026-12-11)

- **Found by the developer** in their own browser at the new values: a jagged white blob on a reflecting floor in front
  of a distant doorway (FLAT_FLAT5_4 at 0.06). The headless look's "arc-shaped edge" at flat5-grazing was the same thing.
  Their toggles at the spot: `r_ssr 0` and `r_bloom_specular_strength 0` removed it, `r_envprobe_debug 1` (probe only, no
  SSR) too, `r_envprobe_parallax 0` changed nothing.
- **Cause, two faults that feed each other** (both older than Phase 14, which only made the floor reflect strongly):
  1. **SSR hit the floor it left.** The history is half resolution and keeps the nearest depth of four texels, so a floor
     at a grazing angle reads up to about a texel's size (in height) closer than it is; a ray rising just above it
     counted as behind it. The bump map's spread of ray angles makes the edge jagged. `docs/reflections.md` claimed a
     surface never hits itself.
  2. **The history doubled reflections.** It adds the emissive output back at `r_envprobe_emissive` (3), and the brush
     programs wrote highlights, reflections and dynamic light into it at 0.33 also with bloom off (the default), when
     nothing but the history read them. A reflection read back through SSR came back 1 + 0.33 × 3 ≈ 2 times as bright,
     so the floor reflecting itself had a loop gain of 2 × Fresnel: above 1 at grazing angles, it ran away to white.
- **Shipped** (committed with Phase 14):
  - `models/BrushModelRenderer.ts`: `brushBloomDlightScale` and `brushBloomSpecularScale` return their cvar only while
    `r_bloom` is on and no bake runs (`brushBloomTermsWritten`, JSDoc says why), else 0. All six uniform sites, liquids
    included, go through them. `RendererCvars.ts`: the two cvars' descriptions say "only while r_bloom is on".
  - `include/ssr.glsl`: `SSR_PLANE_TEXELS` 2; `ssrDepthGap` also returns the point's view depth; `ssrOnOwnPlane`
    rebuilds the scene point the history shows (along the history camera's ray, at its depth) and tests its distance
    from the reflecting surface's plane against two history texels at that depth (a texel's height there is
    `2 × depth / (P[1][1] × rows)`, the size the LOD already used). `traceScreenSpaceReflection` takes a `planeNormal`:
    a hit on the own plane does not count and the march goes on; the refined hit is tested again in `solid`. Callers:
    `brush-shading.glsl` and `turbulent.frag` pass the face normal, `entity-lighting.glsl` `vec3(0.0)` (a model has no
    plane; the tolerance is then 0 and nothing matches).
- **Decision taken along the way (veto if you disagree):** the bloom terms are skipped with bloom off rather than kept
  out of the history by a third scene attachment (every scene program would write a third output). With bloom on, the
  over-brightening stays a documented limit; the plane test removes its runaway on a single floor, two facing reflectors
  can still run away.
- **Tests:** `brush-model-renderer.test.ts`: the existing two run with bloom on; new: with bloom off a world draw writes 0
  to both scales (the regression). The GLSL compiles and links under glslang. ESLint clean on the touched files,
  `npm run typecheck` zero, `npm test` 3719 of 3719.
- **Verification:** none on a GPU yet. The developer's check: reload, stand at the doorway; the blob should be gone with
  bloom off, and with `r_bloom 1` too if the plane test holds (bloom on brings the doubling back, so a blob then means
  the floor still hits itself).
- **Docs:** `docs/reflections.md` (the march's plane test, what the history holds with bloom off and on, the liquid
  paragraph, the known limits).
- **Left open:** the history with bloom on (a third attachment, if it ever matters); a reflection close to where a wall
  meets the reflecting floor falls back to the probe over two history texels' height.
- **Then, ghosts on a ceiling and flicker while moving** (the developer, same day): a FLAT_FLAT5_4 ceiling (the flat is
  on walls, floors and ceilings in hw_doom, and reflects everywhere since Phase 14) showed dark, smeared copies of the
  stairs and railings of the room ahead, and SSR flickered as the camera moved. **Cause:** `ssrDepthGap` read the
  history's depth with `textureLod(…, uv, 0.0)`, and the history's filter is linear (for the color's cone), so between
  a near and a far texel the depth was a blend: a surface that is not there, along every silhouette, which rays hit and
  whose position shifted with every sub-texel move of the camera. **Fix:** the depth is one texel's, `texelFetch` at
  the clamped texel of `uv`; the color is still read filtered at the cone's level. Compiles and links under glslang;
  `docs/reflections.md` (the march) says why. **Not seen on a GPU yet:** the developer's check.
- **Then, ripples on floors at a flat angle** (the developer, same day, after the two fixes above): thin, wavy lines
  across a reflecting floor near a bright reflection, always at a grazing view. Not the material: FLAT_FLAT5_4's normal
  and specular maps are even noise (64², no cracks or lines). **Cause:** the march counted a hit only when a step's end
  lay less than `SSR_THICKNESS` (32) behind the scene. Steps grow past 32 units from step 10 on (162 units out), and a
  ray reflected at a grazing angle travels hundreds of units before it meets a wall: whether a step's end landed inside
  the 32 units behind the wall depends on the distance, so neighboring floor rows alternated between SSR and the probe,
  in bands whose edges the bump map made wavy. A scratch simulation of the march in a side view (a floor, a wall 900
  units away, the half-resolution nearest depth; not kept) gave alternating bands of hits and misses for floor points
  300 to 900 units out with the old rule, and hits throughout with the new one. **Fix** (`include/ssr.glsl`,
  `traceScreenSpaceReflection`): a candidate is a step that goes from in front of the scene to behind it, however
  long, or ends less than `SSR_THICKNESS` behind after the ray was hidden (the old rule); each candidate is narrowed
  down (the four binary steps moved into the march) and is a hit when the narrowed point is less than `SSR_THICKNESS`
  behind and not on the own plane, else the march goes on. `solid` lost its plane factor (tested before a hit counts).
  Cost: 5 more history reads per candidate. Compiles and links under glslang; `docs/reflections.md` (the march, the
  cost). **Not seen on a GPU yet:** the developer's check. Still possible after it: flicker from the lack of any
  temporal filtering, and SSR's edge against the probe where the two differ in brightness (the edge fade, the march's
  end).
- **Then, the developer asked for less reflectivity** in `data/hellwave/materials/doom.qsmat.json` (uncommitted, as
  before; their own `lightSpecular` 0.125 on FLAT_FLAT5_4 kept; `test.qsmat.json`'s DEV_GLASS 0.6 not touched):
  FLAT_FLAT5_4 0.06 → 0.03, STARTAN3 and STARG3 0.04 → 0.02, SUPPORT3 0.05 → 0.03, METAL 0.33 → 0.2. F0 is the head-on
  strength: at a grazing angle the Fresnel still rises toward 1 − roughness (0.75 on FLAT_FLAT5_4), so a floor that
  is too strong there needs a higher roughness, not a lower F0.
- **Then, flicker while moving, a first fix** (2026-12-11, committed with the developer's go as its own commit after
  Phase 14's): two causes of shimmer on bumped reflective floors and water that do not need anything kept over frames.
  - **Footprint-aware mip:** `ssrPixelSpread(direction)` (`include/ssr.glsl`) measures, with derivatives, how far the
    reflected directions of neighboring pixels point apart; `traceScreenSpaceReflection` takes it as `pixelSpread` and
    the cone is `travel × max(roughness × SSR_CONE_SPREAD, pixelSpread)`, so a bumped pixel reads the mip of the area its
    rays cover instead of one sharp spot that changes with every move. Callers (`brush-shading.glsl`,
    `entity-lighting.glsl`, `turbulent.frag`) take it before their per-fragment march branch (derivatives are undefined
    in divergent control flow).
  - **Firefly-weighted downsample:** `reflection-history.frag` averages its 2×2 texels weighted by 1 / (1 + luminance)
    (Karis), so one bright texel no longer owns a block and its mips.
  - New chunk `include/luminance.glsl` (`LUMINANCE_WEIGHTS`), shared by `bloom-metric.frag`, `reflection-history.frag`
    and `envprobe.glsl`; `docs/shader-chunks.md` lists it and `ssr.glsl`. `docs/reflections.md` (the history, the blur).
  - **Tests:** GLSL compiles and links under glslang; `npm test` 3721 of 3721, `npm run typecheck` zero, ESLint clean.
  - **Verification:** the developer's own look: it took away part of the flicker, not all. What is left is the subject
    of Phase 14b (W).

### Phase 14b, step 1: attribution (2026-12-11)

- **Before it:** the first fix (footprint-aware mip, firefly-weighted history, `luminance.glsl`) committed as
  `5170266b` with the developer's go, logged under "Follow-up to Phase 14"; the unrelated `reset` console command that
  was in the tree went in on its own as `f2e40cab` (the developer's choice). Section W and the phase written.
- **Shipped** (uncommitted, branch `reflections`): `ssr.glsl`: `SSR_DEBUG_CONFIDENCE` (6), `SSR_DEBUG_COLOR` (7),
  `ssrDebugColor(mode, marched, hit, gamma)`. `brush-shading.glsl` keeps the march's result and whether it ran
  (`ssrMarched`, `ssrHit`) and shows it in modes 6 and 7; `turbulent.frag` the same, opaque, after the refraction.
  `r_envprobe_debug`'s description (`RendererCvars.ts`) and `docs/reflections.md` (cvar table, the debug paragraph).
  No program's uniform list changed (`uEnvProbeDebug` was already listed in both).
- **Tests:** `shader-library.test.ts` and `shader-programs.test.ts` pass (glslang present: every program compiled and
  linked). ESLint clean on `RendererCvars.ts`. No unit test for the debug views: they are a GLSL switch on a uniform,
  nothing in TypeScript changed but a string.
- **Verification:** none yet. **Waiting for the developer's look** at 6 and 7 while moving (W, step 1). No GPU run was
  made.
- **Left open:** steps 2 to 5 of Phase 14b. Models have no debug 6 and 7 (as 1 and 2).
- **The developer's look (2026-12-11):** `r_envprobe_debug 7` flickers strongly; 6 "only a bit wobble, but no flicker
  at all". **The hit test is not the cause; the read is.** That rules out the reason for fork 1 (its point was the
  hit/miss flips) for now. A flickering read with a steady confidence still has three possible causes, and fork 2 fixes
  only the first: (a) the history's picture itself crawls (aliasing of the half-resolution capture and its box mips
  under sub-texel camera moves); (b) the landing point jitters (the refined point is a step / 16 at the far steps; the
  wobble in 6 hints at it, through `solid`, which depends on the gap at the landing point); (c) the mip level jumps
  (`ssrPixelSpread` from derivatives of a bumped direction). So two more views before picking:
  `r_envprobe_debug 8` (where the hit landed, world-space bands of 32 units) and `9` (the mip level, gray), same
  chunk, `ssrDebugHitPosition` and `ssrDebugLod` set by `traceScreenSpaceReflection` (uncommitted, compiles and links
  under glslang, ESLint clean, cvar description and docs updated). **Waiting for the developer's look at 8 and 9.**
  Reading: 8 crawls → (b): more refinement steps or a refinement in history texels (cheap, no memory); 9 jumps → (c):
  smooth the spread (the face normal's spread plus the normal map's variance, W fork 5); both hold → (a): fork 2.
- **Then (2026-12-11): the developer looked at 8 and 9: "none of them is jumpy".** The confidence, the landing point and
  the mip level hold; only the color read flickers. **The history's picture is the cause: fork 2 of W, built.**
  - **Shipped** (uncommitted, branch `reflections`):
    - `reflection-history.frag`: after the weighted halving, when `uTemporalBlend` > 0 (a uniform, so the branch is
      coherent): the range (min, max) of the 4 × 4 source texels around the block; the block's center taken back to
      the world by its nearest depth and the frame's camera (`uViewOrigin`, `uViewAngles`, `uPerspective`), projected
      with the last capture's (`uHistory*`, which `FrameUniforms` already writes: the last capture's camera, until the
      capture copies the new one); `previousMatches`: any of the four texels of the bilinear read holds the point's
      depth within `TEMPORAL_DEPTH_TOLERANCE` (5%), on the picture, with data; the last color clamped to the range;
      the two blended with weights (1 − keep) and keep, each / (1 + luminance). The alpha stays this frame's depth.
      `litTexel` factored out of the loop.
    - New chunk `include/view-projection.glsl` (`worldToView`, `viewToClip`, `viewDepthToWorld`); `ssr.glsl`'s
      `ssrDepthGap` uses the first two (the same math, now in one place).
    - `ReflectionHistory.ts`: two targets (`reflection-history-0`, `-1`) that take turns; `#latest` is the one the
      shaders get (`bindForFrame`), the capture writes the other and reads `#latest` as `tPrevious`;
      `TEMPORAL_BLEND` 0.9, written as `uTemporalBlend` when the last capture is valid (not after a map change,
      resize, `r_ssr` off, GL restart) and `r_ssr_temporal` is on, else 0. `Forget`/`Shutdown` cover both targets.
      Class JSDoc.
    - `RendererCvars.ts`: `r_ssr_temporal` (1, archived), after `r_ssr`. `ShaderPrograms.ts`: the program's new
      uniforms and `tPrevious`.
    - A probe bake does not capture, so it neither writes nor reads the history (unchanged).
  - **Tests:** `reflection-history.test.ts`, "blending with the last capture": nothing kept on the first capture, 0.9
    after it; nothing after a map change, after a resize, with `r_ssr_temporal` 0 (and 0.9 again once on); the pass
    reads the texture the shaders were given and writes the other, the two alternating. `renderer-init.test.ts`: the
    cvar order. glslang compiles and links every program. ESLint clean, `npm run typecheck` zero, `npm test` 3726 of
    3726.
  - **Docs:** `docs/reflections.md` (the history paragraph: the blend and why, the cost, the cvar table),
    `docs/shader-chunks.md` (`view-projection.glsl`). No `README.md` change (the reflections line does not go into
    this detail).
  - **Verification:** none on a GPU yet. **Next: the developer's look**, `r_ssr_temporal` 0 against 1 while moving over
    the same floor and water, and `r_envprobe_debug 7` with 1 (it should hold). Watch for ghosts behind a moving door or
    monster in a reflection, and smearing at a fast turn. Then, with the go, one `gpu-bench` with `r_ssr_temporal` 0
    and 1 (`views/hw_doom-reflections.json`) and the section `reflection history` in `r_speeds 2`.
  - **Left open:** the look and the cost above; tuning `TEMPORAL_BLEND` and `TEMPORAL_DEPTH_TOLERANCE` after the look;
    the debug views 6 to 9 stay (documented). Then the commit of Phase 14b, with the developer's go.
- **Then (2026-12-11): "still there", the developer's repro: hw_doom, player origin (−833.4, −1403.3, 24), angles
  (2.6, 338.3, 0), moving the view in `r_envprobe_debug 7`.** A scratch repro (not kept in the repo:
  the session's scratchpad, `ssr-flicker/repro.mjs`) on the developer's watch build and dedicated server, headless
  Chromium on the real GPU (ANGLE Vulkan, Radeon 890M), 1280×720, MSAA 4, game paused, camera pinned and turned
  (or strafed) by a fixed step per frame; flicker measured as the mean absolute second difference over time
  (|f(t+1) − 2f(t) + f(t−1)|, 0 to 255; steady motion adds little, frame-to-frame changes add a lot), of the picture and
  of the history read back after each capture. Two runs, one after the other.
  - **The temporal blend works on the history:** its own flicker drops about 5 times with `r_ssr_temporal 1` (slow
    turn: 0.00045 → 0.00008 relative to its mean; strafe 2 units a frame: less, 0.054 → 0.048 absolute).
  - **Debug 7 reads itself.** The history is captured from the screen, so in 6 to 9 it holds the last frame's debug
    picture (dark blue, black, the debug colors of the floor itself), and 7's hit color is that, not the lit scene:
    a one-frame feedback loop. 6, 8 and 9 depend only on depth (never changed by the debug views) and are valid;
    **7 is not a measurement of what the lit view reflects.** Still camera: 7 holds (0.0002), so the loop does not
    oscillate on its own; it amplifies small changes of the hit under motion into full-contrast changes (dark blue
    against a glow). Its flicker sits on the far floor where rays hit and on the ceiling's reflection of the floor.
  - **The lit view at this spot:** turning 0.25° a frame, SSR off 4.02, on without blend 4.06, on with blend 4.11;
    strafing 2 units a frame 8.38, 8.39, 8.35 (motion dominates; SSR adds about 0.1 of 255). Four consecutive frames
    of the far floor with SSR off and on look alike: at FLAT_FLAT5_4's `reflectivity` 0.03 SSR's share is small there.
    `r_bloom 0` in the run (the default); the developer's own settings (bloom, MSAA, resolution, texture mode) unknown.
  - **Not done:** the difference image of the script came out blank (a script bug, the numbers are from the same maps);
    water and other spots; bloom on.
  - **Open, for the developer:** whether the *lit* view (debug 0) flickers to their eye at that spot and where (floor,
    ceiling, water), and their bloom setting; what to do with debug 7 (document that it reads the debug picture,
    remove it, or make the history skip debug frames).
- **Then (2026-12-12): the developer's second repro: turning from (−0.9, 334.2) to (−1.4, 347.1) in debug 7, "the
  reflection will pop out and almost completely go away again".** Two more scratch runs (`ssr-flicker/sweep.mjs`, same
  setup, the player at the first repro's origin, which the developer did not restate):
  - **14 still steps** (20 frames settled each), lit view with SSR off and on, debug 6 and 7: no step differs from its
    neighbors in any setting; SSR's share of the lit floor (mean |on − off| over the floor) 0.07 to 0.08 of 255 at
    every step, a faint reflection of the far lamps. Debug 7 is dark everywhere even where 6 is confident: its rays
    read the dark blue debug picture (the self-reference above).
  - **Continuous**, there and back over 97 frames (about 0.27° a frame), every sixth frame kept: debug 7 with bloom
    off and on, the lit view with bloom on and off: no pop at quarter size in any of them.
  - **Not reproduced.** Every run had the game paused (`pause`): lightstyles, the probe swaps they cause
    (`EnvProbeBaker.#showKnownBake`) and moving things are frozen. The order of a bake and the frame's uniforms was
    checked and is right (`EnvProbeBaker.Step` uploads the frame's uniforms after a bake, `R.SetupGL` again).
  - **Next:** the developer turns the same way with the game paused; if the pop is gone, it follows game time (a
    blinking light reflected, a probe swap), not the camera.
- **Committed** (2026-12-12, the developer's go, "call it a day"): debug 6 to 9, the temporal blend,
  `view-projection.glsl`, `r_ssr_temporal`, tests, docs (7's limit written into `docs/reflections.md` and the JSDoc of
  `ssrDebugColor`), and this log. No `gpu-bench` was run; the scratch scripts are not in the repo.
- **Then (2026-12-14): the developer's third report: moving, the highlight on the view model's axe blade goes and comes
  back (three screenshots: bright silver, then dull gray over the whole flat face), "noticeable everywhere on other
  surfaces as well".** A whole face changing at once pointed at a per-draw or threshold decision, not the march.
  - **Cause (from the code, not measured):** `ssrWorthMarching` was a hard switch: below the weight threshold the
    probe alone, above it the screen hit at full confidence. The two rarely agree (the probe holds lamps at
    `r_envprobe_emissive` 3), so a fragment crossing the threshold jumped. On the blade (alias roughness 0.417) the
    model marches where N·V < about 0.41, the Fresnel there about 0.08, and a flat face crosses all at once as the view
    and the weapon's bob change N·V. On the world, the Doom pack's 0.03 at roughness 0.5 weighs 0.022 head-on against
    0.02 (the roughness fade is 0.74), so the horizon factor of a bumped texel at a grazing angle flips it;
    `FLAT_FLAT5_4` (0.015) marches only past a view-angle contour that sweeps the floor.
  - **Shipped** (uncommitted): `ssr.glsl`: `ssrWeightFade(weight, roughness, threshold)` replaces `ssrWorthMarching`:
    smoothstep from the threshold to twice it; callers march where it is above 0 (the same fragments as before, no cost
    change) and scale the hit's confidence by it (`brush-shading.glsl`, `turbulent.frag`, `entity-lighting.glsl`).
    Debug 6 shows the faded confidence. Docs: `docs/reflections.md` ("Where it runs"), `docs/shader-chunks.md`.
  - **Tests:** `shader-library.test.ts`, `shader-programs.test.ts` pass with glslang (compile and link). No unit test:
    GLSL only.
  - **Verification:** none on a GPU. **Next: the developer's look** at the same spot (blade, walls, floors) while
    moving; compare `r_ssr 0` if a pop is left: if it stays with SSR off, it is the probe side (the view model's leaf
    pair changing under the player, `EnvProbes.bindEntity`), not SSR.
- **Then (2026-12-14): the developer: the view model is fixed; the floor (reflectivity × 10 to see it) still loses
  the lamp's streak while moving** (five screenshots: below the lamp in two, gone in three).
  - **Cause, measured offline:** at roughness 0.6 SSR's confidence is at most 0.26, so the streak is the probe. The
    world's opaque faces are packed into every leaf that lists them, and each copy was drawn with its own leaf's pair
    (`EnvProbes.bindLeaf(program, leaf)` per leaf in `renderWorld`); the copies have the same depth, `LESS` keeps the
    first drawn, and the leafs are drawn front to back from the camera. A scratch script (session scratchpad,
    `pairs/shared-faces.mts`: loads `hw_doom.bsp`, places and assigns the probes as `EnvProbes.NewMap` does, with
    `ClientCollision` over the model) counts 1910 of 11979 faces listed by 2+ leafs, 914 of them by leafs whose pairs
    differ (677 a different primary), 105 of them `FLAT_FLAT5_4`, the floor in the screenshots.
  - **Shipped** (uncommitted): `_buildWorldModelDisplayLists` splits each leaf's opaque chains of a texture by the
    face's probe leaf (the lowest leaf that lists it, `#lowestListingLeafs`, the rule of `AssignBatches`): chains are
    `[texture, first vertex, count, probe leaf]` (`WorldRenderState.cmds` JSDoc); `renderWorld` binds the chain's
    probe leaf, only when it changes. Faces stay in every leaf that lists them (visibility unchanged). `hw_doom`: 8258
    → 9160 chains in the whole map. Shadow and sky passes read only the first three elements, unchanged.
  - **Tests:** `brush-model-renderer.test.ts`, "world faces listed by several leafs": a shared face's chains carry the
    same probe leaf in both leafs, and the split keeps every face in every listing leaf. ESLint clean, typecheck zero,
    `npm test` 3728 of 3728. Docs: `docs/reflections.md` ("Which probe a surface takes").
  - **Verification:** none on a GPU. **Next: the developer's look** at the same floor. Brush entities are not
    affected (one leaf per entity). Left: the `ssrWeightFade` fix above is in the same uncommitted change.

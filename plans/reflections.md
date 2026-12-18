# Reflections: roughness, reflection probes and screen-space reflections

## Status

**Superseded from Phase 15 on by `plans/reflections-rework.md` (2026-12-14),** followed by
`plans/reflections-polish.md`. The developer chose to rework probe selection (per pixel, influence boxes) and SSR (a
screen pass on this frame) instead of continuing Phases 14b to 17. This file keeps the decisions of Phases 0 to 14b
with their reasons, and their measurements. Phases 0 to 14b were committed on branch `reflections` (Phase 13
`ce5dab12`, the planning of Phase 14 `b9a6d0a4`, Phase 14b on 2026-12-12). It replaced the parked
`plans/screen-space-reflections.md` (2026-11-07).

The long version (design, phase logs, file lists) is in git at `fe40fb71`.

**Owed items, closed 2026-12-18:** void, because the rework replaced or removed what they were to check: the
browser passes of Phases 0, 3, 5, 6, 8, 10 and 11, Phase 7's blending, Phase 13's march and glint checks, Phase 2's
handedness (the lookup moved to the atlas, R2), Phase 14's global test and three SSR fixes, the torch sources and the
cost of `r_ssr` (leaf pairs, the per-fragment march against the last frame's history, the tuning cvars and glints are
gone; liquids and models' probes were rebuilt and checked on the GPU in R6, R7 and R9e). Still owed for what exists
today: the dynamic-light highlight and its flipped direction on screen (`9bffff99`, the polish plan's Decisions); a
switched light's re-bake and kept bakes (Phase 4: polish A4; rework R2's log for the size switch that whitened the
probes in Phase 14); specular occlusion's strength and curve (Phase 7, never judged on a real GPU); a material with
`reflectivity` 0 and a lamp reflected at its true brightness and with `r_bloom 1` (Phases 2 and 13); the cost of a
bake face and of `r_envprobe_parallax` (never measured); Phase 12's debug 5 is rework open question 6. The still-owed
items are listed in `plans/reflections-polish.md`, "For the developer".

**Names as of then.** Cvars, keys and defaults below are as they were at the time. Since renamed: the qsmat keys
`lightSpecular` → `specularFactor`, `environmentLight` → `probeLight` (cvar `r_envprobe_environment` →
`r_envprobe_probelight`). Since removed: glints (`r_envprobe_glints`, `r_envprobe_glint_list`), the leaf pairs and
`r_envprobe_blend`, `r_envprobe_reflectivity`, `r_envprobe_roughness`, `r_envprobe_reflection_floor` and the
`reflectionFloor` key, `ReflectionHistory` and `r_ssr_temporal`, `r_envprobe_debug` 6 to 9. `r_envprobe_max` is 128
since rework R9c.

## Decisions

### With the developer, 2026-12-06 (Phases 0 to 6)

- **Reflection probes first, SSR on top.** Probes reflect what is off-screen and behind the camera; SSR refines what
  is on screen and falls back to the probe where a ray misses. SSR without the fallback is not shipped.
- **Placement:** `env_cubemap` entities (the classname FTE and Source use) place probes; a map without any gets
  automatic placement, a map with one or more gets only its own. id1 defines `env_cubemap` with a `QUAKED` comment
  (as `func_fog`), so editors offer it; its `size` key is read and ignored.
- **Who reflects (as of then):** materials with a specular map at F0 0.04, scaled by the map; `reflectivity`
  overrides F0, 0 turns it off. Overturned by Phase 14 (below).
- **Liquids opt in like refraction:** worldspawn `_qs_waterreflection` (a strength, F0 0.02 × it) plus a material's
  `reflectivity`, which wins (0 off). Opaque liquids reflect too.
- **Re-bake** a probe, deferred and spread over frames, when a lightstyle it sees changes. As built (Phase 4): the
  schedule compares baked values (the mean of a style string), not strings, so a new string with the same mean
  re-bakes nothing; it waits `SETTLE_TIME` 0.25 s; bakes are kept per light state (`r_envprobe_variants`, the
  developer's request: cycling styles then cost nothing on return).
- **Probe size 64** (`r_envprobe_size`), 128 only if clearly better: it was not (Phase 14, below).
- **SSR on by default** (`r_ssr 1`).
- **Leaf seams:** judged after Phase 2 on a real GPU: rooms showed other rooms' cube maps; fixed by a stricter
  assignment (traced coverage, three points a leaf), and the remaining seams got two-probe blending in Phase 7.

### While planning Phases 0 to 6 (veto-if-you-disagree decisions)

- **Box projection is a shading approximation, not a map query:** the box comes from BSP traces out of the probe;
  the rule against AABB and ray-box tests covers collision, visibility and spatial queries, not the standard
  reflection proxy.
- **Bake content:** sky, opaque world, opaque static entities (`MOVETYPE_NONE`), brush entities where they are at
  bake time. No monsters, players, items, sprites, particles, decals, coronas, glass, view model; liquids were left
  out too (Phase 2: the turbulent pass needs refraction state).
- **Bake lighting:** no dynamic lights, shadows or fog, gamma 1; each lightstyle at the mean of its string, so a
  flickering light bakes once and never re-bakes.
- **HDR probes:** baked in RGBA16F, glowing surfaces added again at `r_envprobe_emissive` (3) times their emissive
  output, so lamps reflect brighter than walls; GGX-prefiltered mips by roughness. Without `EXT_color_buffer_float`
  probes are RGBA8 and lamps clip at 1.
- **Highlight calibration (as of then):** GGX scaled so the default roughness (`DEFAULT_ROUGHNESS` 0.577, the GGX
  equal of Blinn-Phong exponent 16) kept the old `pow(N·H, 16)` peak, with no Fresnel (the spec maps were painted
  for the old look). This is what Phase 14 found to read as 2000s gloss; it survives only where no probe is bound.
- **Models:** with a probe, the static highlight from the nearest light is replaced by the probe's reflection at
  `ENTITY_F0` 0.04; the dynamic highlight stays analytic.
- **Time-sliced bake:** one probe (six faces) a frame after the map starts, then `r_envprobe_faces` (1) a frame.

### Phases 7 and 8, 2026-12-06 (replaced by the rework)

- **SSR on opaque surfaces read the last frame, not a G-buffer.** Reason: a post pass would have to take out the
  probe term the forward pass added, per pixel, needing two more MSAA attachments (about 80 MB at 1080p MSAA 4)
  written by every scene program. The history was half resolution, RGBA16F with mips, linear depth in alpha,
  projected with the camera it was captured with. Rework decided the opposite (a screen pass on this frame, R4 to R6).
- **Two probes a leaf, blended in space** by the distances alone (so neighbors agree), the secondary needing a clear
  line to two of the leaf's three sample points (a probe that barely sees a leaf brought other rooms back). No
  temporal crossfade. Replaced by influence boxes (rework R3).
- **Specular occlusion only dims,** never brightens, on the probe part only, from the static lightmap at the current
  styles over the light at the probe (`LightPoint` / 128, the unit of `uAmbientLight` and the lightmap term). Not on
  liquids. Still in place (`r_envprobe_occlusion`).
- **The leaf walk became front to back** so the depth test rejects hidden fragments before they march.

### Glints, Phases 9 and 10 (2026-12-06; parked in Phase 14, removed 2026-12-18)

The problem they addressed stands: in a probe a lamp is at most about 4, a lit wall about 0.5, so at F0 0.04 a lamp
reflects at about 0.16 head-on and the prefilter spreads it over the lobe. Glints made glowing faces and decorations
small analytic sphere lights (Karis 2013) on models, flickering with their lightstyle; a light entity alone never made
one (a fill light must not reflect as an orb). They were too faint to see at any tried scale (measurements below) and
were removed by the polish plan.

### Phase 11, 2026-12-06: light from the surroundings

- **An ambient cube** (Source's six colors) per bake, the cosine-weighted light a white surface facing each axis
  receives. BSPX `LIGHTGRID_OCTREE` was rejected: a color per point cannot give the side facing a red wall its red.
- Measured on the GPU after the bake's filter and read back through a pixel-pack buffer and a fence, never a
  synchronous `readPixels` (re-bakes run during play). Kept with its bake. No sampler (uniforms then, the atlas's data
  texture since R2).
- **Models (as of then):** `LightPoint`'s brightness, the cube's direction and color, a ratio normalized by luminance
  and clamped to `AMBIENT_MAX_RATIO` 4. Rework R9e changed it to brightness only (the color stays the light grid's).
- **World: an opt-in add-on** (`environmentLight`, now `probeLight`): diffuse × the cube along the normal, default 0
  because it counts light the lightmap already has. A key always wins over its cvar, also at 0.
- **`reflectionFloor`** (a reflection without a spec map): removed in Phase 14 with its cvar, since the spec map no
  longer gates the reflection.

### Phase 12, 2026-12-06: parallax correction

- **Box fixed and a distance cube added.** Box projection did nothing on floors: every client trace stops
  `DIST_EPSILON` short, so the bounding surfaces lay just outside the box. Each bake stores per texel the distance to
  the surface seen and the shader refines the box's guess against it: Szirmay-Kalos et al.'s distance impostors
  (2005), with Lagarde and Zanuttini's box (2012) as first guess and fallback.
- **The distance goes into the probe's alpha** (no sampler free), so probes became RGBA16F: twice the memory.
- **The sky is infinitely far:** drawn without depth writes in the bake, its texels get `PROBE_DISTANCE_INFINITE`.
- **Box:** 26 trace directions, `BOX_MARGIN` 1; each side the farthest hit along its axis (the median the design
  asked for pulled a room's box in where a ray hit the floor first); grown to the leafs the probe serves with a clear
  line. `PARALLAX_STEPS` 2.

### After the review of Phases 0 to 12 (2026-12-07)

- **The seam fix: a probe atlas** with as many probes per pixel as a spot needs, not per-face pairs (only softer
  seams). The atlas: one `TEXTURE_2D_ARRAY` of octahedral maps, a layer per probe (no cube map arrays in WebGL2,
  sampler arrays take constant indices only, six layers per probe would pass the 256 guaranteed at 43 probes), and
  per-probe data in an RGBA32F texture read by `texelFetch`. Built in rework R2. The weights per vertex planned next
  were not built; the rework chose per-pixel influence boxes.
- **Horizon:** Russell's horizon occlusion (2015), `HORIZON_FADE` 1.3, so a bumped normal does not mirror into the
  surface. Still in place.
- **No bloom terms in a bake**, so highlights in a probe are not boosted like glow.
- **`reflectivity` 0 is off** (the Fresnel term reached `1 − roughness` at grazing angles whatever F0 was).

### Review of the look, 2026-12-11 (Phase 14: the cube map is the specular)

The developer: "only medium good … I'm expecting more cube mapping and less 2000s specularity effects." Causes: the
world kept a static lightmap highlight that peaked at `0.1111 / α²` of the lightmap with no Fresnel, and dark spec
maps gated the reflection to a few percent. FTE (`defaultwall.glsl`, `s_reflectmask` × `s_reflectcube`), DarkPlaces'
`dpreflectcube` and Source's `$envmap`/`$envmapmask` all use a mask of their own; on lightmapped surfaces the cube map
is the specular. Decided with the developer:

- **Where a probe is bound, no static highlight** on the world (as models since Phase 3), and none baked into a
  probe (`uStaticHighlight` 0 in the bake). `r_envprobe 0` keeps the old picture.
- **Dynamic lights keep a highlight**, physically normalized (`ggxSpecular`: π × D × height-correlated Smith ×
  Schlick × N·L, peak `F0 / (4α²)`), with Fresnel.
- **A reflection mask of its own,** qsmat `reflectmask` (FTE's name), counted by luminance, bound on the specular
  map's sampler (`brush` was at 16). The specular map no longer gates the reflection; `reflectivity` stays F0.
- **Opt-in:** only materials that set `reflectivity` reflect; `DEFAULT_REFLECTIVITY` went. The global tuning cvars
  `r_envprobe_reflectivity` (0) and `r_envprobe_roughness` (0.577) were removed in rework R1.
- **`lightSpecular` stayed** (now `specularFactor`): it scales the analytic highlights that remain.
- **The dynamic light's direction fixed:** `uDynamicLightVec` holds a position, and the vertex chunks lit the far
  side. Changes the diffuse dynamic light of models and brush entities with probes off too (`9bffff99`).
- **Starting values** of the six Hellwave materials with `reflectivity` (as of then; the developer's uncommitted
  files, retuned in rework R9d step 2b): FLAT_FLAT5_4 0.67 → 0.06 → 0.03, STARTAN3 and STARG3 0.33 → 0.04 → 0.02,
  SUPPORT3 0.33 → 0.05 → 0.03, METAL 0.33 → 0.2, DEV_GLASS 1.0 → 0.6. A floor too strong at grazing angles needs a
  higher roughness, not a lower F0: the Fresnel still rises toward `1 − roughness` there.
- **Bloom terms only while `r_bloom` is on** (the white-floor follow-up): with bloom off nothing read them but the
  history, which doubled reflections. Chosen over a third scene attachment. Still in place.

### Phase 14b, 2026-12-11: flicker (replaced by the rework)

Debug views split the flicker of SSR: the confidence, the landing point and the mip level held still, the color read
of the half-resolution history flickered. A temporal blend of the history (fork 2) was built and steadied the history,
not the picture (below). The rework rebuilt SSR instead; its turn-flicker investigation measured `r_ssr_temporal` to
change nothing.

## Measurements

- **Probe placement load time** (2026-12-06, a one-off Node script running `NewMap` on the BSPs): hw_village 2630
  leafs, 37 probes, 55 to 100 ms; hw_doom 4108 leafs, 25 probes, 75 to 110 ms; lqdm1 1123 leafs, 33 probes, 40 ms.
  After the seam follow-up (same day, hw_doom): 3204 of 4108 leafs are thin; 64 probes (the cap) instead of 25,
  `NewMap` about 470 ms instead of 100.
- **First bake** (2026-12-06, headless Chromium, software GL, hw_doom): 25 probes baked after about 3 s.
- **Blending and occlusion cost** (2026-12-06, `gpu-bench`, AMD Radeon 890M, MSAA 4, 1080p, hw_doom, 2 rounds, scene
  GPU ms, noise about 0.1 ms; "off" is the new shader with both cvars 0):

  | View | blend 0, occlusion 0 | blend only | occlusion only | both |
  | --- | ---: | ---: | ---: | ---: |
  | seam-room (941 -592 40, pitch 20, yaw 0) | 3.09–3.20 | 3.34–3.35 | 3.18–3.21 | 3.21–3.28 |
  | seam-room-2 (yaw 180) | 4.34–4.38 | 4.42–4.46 | 4.32–4.44 | 4.36–4.41 |
  | spot | 8.17–8.28 | 8.23–8.32 | 8.22–8.36 | 8.30–8.37 |
  | floor-down | 4.81–4.82 | 4.91–5.01 | 4.77–4.82 | 4.82–4.89 |

  Same day, SwiftShader, same spot: occlusion darkens by about 0.5 per channel on average (at most 28 of 765 summed
  RGB), not visible on those red surfaces; no dark-corner-against-lit-middle pair found.
- **Glint sources** (2026-12-06, headless Chromium, software GL, hw_doom): 310 faces in 79 to 87 ms, emission 0 to
  0.37, radii 2.8 to 125; 14 of 64 probes see none. **Glint cost** (2026-12-06, `gpu-bench`, Radeon 890M, MSAA 4, 2
  rounds, the five views of `hw_doom-glass.json`): scene 4.72 to 6.17 ms, 0 against 8 within the noise of 0.1 to
  0.2 ms. **Glint look** (same day, headless, Radeon 890M, 1280 × 720): none visible by eye at 4, 8 or 16, a faint
  rim at 512; the 8 strongest sources were 500 to 1200 units away (solid angle about 0.005); a perfect alignment at 8
  reflects about 0.08.
- **Review of Phases 0 to 12** (2026-12-07, Node, the real `EnvProbePlacement` with the client collision over the
  BSPs, no GPU). Seam metric: per edge shared by two coplanar faces, half the L1 distance of the probe weights on its
  two sides (0 same probes, 1 completely different). hw_doom (64 probes, 10,513 edges): 8,512 under 0.05, 143 up to
  0.25, 309 up to 0.75, 1,495 at 0.75 or more; lqdm1 (41 probes, 3,787 edges): 374 at 0.75 or more. Alternatives on
  hw_doom (hard ≥ 0.75 / soft 0.25 to 0.75):

  | Assignment | Hard | Soft |
  | --- | ---: | ---: |
  | a pair per leaf, blended by distance (as built) | 1,495 | 309 |
  | per face, the two nearest probes with a clear line | 571 | 1,560 |
  | box influence (64-unit fade inside the box), 2 probes per face | 193 | 1,126 |
  | box influence, 4 probes per face | 25 | 635 |
  | box influence, every probe per pixel | 10 | 87 |

  On 2,276 of hw_doom's differing edges one side had no secondary. Box influence raised the share of weight from
  probes without a clear line from 43% to 65% (hw_doom) and 15% to 39% (lqdm1), and lqdm1's projection boxes reach
  through doorways (a median of 26 would overlap a leaf). Faces listed by several leafs: 1,910 of hw_doom's 11,979,
  999 with differing pairs (lqdm1 788 and 485). Vertices that see no probe: 32% on hw_doom at 64 probes, 11% at 128;
  lqdm1 2%. Per-vertex weights (3 a vertex): probes per leaf median 2 (hw_doom) to 5 (lqdm1), p99 8 to 13, max 16;
  0.6 s (lqdm1) to 2.6 s (hw_doom) in Node.
- **The review's fixes on screen** (2026-12-07, headless Chromium on SwiftShader, hw_doom): glint coverage LITE4
  0.938 (radius 6.2), FLAT_TLITE6_1 0.109 (radius 22.3), COMPTALL 0.009; `r_speeds 2`: 359 draws, 3136 tris, 1712
  texture binds, `env probes` about 46 ms CPU while baking after load.
- **Review of the look** (2026-12-11, computed from the shader formulas and the maps' means, not on screen). Mean
  brightness of the Doom pack's specular maps: flat_flat5_4_s 0.05, metal_s 0.09, startan3_s 0.09, brown1_s 0.13,
  compspan_s 0.15, flat_floor4_8_s 0.27, rock_s 0.48, flat_cons1_1_s 0.50, dev_glass_s 0.59. Static highlight peak
  1 at roughness 0.577, 9.4 at 0.33, 28 at 0.25, 1,111 at 0.1. Head-on, spec map at its mean, probe as bright as the
  wall (keys as of then):

  | Material | Roughness | Static highlight | Cube reflection |
  | --- | ---: | ---: | ---: |
  | spec-mapped, no keys (BROWN1) | 0.577 | 0.13 | 0.013 |
  | METAL (F0 0.33) | 0.33 | 0.85 | 0.03 |
  | FLAT_FLAT5_4 (F0 0.67, `lightSpecular` 0.25) | 0.25 | 0.36 | 0.034 |
  | DEV_GLASS (F0 1, `lightSpecular` 0.5) | 0.1 | about 330, clips | 0.59 |

- **Phase 14 before and after** (2026-12-11, headless Chromium, ANGLE on Vulkan, AMD Radeon 890M (RADV), 1280 × 720,
  Hellwave on hw_doom, the nine views of `hw_doom-reflections.json`): 64 probes baked, 16.3 MB. Mean gray difference
  (0 to 255), before against after, normal / debug 1 / probes off: glass-spot 10.0 / 9.2 / 0.6, glass-pane 12.9 /
  5.3 / 0.1, flat5-floor 18.5 / 6.5 / 0.1, flat5-grazing 28.9 / 8.7 / 0.1, metal-a 1.1 / 1.7 / 0.0, metal-b 1.4 / 0.8 /
  0.0, support3 1.5 / 1.4 / 0.9, starg3-wall 8.7 / 4.1 / 0.1, startan3-wall 8.8 / 3.4 / 0.0. `r_envprobe_size` 128
  showed no visible gain over 64 on the FLAT_FLAT5_4 floor (one view; in the atlas 128 means about 700 KB a probe).
  Phase 13's "debug 1 looks like the normal view" was the cheat flag: without `sv_cheats 1` the cvar is refused.
- **Phase 14b's temporal blend** (2026-12-11, headless Chromium on the real GPU, ANGLE Vulkan, Radeon 890M, 1280 ×
  720, MSAA 4, game paused, hw_doom at −833.4 −1403.3 24; flicker as the mean absolute second difference over time):
  the history's own flicker dropped about 5 times on a slow turn (0.00045 → 0.00008 relative to its mean), less on a
  2-unit strafe (0.054 → 0.048). The lit view turning 0.25° a frame: SSR off 4.02, on 4.06, on with the blend 4.11;
  strafing: 8.38, 8.39, 8.35. Debug 7 read its own debug picture back through the history: not a valid measurement.
  2026-12-12, the developer's second repro (same setup): 14 still steps and a continuous turn, bloom off and on, no
  pop; SSR's share of the lit floor 0.07 to 0.08 of 255.
- **Shared faces, again** (2026-12-14, Node over `hw_doom.bsp`): 1910 of 11979 faces listed by two or more leafs, 914
  of them by leafs with differing pairs (677 a different primary), 105 of them FLAT_FLAT5_4. Giving each face its
  lowest leaf's pair (8258 → 9160 chains) was reverted: the rework's first cause.

## Open questions

Closed 2026-12-18. Void (the mechanism is gone): the global test, the zigzag in debug 2 (leaf pairs), Phase 14b's
fork and docs, the blend band, the history's resolution, the glints' default and torch sources. Settled since: probe
size 64 (Phase 14's look) and `r_envprobe_max` 128 (rework R9c); the materials' values (rework R9d step 2b, the key
renames in the polish plan's B2); the cvar defaults (polish plan section E). Not tracked elsewhere, for tuning of
mechanisms that remain: the specular occlusion curve, whether glow counts in the ambient cube at its
`r_envprobe_emissive` boost, and the parallax steps and the level the distance is read at on rough surfaces.

# Reflections: roughness, reflection probes and screen-space reflections

## Status

Branch `reflections` (engine) and `reflections` (id1 submodule). Phases 0 to 5 are committed (`39750d98`, `e3b53414`,
`74f2c501`, `870901f9`, `407e45ba`, `241bce27`; id1 `b6cf81b`). Phase 6 (SSR on liquids and glass, 2026-12-06) is implemented
and **uncommitted**; it is the last phase of the plan (Phase 7 is parked). **Next:** the developer's browser pass for
Phases 3 to 6 and the `gpu-bench` cost of `r_ssr` (both wait for the developer's go: GPU runs heat the notebook), the commit
of Phase 6, then the PR. Phase 2's handedness and bloom glint are also unconfirmed (see the logs). Settled on a real GPU:
probe size 64 stays; the `env probes` section measured 0.02 ms. Still owed: frame cost of shading and bake cost per face
(`gpu-bench.mjs`), and whether the seam fix of the follow-up holds on a real GPU.
**Temporary:** `DEFAULT_REFLECTIVITY` is 0.5 (was 0.04) so the effect is easy to see; the developer will pick the final value once the later phases run. Docs and the plan's design text still say 0.04 until then; `DEV_GLASS` in `data/hellwave/materials/test.qsmat.json` has its own roughness 0.1 and reflectivity 0.1. (Models use their own constant `ENTITY_F0` 0.04, unaffected.) Liquids do not use `DEFAULT_REFLECTIVITY`: their F0 is 0.02 × `_qs_waterreflection` unless the material sets one.

Replaces the parked `plans/screen-space-reflections.md` (2026-11-07), whose content is folded in here: its Phase 0 is
Phase 0 below, its Phase 1 is Phase 6, its Phase 2 is Phase 7. One phase per session (`plan-first-workflow`).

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
  textures (no qsmat) look as today.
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
  implemented, not designed in up front.

### Decisions made while planning (veto if you disagree)

- **One probe per leaf, no blending.** Like Source and FTE's `SURFENVMAP`: a surface takes the probe of its leaf,
  an entity the probe of the leaf of its lighting point. Seams where neighboring leafs use different probes are
  softened by box projection. Blending two probes is a later refinement.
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
- Works for every BSP format the engine loads (it only uses `BrushModel`, PVS and traces).
- Every part can be switched off by a cvar; off = today's picture (Phase 0's highlight shape aside).

## Non-goals (this pass)

- SSR on opaque surfaces: needs a normal buffer, Phase 7 is a separate design round.
- Blending two probes per surface or crossfading a re-baked probe.
- Roughness or reflectivity maps (texture channels); this pass has one scalar per material.
- Prebaked cubemap files (FTE's `textures/env/MAPNAME_X_Y_Z`), the `ENVMAP`/`SURFENVMAP` BSPX lumps, the `size` key
  of `env_cubemap` (read and ignored, documented).
- Monsters, players, items or dynamic lights in probes; probes that follow moving objects.
- An HDR scene buffer or tone mapping.
- Reflections on sprites, particles, decals.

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
| `r_envprobe_debug` | `0` | See D. Cheat. |
| `r_ssr` | `1` | SSR on liquids and glass; `0` = probe reflection only. |

Commands: `r_envprobe_list`, `r_envprobe_rebake`. Worldspawn: `_qs_waterreflection`, `_qs_envprobe_spacing`.
Entity: `env_cubemap` (`origin`; `size` ignored).

### I. Memory

Probe: 6 × size² × 4 bytes × 4/3 (mips). 64 probes at 64: about 8 MB; at 128: 34 MB. Scratch: RGBA16F cube with
mips plus two RGBA16F faces and a depth renderbuffer: under 1 MB at 64. Count it in `r_envprobe_list`.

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

### Phase 7: SSR on opaque surfaces (parked, own design round)

Kept from the earlier plan: a third MRT attachment with octahedral normal, specular and roughness written by every
scene program (about 12, an unwritten output is undefined in GLES3; decals blend toward specular 0); a third MSAA
renderbuffer and its resolve in `PostProcess.resolveMSAA` (about +33 MB at 1080p MSAA 4 plus 8 MB resolved); a pass
between opaque and `TransparentPass` (depth copy, color copy with mips, half-res march, composite by Fresnel ×
specular, fogged by surface depth); the view model must not reflect (mark it in the attachment or draw it after the
pass). Cost guess 1.5 to 3 ms on an integrated GPU at 1080p, unmeasured. Open: attachment layout (RGBA8 octahedral
vs RGBA16F), composite into the MSAA target or after resolve.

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
- **Browser:** see each phase. Shader compile errors only show in a browser: compile all programs there after every
  shader change (`renderer-init`), and say so if a pass could not run.

## Open questions

None open. Two judgements are scheduled for after Phase 2 (see "Decisions made with the developer" and Phase 2):
64 vs 128 probe size, and whether leaf seams need probe blending.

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

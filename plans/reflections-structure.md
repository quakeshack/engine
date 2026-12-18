# Reflections: split the large renderer files along their seams

## Status

Not started. To be worked on a new branch from `main` (`reflections-structure`) after the reflections PR is merged,
so that PR does not grow by a large diff of moved code. Phase 1 is next.

Comes from the review of the `reflections` branch ([reflections-polish.md](reflections-polish.md), section C). Three
cheap moves were done there already: `PlanarSelection.ts` (the pure selection and fade logic of `PlanarReflections`),
`SceneCopyPlan.ts` (the scene-copy planning of `TransparentPass`) and `BrushEnvProbeWorld.ts` (out of `EnvProbes.ts`).

## Context

The reflections work added most of its code to a few files that already were large. On 2026-12-18:

| File | Lines | What is mixed in it |
| --- | --- | --- |
| `renderer/models/BrushModelRenderer.ts` | 3364 | display-list building (pure CPU), the planes of brush entities, glass per plane, planar surfaces, material predicates, the draw passes |
| `renderer/lighting/EnvProbePlacement.ts` | 1101 | where probes go, and which probes each leaf, batch and entity uses |
| `renderer/scene/PlanarReflections.ts` | 634 | the frame's planes and the picture targets (compose, downsample) |
| `shaders/include/envprobe.glsl` | 421 | data access, blend, box projection and parallax, ambient cube, debug helpers; every includer pays for all of it |
| `shaders/include/brush-shading.glsl` | 294 | `shadeBrushSurface` with the reflection block and the debug block inline |

Tests reach into the builder through `renderer['_build...']` because the building has no public seam.

`EnvProbeBaker.ts`, `ScreenSpaceReflections.ts`, `PlanarOcclusion.ts`, `Camera.ts`, `Visibility.ts`,
`MaterialBinder.ts`, `Materials.ts` and the SSR shaders need no restructuring.

## Goals

- Each file holds one concern; pure logic sits apart from GL state, so it is tested without a context.
- No test reaches into a private or merely-public-for-tests member to drive a builder.
- No behavior change: every phase is a move, verified by the unchanged tests and, for the shaders, by a pixel-identical
  before/after pair.

## Non-goals (this pass)

- No renames of public APIs beyond what a move needs, no new features, no performance work (the open measurements are
  in "For the developer" of `reflections-polish.md`).

## Design

### A. `BrushModelRenderer.ts`, in order of payoff

1. **`BrushDisplayListBuilder`** (pure CPU, about 800 lines): `_buildBrushModelDisplayLists`,
   `_buildWorldModelDisplayLists`, `#pushOpaqueVertices`, `#pushTurbulentVertices`, `#facesOfTexture`,
   `#groupFacesByPlane`, `#groupFacesByLeafs`, `#facingPlane`, `#addChain`, `#chainPlaneIndex`, `#collectFaceLeafs`.
   Tests stop reaching through `renderer['_build...']`.
2. **`BrushEntityPlanes`**: `EntityReach`, `EntityPlaneReach`, `#reachOf`, `#placeEntityBox`, `EntityPlane`, and a pure
   "what does this chain reflect" function.
3. **Glass per plane** (`EntityGlassPlane`, `collectEntityGlassPlanes`, `refractionOfEntityGlassPlane`,
   `entityGlassPlaneMarchesScreen`, `getEntityGlassPlaneScreenBounds`, `#chainPictureCovers`) next to `TransparentPass`;
   `collectPlanarSurfaces`, `#collectEntityPlanarSurfaces`, `#batchRect`, `#mirrorReflectance` next to
   `PlanarReflections`.
4. **Material predicates** (`#isRefractingMaterial`, `#reflectsPicture`, `LiquidReflectance`) as methods of the
   material; the liquid policy as one small class resolved once per pass.

### B. `PlanarReflections.ts`

After A3, the picture targets with their compose and downsample (`#sceneTarget`, `#pictureTargets`, `#levelTarget`,
`#downsampleTarget`, `#compose`, `#downsampleLevels`, `#freeBeyond`) become a small class of their own.

### C. `EnvProbePlacement.ts`

"Where probes go" stays; "who uses which probe" (`AssignLeafs`, `GrowBoxes`, `InfluenceLists`, `MergeLists`,
`BatchLists`, `NearestVisible`) becomes `EnvProbeAssignment.ts`, with its tests.

### D. `RenderTarget.ts`

The methods that attach a foreign image (`attachColorTexture`, `attachColorLayer`, the cube face ones) take a raw
`WebGLTexture` and are invisible to `isAttached()`, so `Frame`'s feedback check cannot see the depth pyramid pass.
Either a small "borrowing framebuffer" class that records what it holds, or at least document the blind spot on
`isAttached`.

### E. Shaders

- **`envprobe.glsl`** along its seams: data access and the blend struct; `probeInfluence`/`envProbeBlend` (world
  surfaces only); box projection, parallax and sampling; the ambient cube; debug helpers beside `probeDebugColor`. Each
  includer then pays for what it uses. Follow the `shader-chunks` skill (a chunk owns its uniforms; the uniform lists in
  `ShaderPrograms.ts` are manual).
- **`shadeBrushSurface`** (`brush-shading.glsl`): the reflection block and the debug block each become a function.

## Phasing

1. A1, the display-list builder, with its tests moved off `renderer['_build...']`.
2. A2 and A3: entity planes, glass per plane, planar surfaces.
3. A4 and B: material predicates, picture targets.
4. C and D.
5. E, with a before/after screenshot pair that shows no change (`docs/browser-verification.md`, "Comparing two
   builds").

## Documentation

- `docs/reflections.md` and `docs/refraction.md`, section "Code": the new files, in the phase that adds each.
- `docs/shader-chunks.md`: the new chunks of E.
- JSDoc of every moved class says what it holds. No user-facing change, so no `README.md` entry.

## Testing

Tests move with the code, one file per new module (`test/renderer/<module>.test.ts`). No new behavior, so no new
tests beyond what replaces the private-member access of A1. E needs a real browser pass (pixel-identical pair).

## Open questions

- B and A3: is one class per concern worth it for `PlanarReflections`, or does A3 alone make it small enough?
- D: the borrowing framebuffer class, or only the documented blind spot?

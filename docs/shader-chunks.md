# Shader Chunks

GLSL ES 3.00 has no `#include`. QuakeShack adds one so that a shared routine, uniform or varying exists once, in a
chunk file, and every program that needs it includes it.

## Syntax

```glsl
#version 300 es
precision highp float;
precision highp sampler2DShadow;
precision highp samplerCubeShadow;

#include "shadow-entity.glsl"
```

- `#include "name.glsl"` has to be the only thing on its line. The name is flat (no path separators, no `..`) and is
  looked up in `source/engine/client/shaders/include/`. A malformed line, an unknown chunk or a name that is not a plain
  `*.glsl` file name throws with the program, the file and the line.
- `#version` and the `precision` statements stay in the program: `#version` has to be the first line, and the
  precision of a sampler type has to be declared before the first chunk that uses it. A chunk must not contain
  `#version`.
- A chunk is expanded **once per stage** (like `#pragma once`), so chunks can include chunks, and two paths to the same
  chunk are fine. A cycle throws. The program's vertex and fragment stage are expanded on their own.
- A chunk owns the uniforms and varyings its functions read, so including it is enough. Do not declare them again in
  the program.
- There is no `#ifdef` configuration of chunks. What differs per program is a function parameter or a `const` the
  program declares before the include.

## Where it runs

`ShaderPreprocessor` (`client/renderer/programs/ShaderPreprocessor.ts`) is a pure class over strings: no GL context, no file
system, so it runs in Node tests. `ShaderLibrary` (`client/renderer/programs/ShaderLibrary.ts`) owns the two
`import.meta.glob` calls (programs `shaders/*.{vert,frag}`, chunks `shaders/include/*.glsl`) and caches the expanded
program. `bootstrap/createBrowserClient.ts` installs it into `GL.shaderLibrary`, and `GL.CreateProgram` asks it for the
sources. `GL.ts` itself holds no shader text, so the server worker bundle does not either (pinned by
`test/common/engine-boundaries.test.ts`). A new shader file is picked up by the glob; restart a running
`vite build --watch` after adding one.

## Error messages

Expansion wraps every chunk in `#line` directives (`#line 1 <n>` going in, `#line <k> 0` coming back, where `n` is
the source string number of the file). The expander keeps the table, and `GL.CreateProgram` runs the driver's info log
through it, so `ERROR: 2:41: 'x' : undeclared identifier` is reported as
`ERROR: shadow-entity.glsl:41: 'x' : undeclared identifier`. In ES 3.00 (glslang and ANGLE alike) `#line n s` makes the
*next* line line `n` of string `s`.

## The chunks

| Chunk | Contents | Included by |
| :--- | :--- | :--- |
| `depth.glsl` | `uPerspective`, `linearizeDepth`, `pixelSizePerDepth(rows)` (a pixel's size per unit of view depth) | `envprobe-compose`, `fog-volume`, `underwater-fog`, `ssr-resolve`, `ssr-source` (.frag), `refraction.glsl`, `ssr-trace.glsl`, `screen-projection.glsl` |
| `screen-reflection.glsl` | what the screen-space passes traced for opaque surfaces, and how it takes the place of the probe's reflection: `tTracedReflection` (a `sampler2DArray`: light and confidence, the ray), `uTracedReflectionScale` (0 where a pass keeps the probe alone), `uTracedReflectionDebug`, `tracedReflection(pixel, viewDepth, weight)` (bilinear from the texels of the same surface), `tracedReflectionSwap(traced, reflection)` (what to add to the lit color), `tracedReflectionDebugView(color, pixel, viewDepth, weight, gamma)` (`r_ssr_debug`) | `brush`, `ssr-source` (.frag), `entity-lighting.glsl` |
| `refraction.glsl` | `tSceneColor`, `uRefraction`, `REFRACTION_MAX_SHIFT` (has to match the one in `SceneCopyPlan.ts`, which sizes the copies), `refractedScreenUV(depth, uv, distortion, surfaceDepth)` (shift, falling back where the sample is in front of the surface), `composeRefraction(scene, uv, surface, alpha)`; includes `depth.glsl` | `turbulent`, `brush-refract` (.frag) |
| `brush-vertex.glsl` | the vertex stage of a brush surface, `emitBrushVertex()` | `brush`, `brush-refract` (.vert) |
| `brush-fragment-inputs.glsl` | the uniforms, samplers (no shadow maps) and inputs of the brush fragment stage; `tLightmap` is one array of six layers, the baked light and behind it the deluxemap (`Lightmaps.ts`) | `brush-shading.glsl` |
| `brush-shading.glsl` | `pointLightAttenuation(position, radius, color)`, `shadeBrushSurface(shadow, pointDlight, color, emissive, alpha, reflection, reflectionNormal)` (everything but the shadows, color and emissive in lit units, before gamma and fog, so glass can swap in the screen's reflection first; also the part of the reflection the screen may swap, for `reflection-outputs.glsl`: the probe's share, what the planar picture leaves of it, none without a probe (`hasEnvProbe()`); `r_envprobe_strength` is in the weight of all of it), `brushDisplayColor(lit)` (gamma and fog); includes `brush-fragment-inputs.glsl`, `specular.glsl`, `envprobe.glsl`, `hash.glsl` (the probe colors of `r_envprobe_debug`), `planar-reflection.glsl` (the picture of a surface whose material has the `mirrorDistort` key, so `brush` has 16 samplers, WebGL 2's limit) | `brush`, `brush-refract` (.frag) |
| `reflection-outputs.glsl` | the outputs 2 and 3 of the sky and the opaque pass (`fragReflection`, `fragSurface`), `writeReflectionOutputs(reflection, weight, normal, roughness, fog)`: only the small view of screen-space reflections has targets for them (`ScreenSpaceReflections.ts`), every program drawn into it writes both; includes `surface-encoding.glsl` | `brush`, `alias`, `mesh`, `player`, `skeletal`, `sky` (.frag) |
| `surface-encoding.glsl` | how the surface output stores a normal in 8 bits: `encodeSurfaceNormal(normal)` (octahedral, world space, signed around 128/255) and its inverse `decodeSurfaceNormal(stored)`; includes `octahedral.glsl` | `reflection-outputs.glsl`, `ssr-march.frag` |
| `display-color.glsl` | `uGamma`, `uFogColor`, `displayToLit(color, fog)`: the opaque pass's display color (gamma, then fog mixed in) to the light before both, with the pixel's stored fog factor | `ssr-source.frag`, `scene-radiance.glsl` |
| `scene-readback.glsl` | what the passes that read a rendered scene back agree on, no uniforms: `HALF_FLOAT_MAX`, `withGlow(lit, emissive, emissiveScale)` (the glow added again, clamped) | `ssr-source`, `planar-compose`, `envprobe-compose`, `envprobe-ambient`, `envprobe-filter` (.frag), `scene-radiance.glsl` |
| `scene-radiance.glsl` | `sceneRadiance(display, emissive, fog, emissiveScale)`: the light of a pixel of the opaque scene as reflections hold it; includes `display-color.glsl`, `scene-readback.glsl` | `ssr-march.frag` |
| `math-constants.glsl` | `PI` | `ssr-march`, `envprobe-ambient`, `envprobe-filter` (.frag) |
| `hash.glsl` | `hash2D(p)`, a pseudo-random value in 0..1 from a 2D point | `shadow-sprite.frag`, `brush-shading.glsl` |
| `luminance.glsl` | `LUMINANCE_WEIGHTS` (Rec. 709) | `bloom-metric`, `ssr-resolve`, `ssr-source` (.frag), `envprobe.glsl`, `downsample-13tap.glsl` |
| `downsample-13tap.glsl` | one mip level of a premultiplied picture from the level below, the bloom's 13-tap downsample: `DOWNSAMPLE_13_OFFSETS` (where each program reads its 13 bilinear taps), `premultipliedBox(a, b, c, d, karis)`, `downsample13(taps, karis)` (karis 1 weights each box's taps by brightness); the reflection pictures' levels, so a level is the same blur in each; includes `luminance.glsl` | `planar-downsample`, `ssr-downsample` (.frag) |
| `view-projection.glsl` | the engine's camera convention for a camera given as uniforms: `worldToView`, `viewToClip`, `viewDepthToWorld` | `ssr-resolve.frag`, `occlusion-box.vert`, `screen-projection.glsl` |
| `screen-projection.glsl` | the frame's camera in a fragment stage (`uViewOrigin`, `uViewAngles`) and `viewToScreen(viewPosition, size)`: what a lookup in a picture drawn with the frame's projection needs; includes `depth.glsl`, `view-projection.glsl` | `ssr-trace.glsl`, `planar-reflection.glsl` |
| `ssr-trace.glsl` | a ray through this frame's depth pyramid: `tHiZ`, `uHiZLevels`, `SSR_THICKNESS` and the other limits, `screenRay(origin, direction, size, start, delta)` (the ray clipped to the screen, the near and far planes and its length), `traceDepthPyramid` (min-Z traversal), `screenRayFacing(direction)` (0 for a ray toward the eye: skip its trace), `screenHitConfidence(hitUV, hitDistance, direction, gap)`, `liftAboveFace(direction, faceNormal)` with `HORIZON_MARCH_LIFT` (a ray that grazes its own face is lifted off it); includes `depth.glsl`, `screen-projection.glsl` (the camera, `viewToScreen`) | `ssr-march.frag`, `ssr.glsl` |
| `ssr.glsl` | the forward march of what is drawn after the opaque pass: `tScreenReflection` (the opaque picture, premultiplied by its trust), `uScreenReflectionMaxLod`, `uSSR`, `ssrPixelSpread(direction)`, `traceScreenSpaceReflection(origin, direction, roughness, pixelSpread, planeNormal, readOffset)` and the entry point `marchScreenReflection(origin, direction, roughness, planeNormal, weight, readOffset)` (derivatives: call it outside a divergent branch; `readOffset` moves the read from the hit, a liquid's waves, `vec3(0.0)` for none); includes `ssr-trace.glsl`, `reflection-cone.glsl` | `brush-refract`, `turbulent` (.frag) |
| `reflection-cone.glsl` | `REFLECTION_CONE_SPREAD`, the cone a rough reflection blurs with: the forward march's and the planar picture's, so both blur alike | `ssr.glsl`, `planar-reflection.glsl` |
| `planar-reflection.glsl` | the mirrored picture of the plane a liquid, a pane or a mirror lies on (`PlanarReflections.ts`, premultiplied and mipmapped): `tPlanarReflection` (a `sampler2DArray`: the picture in layer 0, its depth in level 0 of layer 1), `uPlanarReflection` (the weight of the draw's plane's picture: 1, less while it fades in or out, 0 for none), `uPlanarReflectionFade` (where it fades to the probe with the distance from the eye), `uPlanarReflectionDebug`, `planarReflectionDebugView()`, `PLANAR_REFLECTION_LOOKUP_DISTANCE`, `PLANAR_REFLECTION_BUMP_LEVEL`, `planarReflectionLevel(uv, origin, roughness)` (the level at the forward march's cone over the ray to the point the depth layer puts there), `planarReflectionBump(origin, mirrored, own, level)` (what a coarse level bent the whole way adds), `samplePlanarReflection(origin, direction, planeNormal, lookupDistance, roughness, bumped)` (lit units, in alpha how much of the base it is, the fades included; a `lookupDistance` of 0 reads the fragment's own pixel, a flat mirror; where a tilted lookup finds less than all of the picture, the fragment's own pixel fills in the rest; `bumped` false for a liquid); includes `screen-projection.glsl`, `reflection-cone.glsl`, `planar-depth.glsl`, not `ssr-trace.glsl`, so `brush` gets no depth pyramid | `turbulent.frag`, `brush-shading.glsl` |
| `planar-depth.glsl` | how far away what a planar picture shows is: `PLANAR_DEPTH_LOG_RANGE`, `encodePlanarDepth(depth)` and `decodePlanarDepth(texel)`, the linear view depth as log2 in 16 bits over red and green (read with `texelFetch`, a filter mixes the bytes) | `planar-compose.frag`, `planar-reflection.glsl` |
| `envprobe.glsl` | the probe atlas (`tEnvProbes`, a `sampler2DArray`), its data rows (`tEnvProbeData`, read by index with `texelFetch`), `uProbeList`, `uProbeFallback` and the `r_envprobe_*` switches; `envProbeBlend(position)` (the weight of each probe of the draw at a pixel, computed once per fragment and passed to the rest), `sampleEnvProbe(blend, position, normal, view, roughness)` (parallax-corrected, the probes weighed), `envProbeOcclusion`, `envProbeIrradiance`, `envProbeAmbientRatio`, `envProbeDistanceBands`, `hasEnvProbe()`; includes `luminance.glsl`, `octahedral.glsl` | `brush-shading.glsl`, `entity-lighting.glsl`, `turbulent.frag` |
| `octahedral.glsl` | `octahedralEncode(direction)` to 0..1 and `octahedralDecode(uv)`, in Quake axes with the fold on −Z (the upper hemisphere fills the inner diamond) | `envprobe.glsl`, `surface-encoding.glsl`, `envprobe-filter.frag` |
| `specular.glsl` | the GGX microfacet terms shared by every lit surface: `DIELECTRIC_F0`, `ggxSpecular(N, V, L, roughness, F0)`, `ggxLobe(NdotH, roughness)` and `ggxLobe4`, `fresnelSchlickRoughness(NdotV, F0, roughness)`, `horizonOcclusion(reflected, faceNormal)` with `HORIZON_FADE` | `turbulent`, `ssr-march` (.frag), `brush-shading.glsl`, `entity-lighting.glsl` |
| `shadow-topdown.glsl` | the top-down shadow's two maps (`tShadowMap`, `tShadowBlockerMap`) and how far below its caster it reaches, `limitTopDownShadowReach(lit, shadowCoord)`; each includer filters with its own PCF kernel | `brush.frag`, `shadow-entity.glsl` |
| `cube-face.glsl` | `faceDirection(face, uv)`, the direction of a cube face's texel | `envprobe-ambient.frag` |
| `shadow-point.glsl` | `uPointShadowBias`, `uPointShadowNormalBias`, `samplePointShadowMap(map, position, normal, light, far)` (normal offset and PCF in the receiver's plane, the only point shadow bias there is) | `brush.frag`, `shadow-entity.glsl` |
| `shadow-entity.glsl` | entity shadow uniforms, `vWorldPos`, `sampleLocalShadow`, `samplePointShadow` | `entity-lighting.glsl` |
| `sprite-texel.glsl` | the sprite array texture and `uBlendMode`, `sampleSpriteTexel(texCoord, blend)` (crossfade of two premultiplied layers, alpha test), `spriteIsAdditive()` | `sprite`, `pic-sprite`, `shadow-sprite` (.frag) |
| `lightstyle-vertex.glsl` / `lightstyle-fragment.glsl` | the lightstyle textures, `uLightstyleInterpolation`, `emitLightstyleBrightness(styles)` / the flat `vLightstyleBrightness` it writes, one brightness per style of the surface | `brush-vertex.glsl`, `turbulent.vert` / `brush-fragment-inputs.glsl`, `turbulent.frag` |
| `fog-vertex.glsl` | `uFogParams`, `vFog` (out), `computeFog(dist)` | `entity-vertex.glsl`, `brush-vertex.glsl`, `turbulent`, `sprite`, `decal`, `particle` (.vert) |
| `fog-fragment.glsl` | `vFog` (in), `uFogColor` | the matching fragment shaders, `brush-fragment-inputs.glsl` and `sky.frag` |
| `entity-varyings-out.glsl` / `entity-varyings-in.glsl` | the vertex outputs / fragment inputs shared by the lit entity programs | `entity-vertex.glsl` / `entity-lighting.glsl` |
| `entity-vertex.glsl` | the vertex side of a lit entity: shared uniforms, `emitEntityVertex(position, normal, texCoord)` (position, shadow coordinates, light vectors, fog) | `alias`, `mesh`, `player`, `skeletal` (.vert) |
| `entity-lighting.glsl` | the fragment side: `computeEntityLighting(specularRoughness, specularIntensity, lighting, specular, reflection)` (top-down and point shadows, shade and dynamic light, the GGX highlight of `specular.glsl` or the reflection, the screen's in place of the probe's where it was traced; `reflection` is the probe's share and its weight, for `reflection-outputs.glsl`); includes `screen-reflection.glsl` | `alias`, `mesh`, `player`, `skeletal` (.frag) |

Vertex outputs and fragment inputs cannot be one chunk (`out` vs `in`), so they come as pairs. Linking a program
fails when one side declares a varying the other does not, which is what the glslang link test checks.

What a lit entity program keeps for itself: its attributes and how it builds the object-space position (alias and player
interpolate two frames, mesh does not, and skeletal skins them with `skeletal-pose.glsl`), its texturing, the specular constants it passes in, its emissive output.

Still per program on purpose: `brush.frag`'s `sampleLocalShadowPCF` and `samplePointLightContribution`,
`fog-volume.frag`'s volume code, the bloom helpers, `sky.vert`'s `vFog`.

## Adding a chunk

1. Create `shaders/include/<name>.glsl`, named for what it is. Put the uniforms and varyings its functions read in it.
2. `#include` it from the programs, after their `precision` statements. Remove the copies they had.
3. Add the uniform names to the `uniforms` argument of the program's `GL.CreateProgram` call in `renderer/programs/ShaderPrograms.ts` (or `Draw.ts`)
   when they were not there. The list of live uniform names is still TypeScript, not read back from the compiled
   program.
4. `node --import tsx --test test/renderer/shader-library.test.ts`: every program expands, no function is defined in
   two files, every chunk is included by something, and (with `glslangValidator` on `PATH`) every program compiles and
   links. Without glslang the compile check skips; the page then reports the error with the chunk file and line.
5. For anything visible, a before/after screenshot pair, see `browser-verification.md`.

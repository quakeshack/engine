// Screen-space reflections of what is drawn after the screen pass, liquids and glass (ScreenSpaceReflections.ts): a
// fragment traces its reflected ray through this frame's depth pyramid (ssr-trace.glsl) and reads what it hits in this
// frame's opaque picture after the screen pass (ssr-source.frag): half resolution, mipmapped, in lit units like the
// probes. Where the ray misses, the caller keeps the probe. One ray per fragment and frame, with no temporal pass
// behind it: a rough surface reads a blurrier level of the picture instead of drawing rays from its lobe.
#include "ssr-trace.glsl"
#include "reflection-cone.glsl"

// The picture: in RGB the light times how far it can be trusted, in A that trust (premultiplied, so the levels above
// average only what a ray can hit).
uniform sampler2D tScreenReflection;
// The highest level of the picture, the limit of the blur of a rough reflection.
uniform float uScreenReflectionMaxLod;
// 1 when the screen pass ran this frame and made the picture for the draw, 0 when not.
uniform float uSSR;

// A reflection weaker than this is not worth the march.
const float SSR_MIN_WEIGHT = 0.02;

/**
 * How far the reflected directions of neighboring pixels point apart, the pixel's own cone: per unit of travel, the
 * width the pixel covers at the hit. A flat mirror spreads by the pixel's angle, a wavy or bumped surface by much more,
 * and then a single tap at the hit picks one spot of a wide area, a different one with every move of the camera: the
 * reflection crawls and sparkles. Call it where all fragments of the quad run (outside a branch that differs from one
 * fragment to the next): derivatives are undefined in divergent control flow.
 * @param direction The reflected view direction.
 */
float ssrPixelSpread(vec3 direction) {
  return max(length(dFdx(direction)), length(dFdy(direction)));
}

/**
 * Traces a ray from a surface through this frame's depth pyramid and reads the picture where it hits.
 * @param origin The surface point, world space.
 * @param direction The reflected view direction, unit length.
 * @param roughness Perceptual roughness of the surface: a rough one reads a blurrier level.
 * @param pixelSpread The pixel's own cone, from ssrPixelSpread: the level read is at least as blurry as the area the
 * pixel's rays cover.
 * @param planeNormal The normal of the surface's plane, so the ray does not hit a surface on it.
 * @param readOffset Where the picture is read, from the hit, world space: a liquid's waves move the read, not the ray
 * (marchScreenReflection); kept from going below the surface's plane. vec3(0.0) reads at the hit.
 * @returns The light the ray hit in the units of the lit color, before gamma, and in alpha how much to trust it: 0 for
 * a miss, fading out as screenHitConfidence says and where the picture cannot be trusted (fog, the view model).
 */
vec4 traceScreenSpaceReflection(vec3 origin, vec3 direction, float roughness, float pixelSpread, vec3 planeNormal, vec3 readOffset) {
  vec2 size = vec2(textureSize(tHiZ, 0));
  vec3 start;
  vec3 delta;
  float screenLength = screenRay(origin, direction, size, start, delta);

  // a ray along the line of sight goes nowhere on the screen
  if (screenLength < 1.0) {
    return vec4(0.0);
  }

  float pixelUnitsPerDepth = pixelSizePerDepth(size.y);
  float planeTolerancePerDepth = SSR_PLANE_TEXELS * pixelUnitsPerDepth;
  float gap;
  float hitT = traceDepthPyramid(start, delta, 1.0 / screenLength, origin, planeNormal, planeTolerancePerDepth, gap);

  if (hitT < 0.0) {
    return vec4(0.0);
  }

  vec3 hit = start + delta * hitT;
  vec2 hitUV = hit.xy / size;
  float hitDepth = linearizeDepth(hit.z);
  vec3 hitPosition = viewDepthToWorld(hitUV, hitDepth, uViewOrigin, uViewAngles, uPerspective);
  float travel = distance(hitPosition, origin);
  // under the plane the picture shows what the surface covers (a liquid's bed, the foot of a wall below the waterline)
  vec3 readPosition = hitPosition + readOffset;
  readPosition -= planeNormal * min(dot(readPosition - origin, planeNormal), 0.0);
  vec2 readUV = clamp(viewToScreen(worldToView(readPosition, uViewOrigin, uViewAngles), vec2(1.0)).xy, 0.0, 1.0);

  // the farther the ray went and the rougher the surface, the wider the cone and the blurrier the level it reads;
  // never narrower than what the pixel's rays cover, or the read aliases. A texel of the picture is two pixels.
  float texelUnits = max(hitDepth, 1.0) * pixelUnitsPerDepth * 2.0;
  float coneRadius = travel * max(roughness * REFLECTION_CONE_SPREAD, pixelSpread);
  float lod = clamp(log2(max(coneRadius / texelUnits, 1.0)), 0.0, uScreenReflectionMaxLod);
  vec4 picture = textureLod(tScreenReflection, readUV, lod);
  vec3 light = picture.rgb / max(picture.a, 1e-4);

  return vec4(light, screenHitConfidence(hitUV, travel, direction, gap) * picture.a);
}

/**
 * What is on screen along a reflected ray, for a surface drawn after the screen pass: traced when the reflection is
 * strong enough to show it and the screen pass made the picture this frame (uSSR). Call it where all fragments of the
 * quad run (outside a branch that differs from one fragment to the next): it takes derivatives.
 * @param origin The surface point, world space.
 * @param direction The reflected view direction, unit length.
 * @param roughness Perceptual roughness of the surface.
 * @param planeNormal The normal of the surface's plane.
 * @param weight How much the reflection contributes to the surface: under SSR_MIN_WEIGHT no ray is traced, and the
 * hit fades in up to twice that.
 * @param readOffset Where the picture is read, from the hit, world space, vec3(0.0) for the hit itself. A liquid traces
 * the flat mirror ray and moves only the read by its waves, as far as the planar picture's lookup moves (planar-
 * reflection.glsl): traced along the tilted ray, the waves moved the hit by the whole length of the ray, hundreds of
 * units across a canal, folded the reflection over itself many times and drew hard rings where the folds turn, which
 * no blur of the reads takes away.
 * @returns The light the ray hit in lit units, and in alpha how much of the probe's picture it replaces: 0 for a miss.
 */
vec4 marchScreenReflection(vec3 origin, vec3 direction, float roughness, vec3 planeNormal, float weight, vec3 readOffset) {
  float pixelSpread = ssrPixelSpread(direction);
  // a hard switch at the threshold made every fragment whose weight sits near it jump between the probe and the screen:
  // a flat face all at once as N·V crossed it, a bumped one texel by texel
  float fade = smoothstep(SSR_MIN_WEIGHT, 2.0 * SSR_MIN_WEIGHT, weight);

  // uSSR is one value per draw; the weight and the facing change along the surface, so neighboring fragments take the
  // same side. A ray toward the eye would hit with no confidence: a pane seen head-on traced every fragment for nothing
  if (uSSR < 0.5 || fade <= 0.0 || screenRayFacing(direction) <= 0.0) {
    return vec4(0.0);
  }

  vec4 hit = traceScreenSpaceReflection(origin, direction, roughness, pixelSpread, planeNormal, readOffset);

  return vec4(hit.rgb, hit.a * fade);
}

#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

// Screen-space reflections, the composite (ScreenSpaceReflections.ts): the small view's color holds, on every surface
// that reflects, the probe's reflection weighted (the reflection output says how much, reflection-outputs.glsl). Where
// the screen has an answer that part is swapped for the screen's light at the same weight, in proportion to the
// confidence: gamma and fog taken out, the swap, gamma and fog put back.
//
// What comes out is not the new color but the way to it, new = old × alpha + rgb: ssr-writeback.frag blends it over the
// scene, which is larger, multisampled and cannot be read, and ssr-source.frag applies it to the small view itself.

// What to add in RGB, what to keep of the color in A: (0, 0, 0, 1) changes nothing.
out vec4 fragChange;

uniform sampler2D tColor;
uniform sampler2D tDepth;
uniform sampler2D tReflection;
uniform sampler2D tSurface;
// The temporal pass's result at the march's resolution, half the small view's: light times confidence, confidence.
uniform sampler2D tResolved;
// This frame's march: the depth each texel of it stands for (y), and where it hit (zw).
uniform sampler2D tRay;
// r_ssr_debug: 0 the picture, 1 the confidence, 2 the screen's reflection alone, 3 where the rays hit.
uniform int uDebug;
#include "depth.glsl"
#include "depth-upsample.glsl"
#include "display-color.glsl"

const vec4 NO_CHANGE = vec4(0.0, 0.0, 0.0, 1.0);

/**
 * The way from one color to another as a blend that keeps a share of the first and adds the rest. As much is kept as
 * the channel that darkens the most allows, so nothing has to be taken away: a blend cannot subtract and add at once.
 * @param before The color as it is.
 * @param after The color to get to.
 * @returns What to add in RGB, none of it negative, the share to keep in A.
 */
vec4 changeBetween(vec3 before, vec3 after) {
  // a black channel stays black whatever is kept of it
  vec3 kept = mix(vec3(1.0), after / max(before, vec3(1e-3)), step(1e-3, before));
  float keep = clamp(min(kept.r, min(kept.g, kept.b)), 0.0, 1.0);

  return vec4(max(after - before * keep, vec3(0.0)), keep);
}

void main(void) {
  ivec2 texel = ivec2(gl_FragCoord.xy);
  vec4 reflection = texelFetch(tReflection, texel, 0);

  fragChange = NO_CHANGE;

  // what reflects nothing and what nothing drew (cleared to 0) stay as they are (coherent: whole surfaces take one side)
  if (reflection.a <= 0.0) {
    return;
  }

  // the march's result here: the four nearest texels, bilinear, leaving out those of another surface
  float viewDepth = linearizeDepth(texelFetch(tDepth, texel, 0).r);
  ivec2 marchSize = textureSize(tResolved, 0);
  vec2 position = upsamplePosition(texel, textureSize(tDepth, 0), marchSize);
  ivec2 base = ivec2(floor(position));
  vec2 fraction = position - vec2(base);
  vec4 sum = vec4(0.0);
  float weightSum = 0.0;
  vec4 nearestRay = vec4(0.0);
  float nearestWeight = 0.0;

  for (int i = 0; i < 4; i++) {
    ivec2 offset = ivec2(i & 1, i >> 1);
    ivec2 tap = clamp(base + offset, ivec2(0), marchSize - 1);
    vec4 ray = texelFetch(tRay, tap, 0);
    float weight = upsampleWeight(offset, fraction, ray.y, viewDepth, float(marchSize.y));

    sum += texelFetch(tResolved, tap, 0) * weight;
    weightSum += weight;

    float nearer = step(nearestWeight, weight);

    nearestRay = mix(nearestRay, ray, nearer);
    nearestWeight = max(nearestWeight, weight);
  }

  vec4 surface = texelFetch(tSurface, texel, 0);
  vec4 screen = sum / max(weightSum, 1e-6);
  // all but fog: the swap would not show, and taking the fog out would not be exact (display-color.glsl)
  float confidence = clamp(screen.a, 0.0, 1.0) * step(DISPLAY_COLOR_MIN_FOG, surface.a);
  vec3 light = screen.rgb / max(screen.a, 1e-4);

  // one value per draw: the whole pass takes the same side
  if (uDebug != 0) {
    vec3 shown = vec3(confidence);

    switch (uDebug) {
      case 2:
        shown = litToDisplay(light * confidence, 1.0);
        break;
      case 3:
        shown = vec3(nearestRay.zw, 0.0) * step(1e-6, nearestRay.x);
        break;
      default:
        break;
    }

    // keeps nothing of the picture
    fragChange = vec4(shown, 0.0);
    return;
  }

  vec3 color = texelFetch(tColor, texel, 0).rgb;
  vec3 lit = displayToLit(color, surface.a);
  vec3 swapped = lit + confidence * (light * reflection.a - reflection.rgb);
  // no brighter than a color target holds, as if it had been drawn
  vec3 display = min(litToDisplay(swapped, surface.a), vec3(1.0));

  fragChange = mix(NO_CHANGE, changeBetween(color, display), step(1e-4, confidence));
}

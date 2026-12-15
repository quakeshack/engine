#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

// Screen-space reflections, the composite (ScreenSpaceReflections.ts): the scene's color holds, on every surface that
// reflects, the probe's reflection weighted (the reflection output says how much, reflection-outputs.glsl). Where the
// screen has an answer that part is swapped for the screen's light at the same weight, in proportion to the
// confidence: gamma and fog taken out, the swap, gamma and fog put back. Written into a texture of its own, with
// alpha 1 where a pixel changed and 0 where not; ssr-writeback.frag copies it into the scene.

out vec4 fragColor;

uniform sampler2D tColor;
uniform sampler2D tDepth;
uniform sampler2D tReflection;
uniform sampler2D tSurface;
// The temporal pass's result at half resolution: light times confidence, confidence.
uniform sampler2D tResolved;
// This frame's march: the depth each half-resolution texel stands for (y), and where it hit (zw).
uniform sampler2D tRay;
// r_ssr_debug: 0 the picture, 1 the confidence, 2 the screen's reflection alone, 3 where the rays hit.
uniform int uDebug;
#include "depth.glsl"
#include "display-color.glsl"

// The view model is drawn at gl.depthRange(0.0, 0.3); it keeps the reflection of its probe.
const float VIEW_MODEL_DEPTH_FAR = 0.3;
// A half-resolution texel whose depth differs more than this share from the pixel's is of another surface.
const float SSR_UPSAMPLE_DEPTH_TOLERANCE = 0.05;

void main(void) {
  ivec2 texel = ivec2(gl_FragCoord.xy);
  vec4 reflection = texelFetch(tReflection, texel, 0);
  float depth = texelFetch(tDepth, texel, 0).r;

  fragColor = vec4(0.0);

  // what reflects nothing, the view model, and what nothing drew (the far plane: the outputs are not cleared, the void
  // keeps an earlier frame's) stay as they are (coherent: whole surfaces take one side)
  if (reflection.a <= 0.0 || depth < VIEW_MODEL_DEPTH_FAR || depth >= 1.0) {
    return;
  }

  // the half-resolution result here: the four nearest texels, bilinear, leaving out those of another surface
  float viewDepth = linearizeDepth(depth);
  vec2 halfPosition = (vec2(texel) + 0.5) * 0.5 - 0.5;
  ivec2 base = ivec2(floor(halfPosition));
  vec2 fraction = halfPosition - vec2(base);
  ivec2 halfSize = textureSize(tResolved, 0);
  vec4 sum = vec4(0.0);
  float weightSum = 0.0;
  vec4 nearestRay = vec4(0.0);
  float nearestWeight = 0.0;

  for (int i = 0; i < 4; i++) {
    ivec2 offset = ivec2(i & 1, i >> 1);
    ivec2 tap = clamp(base + offset, ivec2(0), halfSize - 1);
    vec2 bilinear = mix(1.0 - fraction, fraction, vec2(offset));
    vec4 ray = texelFetch(tRay, tap, 0);
    float sameSurface = step(abs(ray.y - viewDepth), SSR_UPSAMPLE_DEPTH_TOLERANCE * viewDepth);
    float weight = (bilinear.x * bilinear.y + 1e-4) * sameSurface;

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

    if (uDebug == 2) {
      shown = litToDisplay(light * confidence, 1.0);
    } else if (uDebug == 3) {
      shown = vec3(nearestRay.zw, 0.0) * step(1e-6, nearestRay.x);
    }

    fragColor = vec4(shown, 1.0);
    return;
  }

  vec3 lit = displayToLit(texelFetch(tColor, texel, 0).rgb, surface.a);
  vec3 swapped = lit + confidence * (light * reflection.a - reflection.rgb);

  fragColor = vec4(litToDisplay(swapped, surface.a), step(1e-4, confidence));
}

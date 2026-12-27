#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

// Screen-space reflections, the last step (ScreenSpaceReflections.ts): brings what the composite changes in the small
// view into the scene's color. Drawn blended (ONE, SRC_ALPHA), so the scene is not read, multisampled or not: each of
// its samples keeps its own color times alpha and gets rgb added, and what is drawn after it keeps its own samples. At
// the edge of a surface, where the samples of a pixel are of two, both get the change of the one the depth is of.

out vec4 fragChange;

// The scene's depth so far, a copy (PostProcess.sceneDepthCopy).
uniform sampler2D tDepth;
// The composite at the small view's size: what to add, and in alpha what to keep.
uniform sampler2D tComposite;
// The small view's depth.
uniform sampler2D tCompositeDepth;
#include "depth.glsl"
#include "depth-upsample.glsl"
#include "scene-readback.glsl"

void main(void) {
  ivec2 pixel = ivec2(gl_FragCoord.xy);
  float depth = texelFetch(tDepth, pixel, 0).r;

  // the view model is not in the small view and keeps the reflection of its probe; what nothing drew keeps its color
  if (sceneDrawn(depth) <= 0.0) {
    discard;
  }

  float viewDepth = linearizeDepth(depth);
  ivec2 compositeSize = textureSize(tComposite, 0);
  vec2 position = upsamplePosition(pixel, textureSize(tDepth, 0), compositeSize);
  ivec2 base = ivec2(floor(position));
  vec2 fraction = position - vec2(base);
  vec4 sum = vec4(0.0);
  float weightSum = 0.0;

  for (int i = 0; i < 4; i++) {
    ivec2 offset = ivec2(i & 1, i >> 1);
    ivec2 tap = clamp(base + offset, ivec2(0), compositeSize - 1);
    float tapDepth = linearizeDepth(texelFetch(tCompositeDepth, tap, 0).r);
    float weight = upsampleWeight(offset, fraction, tapDepth, viewDepth, float(compositeSize.y));

    sum += texelFetch(tComposite, tap, 0) * weight;
    weightSum += weight;
  }

  // the small view has nothing of this surface here
  if (weightSum <= 0.0) {
    discard;
  }

  fragChange = sum / weightSum;

  // most of the picture: nothing to add and all of it kept
  if (fragChange.a >= 1.0 && dot(fragChange.rgb, vec3(1.0)) <= 0.0) {
    discard;
  }
}

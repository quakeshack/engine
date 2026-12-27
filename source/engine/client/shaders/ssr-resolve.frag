#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DArray;

// Screen-space reflections, the temporal pass (ScreenSpaceReflections.ts): this frame's march is blended with what
// this pass made last frame, at the march's resolution, so the one ray a pixel traces per frame (a direction drawn from a
// rough surface's lobe, a hit or a miss where a bumped floor's rays graze an edge) is averaged over about twenty frames
// instead of flickering. Light and confidence are blended alike, premultiplied: a pixel whose rays hit half the time
// ends up with half the confidence and the light of its hits.
//
// The last result is read where the reflection was last frame: the point a reflection shows lies the hit's distance
// beyond the surface along the line of sight (the mirror image), projected with last frame's camera. For a camera that
// only turns the distance does not matter. What moved or was uncovered is kept from lingering by clipping the old value
// to the range of this frame's around it (mean and deviation, Salvi, "An Excursion in Temporal Supersampling", 2016).

// The two layers of the result (screen-reflection.glsl), which the opaque programs read: the blended light and confidence,
// and this frame's ray as the march left it, for the depth of the surface a texel is of.
layout(location = 0) out vec4 fragLight;
layout(location = 1) out vec4 fragRay;

// This frame's march: light times confidence and confidence, and the hit distance and depth (ssr-march.frag).
uniform sampler2D tHit;
uniform sampler2D tRay;
// What this pass wrote last frame, both layers.
uniform sampler2DArray tHistory;
// How much of it to keep, 0 when there is none.
uniform float uHistoryWeight;
uniform vec3 uViewOrigin;
uniform mat3 uViewAngles;
uniform vec3 uPreviousViewOrigin;
uniform mat3 uPreviousViewAngles;
uniform mat4 uPreviousPerspective;
#include "depth.glsl"
#include "view-projection.glsl"
#include "luminance.glsl"

// How many deviations from the mean of this frame's neighborhood the old value may lie.
const float SSR_VARIANCE_CLIP = 1.25;

void main(void) {
  ivec2 texel = ivec2(gl_FragCoord.xy);
  ivec2 size = textureSize(tHit, 0);
  vec4 current = texelFetch(tHit, texel, 0);
  vec4 ray = texelFetch(tRay, texel, 0);

  fragRay = ray;

  // nothing reflects here, nothing to keep (coherent: whole surfaces take one side)
  if (ray.y <= 0.0) {
    fragLight = vec4(0.0);
    return;
  }

  // the range of this frame's results around, of the texels that reflect
  vec4 sum = vec4(0.0);
  vec4 sumOfSquares = vec4(0.0);
  float count = 0.0;

  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      ivec2 neighbor = clamp(texel + ivec2(x, y), ivec2(0), size - 1);
      float reflects = step(1e-6, texelFetch(tRay, neighbor, 0).y);
      vec4 value = texelFetch(tHit, neighbor, 0);

      sum += value * reflects;
      sumOfSquares += value * value * reflects;
      count += reflects;
    }
  }

  vec4 mean = sum / count;
  vec4 deviation = sqrt(max(sumOfSquares / count - mean * mean, vec4(0.0)));

  vec2 uv = (vec2(texel) + 0.5) / vec2(size);
  vec3 sight = viewDepthToWorld(uv, ray.y, uViewOrigin, uViewAngles, uPerspective) - uViewOrigin;
  vec3 image = uViewOrigin + sight * (1.0 + ray.x / max(length(sight), 1e-4));
  vec3 previousView = worldToView(image, uPreviousViewOrigin, uPreviousViewAngles);
  vec4 previousClip = viewToClip(previousView, uPreviousPerspective);
  vec2 previousUV = previousClip.xy / max(previousClip.w, 1e-4) * 0.5 + 0.5;
  float onPicture = step(0.0, previousUV.x) * step(previousUV.x, 1.0) * step(0.0, previousUV.y) * step(previousUV.y, 1.0) * step(1e-4, previousClip.w);
  vec4 history = clamp(textureLod(tHistory, vec3(previousUV, 0.0), 0.0), mean - deviation * SSR_VARIANCE_CLIP, mean + deviation * SSR_VARIANCE_CLIP);

  // both weighted by 1 / (1 + luminance) (Karis, "High Quality Temporal Supersampling", 2014), so a lone bright hit
  // does not own the average
  float keep = uHistoryWeight * onPicture;
  float currentWeight = (1.0 - keep) / (1.0 + dot(current.rgb, LUMINANCE_WEIGHTS));
  float historyWeight = keep / (1.0 + dot(history.rgb, LUMINANCE_WEIGHTS));

  fragLight = (current * currentWeight + history * historyWeight) / max(currentWeight + historyWeight, 1e-6);
}

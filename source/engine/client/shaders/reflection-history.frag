#version 300 es
precision highp float;
precision highp sampler2D;

out vec4 fragColor;

uniform sampler2D tColor;
uniform sampler2D tEmissive;
uniform sampler2D tDepth;
// The history this pass wrote last frame (black when there is none), and how much of it to keep: 0 for none.
uniform sampler2D tPrevious;
uniform float uTemporalBlend;
uniform float uGamma;
// r_envprobe_emissive: glowing surfaces count this many times more in a reflection than in the lit scene.
uniform float uEmissiveScale;
// The camera of the frame being halved (uPerspective comes with depth.glsl) and the camera of tPrevious.
uniform vec3 uViewOrigin;
uniform mat3 uViewAngles;
uniform vec3 uHistoryViewOrigin;
uniform mat3 uHistoryViewAngles;
uniform mat4 uHistoryPerspective;
#include "depth.glsl"
#include "luminance.glsl"
#include "view-projection.glsl"

// The view model is drawn at gl.depthRange(0.0, 0.3), so everything it covers has a depth below this.
const float VIEW_MODEL_DEPTH_FAR = 0.3;
// How far the depth tPrevious holds where a point lands may differ from the point's own depth in that camera, as a
// share of the depth, for the old color to be the same surface. More is a disocclusion: something else was there.
const float TEMPORAL_DEPTH_TOLERANCE = 0.05;

/**
 * The scene's lit color at a source texel, in the units of the probes: display gamma undone, glow added again.
 * @param texel The texel of the resolved scene, clamped to it.
 */
vec3 litTexel(ivec2 texel) {
  ivec2 clamped = clamp(texel, ivec2(0), textureSize(tColor, 0) - 1);
  vec3 color = texelFetch(tColor, clamped, 0).rgb;
  vec3 emissive = texelFetch(tEmissive, clamped, 0).rgb;

  return min(pow(color, vec3(1.0 / uGamma)) + pow(emissive, vec3(1.0 / uGamma)) * uEmissiveScale, vec3(65000.0));
}

/**
 * Whether tPrevious shows the same surface where a point lands: any of the four texels a bilinear read there mixes
 * holds about the point's depth in tPrevious's camera. A point off its picture, behind its camera or where it has no
 * data (the view model, depth 0) is not.
 * @param uv Where the point lands in tPrevious.
 * @param depth The point's view depth in tPrevious's camera.
 * @returns 1 for the same surface, else 0.
 */
float previousMatches(vec2 uv, float depth) {
  ivec2 size = textureSize(tPrevious, 0);
  ivec2 base = ivec2(floor(uv * vec2(size) - 0.5));
  float tolerance = TEMPORAL_DEPTH_TOLERANCE * depth;
  float matches = 0.0;

  for (int i = 0; i < 4; i++) {
    ivec2 texel = clamp(base + ivec2(i & 1, i >> 1), ivec2(0), size - 1);
    float previousDepth = texelFetch(tPrevious, texel, 0).a;

    matches = max(matches, step(0.0001, previousDepth) * step(abs(previousDepth - depth), tolerance));
  }

  float onPicture = step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0) * step(0.0001, depth);

  return matches * onPicture;
}

// Halves the resolved scene into the picture the next frame's reflections march through: the lit color the way the
// probes hold it (display gamma undone, glow added again), and in alpha the linear view depth of the nearest source
// texel, 0 where only the view model is.
//
// The four texels are averaged weighted by 1 / (1 + luminance) (Karis, "Real Shading in Unreal Engine 4", 2013; the
// first downsample of the bloom in "Next Generation Post Processing in Call of Duty: Advanced Warfare", 2014). A plain
// average lets one glowing or highlighted texel, many times brighter than the rest, own the whole block and every mip
// above it; such a speck comes and goes with each sub-pixel move of the camera, and the reflection of it blinks. An
// even block averages as before.
//
// Then the color is blended with the last history (r_ssr_temporal), so detail that crawls under sub-texel moves of the
// camera averages out over frames instead of flickering in every reflection of it. The point is taken back to the
// world by its depth and this frame's camera and projected with the last history's camera (camera motion only, there
// are no motion vectors); the old color counts only where that history held the same surface there (its depth), and
// is clamped to the range of the 4 × 4 source texels around this one (Karis, "High Quality Temporal Supersampling",
// 2014), so what moved or changed does not linger as a ghost. The blend weights both by 1 / (1 + luminance) as the
// halving does. The depth in alpha is never blended: the march needs this frame's.
void main(void) {
  ivec2 corner = ivec2(gl_FragCoord.xy) * 2;
  vec3 sum = vec3(0.0);
  float weightSum = 0.0;
  float nearest = 1.0e9;

  for (int i = 0; i < 4; i++) {
    ivec2 texel = corner + ivec2(i & 1, i >> 1);
    vec3 lit = litTexel(texel);
    float weight = 1.0 / (1.0 + dot(lit, LUMINANCE_WEIGHTS));
    float depth = texelFetch(tDepth, texel, 0).r;

    sum += lit * weight;
    weightSum += weight;

    if (depth >= VIEW_MODEL_DEPTH_FAR) {
      nearest = min(nearest, linearizeDepth(depth));
    }
  }

  vec3 current = sum / weightSum;
  float currentDepth = nearest > 1.0e8 ? 0.0 : nearest;

  // one value per draw: the whole pass takes the same side
  if (uTemporalBlend > 0.0) {
    // the range of what this frame shows around the block: the 2 × 2 block and a ring of one source texel
    vec3 lowest = current;
    vec3 highest = current;

    for (int y = -1; y <= 2; y++) {
      for (int x = -1; x <= 2; x++) {
        vec3 lit = litTexel(corner + ivec2(x, y));

        lowest = min(lowest, lit);
        highest = max(highest, lit);
      }
    }

    vec2 uv = vec2(corner + 1) / vec2(textureSize(tColor, 0));
    vec3 world = viewDepthToWorld(uv, currentDepth, uViewOrigin, uViewAngles, uPerspective);
    vec3 previousView = worldToView(world, uHistoryViewOrigin, uHistoryViewAngles);
    vec4 previousClip = viewToClip(previousView, uHistoryPerspective);
    vec2 previousUV = previousClip.xy / max(previousClip.w, 0.0001) * 0.5 + 0.5;
    float keep = uTemporalBlend * previousMatches(previousUV, previousView.y) * step(0.0001, currentDepth);
    vec3 previous = clamp(textureLod(tPrevious, previousUV, 0.0).rgb, lowest, highest);
    float currentWeight = (1.0 - keep) / (1.0 + dot(current, LUMINANCE_WEIGHTS));
    float previousWeight = keep / (1.0 + dot(previous, LUMINANCE_WEIGHTS));

    current = (current * currentWeight + previous * previousWeight) / (currentWeight + previousWeight);
  }

  fragColor = vec4(current, currentDepth);
}

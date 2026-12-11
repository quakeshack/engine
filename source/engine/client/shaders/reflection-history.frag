#version 300 es
precision highp float;
precision highp sampler2D;

out vec4 fragColor;

uniform sampler2D tColor;
uniform sampler2D tEmissive;
uniform sampler2D tDepth;
uniform float uGamma;
// r_envprobe_emissive: glowing surfaces count this many times more in a reflection than in the lit scene.
uniform float uEmissiveScale;
#include "depth.glsl"
#include "luminance.glsl"

// The view model is drawn at gl.depthRange(0.0, 0.3), so everything it covers has a depth below this.
const float VIEW_MODEL_DEPTH_FAR = 0.3;

// Halves the resolved scene into the picture the next frame's reflections march through: the lit color the way the
// probes hold it (display gamma undone, glow added again), and in alpha the linear view depth of the nearest source
// texel, 0 where only the view model is.
//
// The four texels are averaged weighted by 1 / (1 + luminance) (Karis, "Real Shading in Unreal Engine 4", 2013; the
// first downsample of the bloom in "Next Generation Post Processing in Call of Duty: Advanced Warfare", 2014). A plain
// average lets one glowing or highlighted texel, many times brighter than the rest, own the whole block and every mip
// above it; such a speck comes and goes with each sub-pixel move of the camera, and the reflection of it blinks. An
// even block averages as before.
void main(void) {
  ivec2 corner = ivec2(gl_FragCoord.xy) * 2;
  vec3 sum = vec3(0.0);
  float weightSum = 0.0;
  float nearest = 1.0e9;

  for (int i = 0; i < 4; i++) {
    ivec2 texel = corner + ivec2(i & 1, i >> 1);
    vec3 color = texelFetch(tColor, texel, 0).rgb;
    vec3 emissive = texelFetch(tEmissive, texel, 0).rgb;
    float depth = texelFetch(tDepth, texel, 0).r;
    vec3 lit = min(pow(color, vec3(1.0 / uGamma)) + pow(emissive, vec3(1.0 / uGamma)) * uEmissiveScale, vec3(65000.0));
    float weight = 1.0 / (1.0 + dot(lit, LUMINANCE_WEIGHTS));

    sum += lit * weight;
    weightSum += weight;

    if (depth >= VIEW_MODEL_DEPTH_FAR) {
      nearest = min(nearest, linearizeDepth(depth));
    }
  }

  fragColor = vec4(sum / weightSum, nearest > 1.0e8 ? 0.0 : nearest);
}

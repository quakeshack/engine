#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

layout(location = 0) out vec4 fragColor;
// The linear view depth of each texel, for the blur, into the picture's second layer (planar-depth.glsl).
layout(location = 1) out vec4 fragDepth;

uniform sampler2D tColor;
uniform sampler2D tEmissive;
uniform sampler2D tDepth;
// r_envprobe_emissive: glowing surfaces count this many times more in a reflection than in the lit scene.
uniform float uEmissiveScale;
// The projection the mirrored view was drawn with: the frame's, its near plane turned onto the mirror (Camera.BeginMirror).
uniform mat4 uMirrorPerspective;
#include "scene-readback.glsl"
#include "planar-depth.glsl"

// Joins the outputs of a mirrored view (PlanarReflections.ts) into the picture a liquid reflects, in the units a
// probe sample has (envprobe-compose.frag): what a surface looks like lit, plus its glow again. In alpha 1 where
// something was drawn and 0 where the depth stayed cleared (the void; the sky writes the depth of its surfaces), so
// the liquid takes its probe there. The color is premultiplied by it: the mip levels the blur reads average only what
// was drawn (planar-downsample.frag makes them, planar-reflection.glsl reads them). The depth of each texel goes into
// the picture's second layer.

/**
 * The linear view depth at a texel of the mirrored view, under its oblique projection: the near plane on the mirror
 * makes the window depth depend on x and y too, so linearizeDepth's two entries do not undo it.
 * @param texel The texel.
 * @param depth Its window depth.
 * @returns The view depth in units (clip w).
 */
float mirroredViewDepth(ivec2 texel, float depth) {
  vec2 ndc = (vec2(texel) + 0.5) / vec2(textureSize(tDepth, 0)) * 2.0 - 1.0;
  mat4 P = uMirrorPerspective;
  // clip z = w × (P[0][2] × (x + P[2][0]) / P[0][0] + P[1][2] × (y + P[2][1]) / P[1][1] - P[2][2]) + P[3][2]
  float slope = P[0][2] * (ndc.x + P[2][0]) / P[0][0] + P[1][2] * (ndc.y + P[2][1]) / P[1][1] - P[2][2];

  // P[3][2] is negative, and so is the denominator in front of the far plane
  return P[3][2] / min(depth * 2.0 - 1.0 - slope, -1e-6);
}

void main(void) {
  ivec2 texel = ivec2(gl_FragCoord.xy);
  vec3 color = texelFetch(tColor, texel, 0).rgb;
  vec3 emissive = texelFetch(tEmissive, texel, 0).rgb;
  float depth = texelFetch(tDepth, texel, 0).r;
  float drawn = 1.0 - step(1.0, depth);

  fragColor = vec4(withGlow(color, emissive, uEmissiveScale) * drawn, drawn);
  // the void counts as far away: a blurred level reaching into it from what was drawn takes the probe's share
  fragDepth = encodePlanarDepth(mix(exp2(PLANAR_DEPTH_LOG_RANGE), mirroredViewDepth(texel, depth), drawn));
}

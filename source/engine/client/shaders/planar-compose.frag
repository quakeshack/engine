#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

out vec4 fragColor;

uniform sampler2D tColor;
uniform sampler2D tEmissive;
uniform sampler2D tDepth;
// r_envprobe_emissive: glowing surfaces count this many times more in a reflection than in the lit scene.
uniform float uEmissiveScale;
// 0 draws the picture's level 0, a texel of the mirrored view for each of its texels; 1 draws its level 1 while
// r_planar_reflections_blur is on, each texel from four of the mirrored view's.
uniform int uHalve;
#include "luminance.glsl"

// Joins the outputs of a mirrored view (PlanarReflections.ts) into the picture a liquid reflects, in the units a
// probe sample has (envprobe-compose.frag): what a surface looks like lit, plus its glow again. In alpha 1 where
// something was drawn and 0 where the depth stayed cleared (the void; the sky writes the depth of its surfaces), so
// the liquid takes its probe there. The color is premultiplied by it: the mip levels the blur reads average only what
// was drawn (planar-reflection.glsl).
//
// Level 1, which every blurrier level is made from, averages its four texels weighted by 1 / (1 + luminance) (Karis,
// as ssr-source.frag does for the screen's picture): a plain average lets one glowing or highlighted texel own the
// whole texel and every level above it, and the reflection of such a speck blinks as the camera moves.
vec4 composeTexel(ivec2 texel) {
  vec3 color = texelFetch(tColor, texel, 0).rgb;
  vec3 emissive = texelFetch(tEmissive, texel, 0).rgb;
  float drawn = 1.0 - step(1.0, texelFetch(tDepth, texel, 0).r);

  return vec4(min(color + emissive * uEmissiveScale, vec3(65000.0)) * drawn, drawn);
}

void main(void) {
  ivec2 pixel = ivec2(gl_FragCoord.xy);

  // one value per draw: the whole pass takes the same side, and level 0 skips the other three reads
  if (uHalve == 0) {
    fragColor = composeTexel(pixel);
  } else {
    ivec2 corner = pixel * 2;
    ivec2 last = textureSize(tColor, 0) - 1;
    vec4 a = composeTexel(min(corner, last));
    vec4 b = composeTexel(min(corner + ivec2(1, 0), last));
    vec4 c = composeTexel(min(corner + ivec2(0, 1), last));
    vec4 d = composeTexel(min(corner + ivec2(1, 1), last));
    vec4 drawn = vec4(a.a, b.a, c.a, d.a);
    // a texel nothing drew has no color and no weight; one that was drawn holds its color whole (drawn is 0 or 1)
    vec4 weights = drawn / (1.0 + vec4(dot(a.rgb, LUMINANCE_WEIGHTS), dot(b.rgb, LUMINANCE_WEIGHTS), dot(c.rgb, LUMINANCE_WEIGHTS), dot(d.rgb, LUMINANCE_WEIGHTS)));
    vec3 color = (a.rgb * weights.x + b.rgb * weights.y + c.rgb * weights.z + d.rgb * weights.w) / max(dot(weights, vec4(1.0)), 1e-6);
    float share = dot(drawn, vec4(0.25));

    fragColor = vec4(color * share, share);
  }
}

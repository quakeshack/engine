#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

out vec4 fragColor;

// The picture, every level sampled: the pass draws into a scratch target, never into the picture it reads.
uniform sampler2D tSource;
// The level below the one drawn, the only one read.
uniform int uSourceLevel;
// 1 weights each box's texels by 1 / (1 + luminance) (Karis), for level 1, made from the sharp picture: a plain
// average lets one glowing or highlighted texel own its texel and every level above it. 0 averages.
uniform float uKaris;
#include "luminance.glsl"

// One mip level of a planar reflection's picture (PlanarReflections.ts) from the level below, for the blur
// (r_planar_reflections_blur): the 13-tap downsample of bloom-extract.frag (Call of Duty: Advanced Warfare), five
// overlapping 2 × 2 boxes of bilinear taps, the middle one half the weight. A texel averages about 6 × 6 texels of the
// level below and shares most of them with its neighbors, so a bright line sliding across the grid moves its light
// from one texel to the next gradually. generateMipmap's 2 × 2 box, which made the levels before, handed it over in a
// step, and the blurred reflection pulsed as the camera moved (plans/reflections-rework.md, R9d).
//
// The picture is premultiplied by alpha, the share of it something was drawn in (planar-compose.frag): a box's color
// is the weighted color of its drawn texels, its alpha their plain average.

/**
 * @param offset Where the tap is, in texels of the level below from the center of this texel.
 * @returns The level below there, bilinear: a tap between four texels averages them.
 */
vec4 sourceTap(vec2 offset) {
  vec2 sourceSize = vec2(textureSize(tSource, uSourceLevel));
  vec2 center = gl_FragCoord.xy / max(floor(sourceSize * 0.5), vec2(1.0));

  return textureLod(tSource, center + offset / sourceSize, float(uSourceLevel));
}

/**
 * @param a A tap, premultiplied.
 * @param b A tap, premultiplied.
 * @param c A tap, premultiplied.
 * @param d A tap, premultiplied.
 * @returns Their average, premultiplied; its color weighted against bright taps while uKaris is 1.
 */
vec4 box(vec4 a, vec4 b, vec4 c, vec4 d) {
  vec4 shares = vec4(a.a, b.a, c.a, d.a);
  vec4 luminances = vec4(
    dot(a.rgb, LUMINANCE_WEIGHTS) / max(a.a, 1e-4),
    dot(b.rgb, LUMINANCE_WEIGHTS) / max(b.a, 1e-4),
    dot(c.rgb, LUMINANCE_WEIGHTS) / max(c.a, 1e-4),
    dot(d.rgb, LUMINANCE_WEIGHTS) / max(d.a, 1e-4)
  );
  // at uKaris 0 every weight is 1, and the color times the share below is the plain average of the premultiplied taps
  vec4 weights = mix(vec4(1.0), 1.0 / (1.0 + luminances), uKaris);
  vec3 color = (a.rgb * weights.x + b.rgb * weights.y + c.rgb * weights.z + d.rgb * weights.w) / max(dot(weights, shares), 1e-6);
  float share = dot(shares, vec4(0.25));

  return vec4(color * share, share);
}

void main(void) {
  vec4 a = sourceTap(vec2(-2.0, -2.0));
  vec4 b = sourceTap(vec2(0.0, -2.0));
  vec4 c = sourceTap(vec2(2.0, -2.0));
  vec4 d = sourceTap(vec2(-1.0, -1.0));
  vec4 e = sourceTap(vec2(1.0, -1.0));
  vec4 f = sourceTap(vec2(-2.0, 0.0));
  vec4 g = sourceTap(vec2(0.0, 0.0));
  vec4 h = sourceTap(vec2(2.0, 0.0));
  vec4 i = sourceTap(vec2(-1.0, 1.0));
  vec4 j = sourceTap(vec2(1.0, 1.0));
  vec4 k = sourceTap(vec2(-2.0, 2.0));
  vec4 l = sourceTap(vec2(0.0, 2.0));
  vec4 m = sourceTap(vec2(2.0, 2.0));

  fragColor = box(d, e, i, j) * 0.5
    + box(a, b, f, g) * 0.125
    + box(b, c, g, h) * 0.125
    + box(f, g, k, l) * 0.125
    + box(g, h, l, m) * 0.125;
}

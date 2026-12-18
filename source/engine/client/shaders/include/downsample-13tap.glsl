// One mip level of a premultiplied picture from the level below: the 13-tap downsample of bloom-extract.frag (Call of
// Duty: Advanced Warfare), five overlapping 2 × 2 boxes of bilinear taps, the middle one half the weight. A texel
// averages about 6 × 6 texels of the level below and shares most of them with its neighbors, so a bright line sliding
// across the grid moves its light from one texel to the next gradually; generateMipmap's 2 × 2 box hands it over in a
// step, and a blurred reflection read from such levels pulses as the camera moves. The pictures reflections read at
// the level of their cone (planar-downsample.frag, ssr-downsample.frag) make their levels with it, so a level is the
// same blur in each, and a reflection that goes from one picture to the other keeps its blur.
//
// The pictures are premultiplied by alpha, the share of them that holds something (what was drawn, what a ray can
// trust): a box's color is the weighted color of those texels, its alpha their plain average.
#include "luminance.glsl"

// Where the taps are, in texels of the level below from the center of the texel made: the downsample13 order.
const vec2 DOWNSAMPLE_13_OFFSETS[13] = vec2[13](
  vec2(-2.0, -2.0), vec2(0.0, -2.0), vec2(2.0, -2.0),
  vec2(-1.0, -1.0), vec2(1.0, -1.0),
  vec2(-2.0, 0.0), vec2(0.0, 0.0), vec2(2.0, 0.0),
  vec2(-1.0, 1.0), vec2(1.0, 1.0),
  vec2(-2.0, 2.0), vec2(0.0, 2.0), vec2(2.0, 2.0)
);

/**
 * @param a A tap, premultiplied.
 * @param b A tap, premultiplied.
 * @param c A tap, premultiplied.
 * @param d A tap, premultiplied.
 * @param karis 1 weights each tap's color by 1 / (1 + luminance) (Karis), 0 averages.
 * @returns Their average, premultiplied.
 */
vec4 premultipliedBox(vec4 a, vec4 b, vec4 c, vec4 d, float karis) {
  vec4 shares = vec4(a.a, b.a, c.a, d.a);
  vec4 luminances = vec4(
    dot(a.rgb, LUMINANCE_WEIGHTS) / max(a.a, 1e-4),
    dot(b.rgb, LUMINANCE_WEIGHTS) / max(b.a, 1e-4),
    dot(c.rgb, LUMINANCE_WEIGHTS) / max(c.a, 1e-4),
    dot(d.rgb, LUMINANCE_WEIGHTS) / max(d.a, 1e-4)
  );
  // at karis 0 every weight is 1, and the color times the share below is the plain average of the premultiplied taps
  vec4 weights = mix(vec4(1.0), 1.0 / (1.0 + luminances), karis);
  vec3 color = (a.rgb * weights.x + b.rgb * weights.y + c.rgb * weights.z + d.rgb * weights.w) / max(dot(weights, shares), 1e-6);
  float share = dot(shares, vec4(0.25));

  return vec4(color * share, share);
}

/**
 * @param taps The level below at DOWNSAMPLE_13_OFFSETS, bilinear (a tap between four texels averages them),
 * premultiplied.
 * @param karis 1 weights each box's taps by brightness (Karis), for a level made from a sharp picture: a plain average
 * lets one glowing or highlighted texel own its texel and every level above it. 0 averages.
 * @returns The texel of the level, premultiplied.
 */
vec4 downsample13(vec4 taps[13], float karis) {
  return premultipliedBox(taps[3], taps[4], taps[8], taps[9], karis) * 0.5
    + premultipliedBox(taps[0], taps[1], taps[5], taps[6], karis) * 0.125
    + premultipliedBox(taps[1], taps[2], taps[6], taps[7], karis) * 0.125
    + premultipliedBox(taps[5], taps[6], taps[10], taps[11], karis) * 0.125
    + premultipliedBox(taps[6], taps[7], taps[11], taps[12], karis) * 0.125;
}

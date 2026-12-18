#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DArray;

out vec4 fragColor;

// The picture, every level sampled: the pass draws into a scratch target, never into the picture it reads. Layer 0 is
// the picture, layer 1 its depth, which has no levels to make.
uniform sampler2DArray tSource;
// The level below the one drawn, the only one read.
uniform int uSourceLevel;
// 1 weights by brightness (Karis), for level 1, made from the sharp picture; 0 averages.
uniform float uKaris;
#include "downsample-13tap.glsl"

// One mip level of a planar reflection's picture (PlanarReflections.ts) from the level below, for the blur by
// roughness and distance (downsample-13tap.glsl). The picture is premultiplied by alpha, the share of it something was
// drawn in (planar-compose.frag).

/**
 * @param offset Where the tap is, in texels of the level below from the center of this texel.
 * @returns The picture's layer at the level below there, bilinear.
 */
vec4 planarPictureTap(vec2 offset) {
  vec2 sourceSize = vec2(textureSize(tSource, uSourceLevel).xy);
  vec2 center = gl_FragCoord.xy / max(floor(sourceSize * 0.5), vec2(1.0));

  return textureLod(tSource, vec3(center + offset / sourceSize, 0.0), float(uSourceLevel));
}

void main(void) {
  vec4 taps[13];

  taps[0] = planarPictureTap(DOWNSAMPLE_13_OFFSETS[0]);
  taps[1] = planarPictureTap(DOWNSAMPLE_13_OFFSETS[1]);
  taps[2] = planarPictureTap(DOWNSAMPLE_13_OFFSETS[2]);
  taps[3] = planarPictureTap(DOWNSAMPLE_13_OFFSETS[3]);
  taps[4] = planarPictureTap(DOWNSAMPLE_13_OFFSETS[4]);
  taps[5] = planarPictureTap(DOWNSAMPLE_13_OFFSETS[5]);
  taps[6] = planarPictureTap(DOWNSAMPLE_13_OFFSETS[6]);
  taps[7] = planarPictureTap(DOWNSAMPLE_13_OFFSETS[7]);
  taps[8] = planarPictureTap(DOWNSAMPLE_13_OFFSETS[8]);
  taps[9] = planarPictureTap(DOWNSAMPLE_13_OFFSETS[9]);
  taps[10] = planarPictureTap(DOWNSAMPLE_13_OFFSETS[10]);
  taps[11] = planarPictureTap(DOWNSAMPLE_13_OFFSETS[11]);
  taps[12] = planarPictureTap(DOWNSAMPLE_13_OFFSETS[12]);

  fragColor = downsample13(taps, uKaris);
}

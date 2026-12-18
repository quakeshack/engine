#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

out vec4 fragColor;

// The picture, every level sampled: the pass draws into a scratch target, never into the picture it reads.
uniform sampler2D tSource;
// The level below the one drawn, the only one read.
uniform int uSourceLevel;
// 1 weights by brightness (Karis), 0 averages; level 0 was weighted so when it was made (ssr-source.frag).
uniform float uKaris;
#include "downsample-13tap.glsl"

// One mip level of the picture liquids and glass march against (ssr-source.frag, ScreenSpaceReflections.ts) from the
// level below, for the cone of a rough or wavy reflection (ssr.glsl): the planar picture's downsample, so a level is the
// same blur in both (downsample-13tap.glsl). The picture is premultiplied by alpha, how far a texel can be trusted.

/**
 * @param offset Where the tap is, in texels of the level below from the center of this texel.
 * @returns The level below there, bilinear.
 */
vec4 screenPictureTap(vec2 offset) {
  vec2 sourceSize = vec2(textureSize(tSource, uSourceLevel));
  vec2 center = gl_FragCoord.xy / max(floor(sourceSize * 0.5), vec2(1.0));

  return textureLod(tSource, center + offset / sourceSize, float(uSourceLevel));
}

void main(void) {
  vec4 taps[13];

  taps[0] = screenPictureTap(DOWNSAMPLE_13_OFFSETS[0]);
  taps[1] = screenPictureTap(DOWNSAMPLE_13_OFFSETS[1]);
  taps[2] = screenPictureTap(DOWNSAMPLE_13_OFFSETS[2]);
  taps[3] = screenPictureTap(DOWNSAMPLE_13_OFFSETS[3]);
  taps[4] = screenPictureTap(DOWNSAMPLE_13_OFFSETS[4]);
  taps[5] = screenPictureTap(DOWNSAMPLE_13_OFFSETS[5]);
  taps[6] = screenPictureTap(DOWNSAMPLE_13_OFFSETS[6]);
  taps[7] = screenPictureTap(DOWNSAMPLE_13_OFFSETS[7]);
  taps[8] = screenPictureTap(DOWNSAMPLE_13_OFFSETS[8]);
  taps[9] = screenPictureTap(DOWNSAMPLE_13_OFFSETS[9]);
  taps[10] = screenPictureTap(DOWNSAMPLE_13_OFFSETS[10]);
  taps[11] = screenPictureTap(DOWNSAMPLE_13_OFFSETS[11]);
  taps[12] = screenPictureTap(DOWNSAMPLE_13_OFFSETS[12]);

  fragColor = downsample13(taps, uKaris);
}

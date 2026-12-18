// How far away what a planar reflection's picture shows is (PlanarReflections.ts): the linear view depth of the
// mirrored view at each texel, in level 0 of the picture's second layer (RGBA8, or half floats with HDR probes, whose
// 10 bits of mantissa hold a byte over 255 exactly), for the blur to measure the reflected ray. The mirrored camera
// sees a point at the view coordinates the frame's camera sees its mirror image behind the plane at, so the depth is
// that of the reflected point as seen through the mirror, with the frame's projection.
// Stored as log2 of the depth in 16 bits over red and green: a step of 0.02 % of the depth, from 1 unit to
// 2^PLANAR_DEPTH_LOG_RANGE.

// The farthest depth kept, as a power of two; farther, and the void where nothing was drawn, keep this one.
const float PLANAR_DEPTH_LOG_RANGE = 16.0;

/**
 * @param depth Linear view depth in units.
 * @returns What a texel of the depth picture holds.
 */
vec4 encodePlanarDepth(float depth) {
  float quantized = floor(clamp(log2(max(depth, 1.0)) / PLANAR_DEPTH_LOG_RANGE, 0.0, 1.0) * 65535.0 + 0.5);
  float high = floor(quantized / 256.0);

  return vec4(high, quantized - high * 256.0, 0.0, 255.0) / 255.0;
}

/**
 * @param texel A texel of the depth picture, read without filtering (a filter mixes the two bytes apart).
 * @returns The linear view depth in units.
 */
float decodePlanarDepth(vec4 texel) {
  vec2 bytes = floor(texel.rg * 255.0 + 0.5);

  return exp2((bytes.x * 256.0 + bytes.y) / 65535.0 * PLANAR_DEPTH_LOG_RANGE);
}

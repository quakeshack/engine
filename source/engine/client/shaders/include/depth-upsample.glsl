// How a pass at a larger size reads a smaller picture without mixing two surfaces: the four nearest texels, bilinear,
// those that lie at another depth left out. The caller reads its four texels itself, what they hold differs.

// A texel whose depth differs more than this share from the pixel's, divided by the picture's rows, is of another
// surface: 5% at 540 rows. The fewer rows, the more of a receding floor lies between two of them.
const float UPSAMPLE_DEPTH_TOLERANCE_ROWS = 27.0;

/**
 * Where a pixel lies between the texels of the smaller picture.
 * @param pixel The pixel.
 * @param size The size of the target the pixel is of.
 * @param pictureSize The size of the smaller picture.
 * @returns In texels, 0 at the center of the first one: the whole part is the first of the four texels, the fraction
 * what upsampleWeight takes.
 */
vec2 upsamplePosition(ivec2 pixel, ivec2 size, ivec2 pictureSize) {
  return (vec2(pixel) + 0.5) * vec2(pictureSize) / vec2(size) - 0.5;
}

/**
 * How much one of the four texels counts.
 * @param offset Which one, 0 or 1 on each axis.
 * @param fraction Where the pixel lies between them, from upsamplePosition.
 * @param texelDepth The texel's linear view depth.
 * @param pixelDepth The pixel's linear view depth.
 * @param rows The rows of the smaller picture.
 * @returns Its bilinear weight, 0 for a texel of another surface. Never quite 0 for one of the same, so a pixel whose
 * near texels are all of another surface takes the far one.
 */
float upsampleWeight(ivec2 offset, vec2 fraction, float texelDepth, float pixelDepth, float rows) {
  vec2 bilinear = mix(1.0 - fraction, fraction, vec2(offset));
  float sameSurface = step(abs(texelDepth - pixelDepth), UPSAMPLE_DEPTH_TOLERANCE_ROWS / rows * pixelDepth);

  return (bilinear.x * bilinear.y + 1e-4) * sameSurface;
}

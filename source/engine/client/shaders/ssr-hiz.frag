#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

// The depth pyramid screen-space reflections are traced through (ScreenSpaceReflections.ts). Level 0 is the scene's
// depth as the depth buffer holds it (window depth, which a ray's projection interpolates linearly across the screen),
// the nearest of the pixels each texel covers where the pyramid is smaller than the scene (r_ssr_rows); each level above holds the nearest of the 2 × 2 texels below it, and of a third column or row where the level below
// has an odd size, so a texel of level L stands for 2^L × 2^L texels of level 0 (the last one of a row or column for
// what is left up to the edge).

out vec4 fragDepth;

// Level 0: the resolved depth of the scene. Above: the pyramid itself, its base level set to the level below.
uniform sampler2D tSource;
// 0 to fill level 0 from the scene's depth, 1 to halve the level below.
uniform int uHalve;
// The size of level 0.
uniform ivec2 uTargetSize;
#include "scene-readback.glsl"

// Which of the scene's pixels a texel of level 0 covers. In whole numbers, so a pyramid that does not divide the scene
// evenly still covers all of it, and a point at a share of the scene lies at the same share of the pyramid.

/**
 * @param texel A texel of the grid.
 * @param gridSize The size of the grid.
 * @param sceneSize The size of the scene.
 * @returns The first pixel the texel covers.
 */
ivec2 gridTexelStart(ivec2 texel, ivec2 gridSize, ivec2 sceneSize) {
  return texel * sceneSize / gridSize;
}

/**
 * @param texel A texel of the grid.
 * @param gridSize The size of the grid.
 * @param sceneSize The size of the scene.
 * @returns The pixel after the last one the texel covers, some of it or all.
 */
ivec2 gridTexelEnd(ivec2 texel, ivec2 gridSize, ivec2 sceneSize) {
  return ((texel + 1) * sceneSize + gridSize - 1) / gridSize;
}

/**
 * @param texel A texel of the level below, clamped to it.
 * @returns Its depth.
 */
float sourceDepth(ivec2 texel) {
  return texelFetch(tSource, clamp(texel, ivec2(0), textureSize(tSource, 0) - 1), 0).r;
}

void main(void) {
  ivec2 texel = ivec2(gl_FragCoord.xy);

  // one value per draw: the whole pass takes the same side
  if (uHalve == 0) {
    ivec2 sceneSize = textureSize(tSource, 0);
    ivec2 start = gridTexelStart(texel, uTargetSize, sceneSize);
    ivec2 end = gridTexelEnd(texel, uTargetSize, sceneSize);
    float nearestDrawn = 1.0;

    // the size of the grid is the same for the whole pass: every fragment reads as many pixels, give or take one row
    for (int y = start.y; y < end.y; y++) {
      for (int x = start.x; x < end.x; x++) {
        float depth = texelFetch(tSource, ivec2(x, y), 0).r;

        // nothing a ray through the world meets is on the view model: it counts as far
        nearestDrawn = min(nearestDrawn, mix(1.0, depth, step(VIEW_MODEL_DEPTH_FAR, depth)));
      }
    }

    fragDepth = vec4(nearestDrawn);
    return;
  }

  ivec2 sourceSize = textureSize(tSource, 0);
  ivec2 size = max(sourceSize / 2, ivec2(1));
  ivec2 corner = texel * 2;
  float nearest = min(
    min(sourceDepth(corner), sourceDepth(corner + ivec2(1, 0))),
    min(sourceDepth(corner + ivec2(0, 1)), sourceDepth(corner + ivec2(1, 1)))
  );

  // the last column and row take what an odd size leaves over; only the texels along the edge take this side
  bool extraColumn = (sourceSize.x & 1) == 1 && texel.x == size.x - 1;
  bool extraRow = (sourceSize.y & 1) == 1 && texel.y == size.y - 1;

  if (extraColumn) {
    nearest = min(nearest, min(sourceDepth(corner + ivec2(2, 0)), sourceDepth(corner + ivec2(2, 1))));
  }

  if (extraRow) {
    nearest = min(nearest, min(sourceDepth(corner + ivec2(0, 2)), sourceDepth(corner + ivec2(1, 2))));
  }

  if (extraColumn && extraRow) {
    nearest = min(nearest, sourceDepth(corner + ivec2(2, 2)));
  }

  fragDepth = vec4(nearest);
}

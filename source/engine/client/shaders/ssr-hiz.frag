#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

// The depth pyramid screen-space reflections are traced through (ScreenSpaceReflections.ts). Level 0 is the scene's
// depth as the depth buffer holds it (window depth, which a ray's projection interpolates linearly across the screen);
// each level above holds the nearest of the 2 × 2 texels below it, and of a third column or row where the level below
// has an odd size, so a texel of level L stands for 2^L × 2^L texels of level 0 (the last one of a row or column for
// what is left up to the edge).

out vec4 fragDepth;

// Level 0: the resolved depth of the scene. Above: the pyramid itself, its base level set to the level below.
uniform sampler2D tSource;
// 0 to fill level 0 from the scene's depth, 1 to halve the level below.
uniform int uHalve;

// The view model is drawn at gl.depthRange(0.0, 0.3): nothing a ray through the world meets, so it counts as far.
const float VIEW_MODEL_DEPTH_FAR = 0.3;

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
    float depth = texelFetch(tSource, texel, 0).r;

    fragDepth = vec4(mix(1.0, depth, step(VIEW_MODEL_DEPTH_FAR, depth)));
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

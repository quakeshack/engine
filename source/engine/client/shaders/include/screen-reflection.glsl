// What the screen shows where the reflected ray of an opaque surface meets it: the result of the screen-space passes
// (ScreenSpaceReflections.ts), which traced it in a small view of the frame before the scene is drawn. The opaque
// programs swap it for their probe's share of the reflection while they shade, before gamma and fog; ssr-source.frag
// does the same to the small view itself.

// The temporal pass's result (ssr-resolve.frag), at the march's resolution: one array of two layers, so that it takes
// one sampler. brush has no more to spare, this is its 16th.
uniform highp sampler2DArray tTracedReflection;
// Texels of the result per pixel of the target that is drawn; 0 while there is none to show, in the passes that keep
// the probe alone (the small view, mirrored views, probe bakes, the view model, what is blended).
uniform vec2 uTracedReflectionScale;
// r_ssr_debug: 0 the picture, 1 the confidence, 2 the screen's reflection alone, 3 where the rays hit.
uniform int uTracedReflectionDebug;

// Layer 0: the light the rays found times the confidence, in lit units, and the confidence.
const int TRACED_LIGHT_LAYER = 0;
// Layer 1: how far the ray went (x), the linear view depth of the surface it left (y, 0 where nothing reflects) and
// where it hit (zw).
const int TRACED_RAY_LAYER = 1;

// A texel whose depth differs more than this share from the pixel's, divided by the result's rows, is of another
// surface: 5% at 540 rows. The fewer rows, the more of a receding floor lies between two of them.
const float TRACED_DEPTH_TOLERANCE_ROWS = 27.0;

/**
 * What the screen shows along the reflected ray of a pixel: the four nearest texels of the result, bilinear, leaving out
 * those of another surface (at another depth).
 * @param pixel The pixel's center, gl_FragCoord.xy in the pass that draws the surface.
 * @param viewDepth The surface's linear view depth there, 1.0 / gl_FragCoord.w.
 * @param weight How much what is reflected weighs in the surface's color: nothing is read where it is 0.
 * @returns The light in lit units, and in alpha how much of the probe's share it replaces: 0 where the rays missed and
 * where the pass has no result.
 */
vec4 tracedReflection(vec2 pixel, float viewDepth, float weight) {
  // the scale is one value per draw, and whole surfaces reflect or do not: neighboring fragments take the same side
  if (uTracedReflectionScale.x <= 0.0 || weight <= 0.0) {
    return vec4(0.0);
  }

  ivec2 size = textureSize(tTracedReflection, 0).xy;
  // in texels, 0 at the center of the first one
  vec2 position = pixel * uTracedReflectionScale - 0.5;
  ivec2 base = ivec2(floor(position));
  vec2 fraction = position - vec2(base);
  float tolerance = TRACED_DEPTH_TOLERANCE_ROWS / float(size.y) * viewDepth;
  vec4 sum = vec4(0.0);
  float weightSum = 0.0;

  for (int i = 0; i < 4; i++) {
    ivec2 offset = ivec2(i & 1, i >> 1);
    ivec2 texel = clamp(base + offset, ivec2(0), size - 1);
    vec2 bilinear = mix(1.0 - fraction, fraction, vec2(offset));
    float texelDepth = texelFetch(tTracedReflection, ivec3(texel, TRACED_RAY_LAYER), 0).y;
    // never quite 0 for a texel of the same surface, so a pixel whose near texels are all of another takes the far one
    float texelWeight = (bilinear.x * bilinear.y + 1e-4) * step(abs(texelDepth - viewDepth), tolerance);

    sum += texelFetch(tTracedReflection, ivec3(texel, TRACED_LIGHT_LAYER), 0) * texelWeight;
    weightSum += texelWeight;
  }

  vec4 traced = sum / max(weightSum, 1e-6);

  return vec4(traced.rgb / max(traced.a, 1e-4), clamp(traced.a, 0.0, 1.0));
}

/**
 * What to add to a lit color that holds the probe's share of a reflection, to have the screen's in its place as far as
 * the rays are to be trusted.
 * @param traced What the screen shows, from tracedReflection.
 * @param reflection The probe's share as the color holds it, already weighted, and in alpha the weight.
 * @returns The change in lit units. It can be negative, by no more than the probe's share.
 */
vec3 tracedReflectionSwap(vec4 traced, vec4 reflection) {
  return traced.a * (traced.rgb * reflection.a - reflection.rgb);
}

/**
 * The color of a fragment, or what r_ssr_debug shows in its place where the surface reflects.
 * @param color The display color.
 * @param pixel The pixel's center.
 * @param viewDepth The surface's linear view depth there.
 * @param weight How much what is reflected weighs in the surface's color.
 * @param gamma The exponent the display color was made with.
 * @returns The color to draw.
 */
vec3 tracedReflectionDebugView(vec3 color, vec2 pixel, float viewDepth, float weight, float gamma) {
  // a uniform and the weight, as in tracedReflection
  if (uTracedReflectionDebug == 0 || weight <= 0.0) {
    return color;
  }

  vec4 traced = tracedReflection(pixel, viewDepth, weight);

  switch (uTracedReflectionDebug) {
    case 2:
      return pow(traced.rgb * traced.a, vec3(gamma));
    case 3: {
      ivec2 last = textureSize(tTracedReflection, 0).xy - 1;
      vec4 ray = texelFetch(tTracedReflection, ivec3(min(ivec2(pixel * uTracedReflectionScale), last), TRACED_RAY_LAYER), 0);

      return vec3(ray.zw, 0.0) * step(1e-6, ray.x);
    }
    default:
      return vec3(traced.a);
  }
}

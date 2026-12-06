// Screen-space reflections: the reflected ray of a liquid or glass surface is marched through the depth of the scene
// and, where it meets a surface that is on screen, that surface's color is what the reflection shows. The copies come
// from PostProcess.copySceneColor (color and emissive) and sceneDepthCopy, made by the transparent pass before the
// reflecting item. Everything here is for a fragment that is drawn in that pass; where the ray misses, the caller
// keeps the reflection probe.
#include "refraction.glsl"

uniform sampler2D tDepth;
// The emissive output of the scene, copied with the color for the items that reflect.
uniform sampler2D tSceneEmissive;
uniform vec2 uScreenSize;
uniform vec3 uViewOrigin;
uniform mat3 uViewAngles;
// 1 when this draw reflects on screen (its copies were made for it), 0 when not.
uniform float uSSR;
// r_envprobe_emissive: how much brighter glowing surfaces are in a reflection than in the lit scene.
uniform float uSSREmissive;

// Steps of the march: the first one is SSR_FIRST_STEP units long and each is SSR_STEP_GROWTH times the one before, so
// the 24 steps reach about 1500 units and are finest near the surface.
const int SSR_STEPS = 24;
const float SSR_FIRST_STEP = 8.0;
const float SSR_STEP_GROWTH = 1.15;
const int SSR_REFINEMENTS = 4;
// How far behind the depth of the scene a point may be and still count as a hit. Anything deeper is a ray that
// passed behind an object. This also ignores the view model, which is drawn into the depth buffer at depthRange(0, 0.3).
const float SSR_THICKNESS = 32.0;
// How blurry the picture is: the radius, as a share of the screen, of the five taps around the hit, at the surface and
// at SSR_BLUR_FULL_DISTANCE units of travel. The farther the ray went, the blurrier, like a rough mirror's.
const float SSR_BLUR_NEAR = 0.004;
const float SSR_BLUR_FAR = 0.016;
const float SSR_BLUR_FULL_DISTANCE = 512.0;
// Share of the screen next to its edges over which the reflection fades into the probe.
const float SSR_EDGE_FADE = 0.1;

/**
 * Where a point is on the screen, and how far it is behind (positive) or in front of (negative) what the scene shows
 * there. A point outside the screen or behind the eye is far in front, so it never counts as a hit.
 * @param position World position.
 * @param uv Receives the screen position.
 * @returns The difference of the view depths, in units.
 */
float ssrDepthGap(vec3 position, out vec2 uv) {
  vec3 viewPosition = uViewAngles * (position - uViewOrigin);
  vec4 clip = uPerspective * vec4(viewPosition.xz, -viewPosition.y, 1.0);

  uv = clip.xy / max(clip.w, 0.0001) * 0.5 + 0.5;

  float onScreen = step(0.0001, clip.w) * step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);
  float sceneDepth = linearizeDepth(textureLod(tDepth, uv, 0.0).r);

  return mix(-1.0e4, viewPosition.y - sceneDepth, onScreen);
}

/**
 * Marches a ray from a surface through the depth of the scene.
 * @param origin The surface point, world space.
 * @param direction The reflected view direction, unit length.
 * @returns The color of what the ray hit in display units, with the emissive of the hit added at uSSREmissive, and in
 * alpha how much to trust it: 0 for a miss, fading out toward the edges of the screen, the end of the march and rays
 * that point back at the eye.
 */
vec4 traceScreenSpaceReflection(vec3 origin, vec3 direction) {
  vec3 forward = vec3(uViewAngles[0][1], uViewAngles[1][1], uViewAngles[2][1]);
  float facing = smoothstep(0.0, 0.3, dot(direction, forward));

  vec3 near = origin;
  vec3 far = origin;
  vec2 uv = vec2(0.0);
  float stepLength = SSR_FIRST_STEP;
  float progress = 0.0;
  bool found = false;

  // The march is coherent: neighboring fragments of a liquid or glass face reflect in similar directions.
  for (int i = 0; i < SSR_STEPS; i++) {
    far = near + direction * stepLength;

    float gap = ssrDepthGap(far, uv);

    if (gap > 0.0 && gap < SSR_THICKNESS) {
      found = true;
      progress = float(i) / float(SSR_STEPS);
      break;
    }

    near = far;
    stepLength *= SSR_STEP_GROWTH;
  }

  if (!found) {
    return vec4(0.0);
  }

  // narrow the hit down between the last point in front of the scene and the first one behind it
  for (int i = 0; i < SSR_REFINEMENTS; i++) {
    vec3 middle = (near + far) * 0.5;

    if (ssrDepthGap(middle, uv) > 0.0) {
      far = middle;
    } else {
      near = middle;
    }
  }

  float gap = ssrDepthGap(far, uv);
  vec2 edgeDistance = min(uv, 1.0 - uv);
  float edge = clamp(min(edgeDistance.x, edgeDistance.y) / SSR_EDGE_FADE, 0.0, 1.0);
  float ending = 1.0 - smoothstep(0.6, 1.0, progress);
  // the refinement can end on a point that is not on a surface after all
  float solid = (1.0 - smoothstep(0.5, 1.0, gap / SSR_THICKNESS)) * step(0.0, gap);
  float confidence = edge * ending * facing * solid;

  float blur = mix(SSR_BLUR_NEAR, SSR_BLUR_FAR, clamp(length(far - origin) / SSR_BLUR_FULL_DISTANCE, 0.0, 1.0));
  vec2 tap = vec2(blur, blur * uScreenSize.x / uScreenSize.y);
  vec2 offsets[4] = vec2[4](vec2(tap.x, 0.0), vec2(-tap.x, 0.0), vec2(0.0, tap.y), vec2(0.0, -tap.y));
  vec3 color = textureLod(tSceneColor, uv, 0.0).rgb + textureLod(tSceneEmissive, uv, 0.0).rgb * uSSREmissive;

  for (int i = 0; i < 4; i++) {
    vec2 tapUV = clamp(uv + offsets[i], vec2(0.0), vec2(1.0));

    color += textureLod(tSceneColor, tapUV, 0.0).rgb + textureLod(tSceneEmissive, tapUV, 0.0).rgb * uSSREmissive;
  }

  color *= 0.2;

  return vec4(color, confidence);
}

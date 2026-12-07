// Screen-space reflections: the reflected ray of a surface is marched through the picture of the last frame, the
// reflection history (ReflectionHistory.ts): its color in lit units, its alpha the linear view depth. Where the ray
// meets something that is in that picture, that is what the surface reflects; where it misses, the caller keeps the
// reflection probe. The march projects with the camera the history was captured with, so camera motion needs no
// special care: a ray that leaves the old view simply misses.

uniform sampler2D tReflectionHistory;
uniform vec3 uHistoryViewOrigin;
uniform mat3 uHistoryViewAngles;
uniform mat4 uHistoryPerspective;
// The highest mip level of the history.
uniform float uHistoryMaxLod;
// 1 when screen-space reflections are on and the history holds a frame, 0 when not (and inside a probe bake).
uniform float uSSR;

// Steps of the march: the first one is SSR_FIRST_STEP units long and each is SSR_STEP_GROWTH times the one before, so
// the 24 steps reach about 1500 units and are finest near the surface.
const int SSR_STEPS = 24;
const float SSR_FIRST_STEP = 8.0;
const float SSR_STEP_GROWTH = 1.15;
const int SSR_REFINEMENTS = 4;
// How far behind the depth of the scene a point may be and still count as a hit. Anything deeper is a ray that
// passed behind an object.
const float SSR_THICKNESS = 32.0;
// Share of the screen next to its edges over which the reflection fades into the probe.
const float SSR_EDGE_FADE = 0.1;
// Roughness from which the reflection starts to fade out of the screen's picture, and at which it is gone: a rough
// surface shows the probe's blurred picture, not a sharp copy of the screen.
const float SSR_ROUGH_START = 0.4;
const float SSR_MAX_ROUGHNESS = 0.7;
// A reflection weaker than this is not worth the march.
const float SSR_MIN_WEIGHT = 0.02;
// The same for models, whose weight is the Fresnel above F0: 0.04 marches the rim, where the Fresnel has risen to
// about twice ENTITY_F0 (N·V under about 0.4 at the model roughnesses).
const float SSR_MIN_WEIGHT_ENTITY = 0.04;
// Radius of the cone a rough reflection averages over, per unit of travel at roughness 1.
const float SSR_CONE_SPREAD = 0.5;

/**
 * Where a point is on the history, and how far it is behind (positive) or in front of (negative) what the history
 * shows there. A point outside the picture, behind the eye or where the history has no data (the view model) is far in
 * front, so it never counts as a hit.
 * @param position World position.
 * @param uv Receives the position in the history.
 * @returns The difference of the view depths, in units.
 */
float ssrDepthGap(vec3 position, out vec2 uv) {
  vec3 viewPosition = uHistoryViewAngles * (position - uHistoryViewOrigin);
  vec4 clip = uHistoryPerspective * vec4(viewPosition.xz, -viewPosition.y, 1.0);

  uv = clip.xy / max(clip.w, 0.0001) * 0.5 + 0.5;

  float historyDepth = textureLod(tReflectionHistory, uv, 0.0).a;
  float usable = step(0.0001, clip.w) * step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0) * step(0.0001, historyDepth);

  return mix(-1.0e4, viewPosition.y - historyDepth, usable);
}

/**
 * How much a hit counts on a surface of this roughness: 1 up to SSR_ROUGH_START, 0 from SSR_MAX_ROUGHNESS.
 * @param roughness Perceptual roughness of the surface.
 */
float ssrRoughnessFade(float roughness) {
  return 1.0 - smoothstep(SSR_ROUGH_START, SSR_MAX_ROUGHNESS, roughness);
}

/**
 * Whether a reflection is worth marching: its weight, faded the way the hit's confidence fades with roughness, must
 * pass the threshold. A surface too rough to show a hit never marches.
 * @param weight How much the reflection contributes to the surface.
 * @param roughness Perceptual roughness of the surface.
 * @param threshold The least weight worth a march.
 */
bool ssrWorthMarching(float weight, float roughness, float threshold) {
  return weight * ssrRoughnessFade(roughness) > threshold;
}

/**
 * Marches a ray from a surface through the history.
 * @param origin The surface point, world space.
 * @param direction The reflected view direction, unit length.
 * @param roughness Perceptual roughness of the surface: a rough one reads a blurrier mip and fades out of the screen's
 * picture altogether.
 * @returns The color of what the ray hit in the units of the lit color, before gamma, and in alpha how much to trust
 * it: 0 for a miss, fading out toward the edges of the picture, the end of the march, rays that point back at the
 * eye and rough surfaces.
 */
vec4 traceScreenSpaceReflection(vec3 origin, vec3 direction, float roughness) {
  vec3 forward = vec3(uHistoryViewAngles[0][1], uHistoryViewAngles[1][1], uHistoryViewAngles[2][1]);
  float facing = smoothstep(0.0, 0.3, dot(direction, forward));

  vec3 near = origin;
  vec3 far = origin;
  vec2 uv = vec2(0.0);
  float stepLength = SSR_FIRST_STEP;
  float progress = 0.0;
  bool found = false;

  // The march is coherent: neighboring fragments of a face reflect in similar directions.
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
  float confidence = edge * ending * facing * solid * ssrRoughnessFade(roughness);

  // the farther the ray went and the rougher the surface, the wider the cone and the blurrier the mip it reads
  float hitDepth = max((uHistoryViewAngles * (far - uHistoryViewOrigin)).y, 1.0);
  float texelUnits = 2.0 * hitDepth / (uHistoryPerspective[1][1] * float(textureSize(tReflectionHistory, 0).y));
  float coneRadius = length(far - origin) * roughness * SSR_CONE_SPREAD;
  float lod = clamp(log2(max(coneRadius / texelUnits, 1.0)), 0.0, uHistoryMaxLod);
  vec3 color = textureLod(tReflectionHistory, uv, lod).rgb;

  return vec4(color, confidence);
}

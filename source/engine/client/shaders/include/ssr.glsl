// Screen-space reflections: the reflected ray of a surface is marched through the picture of the last frame, the
// reflection history (ReflectionHistory.ts): its color in lit units, its alpha the linear view depth. Where the ray
// meets something that is in that picture, that is what the surface reflects; where it misses, the caller keeps the
// reflection probe. The march projects with the camera the history was captured with, so camera motion needs no
// special care: a ray that leaves the old view simply misses.

#include "view-projection.glsl"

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
// A hit on a point less than this many history texels from the reflecting surface's own plane is that surface, not
// something in front of it. The history is half resolution and keeps the nearest depth of four texels, so a floor seen
// at a grazing angle reads up to about one texel's size (in height, at any angle) closer than it is, and a ray rising
// just above it would count as behind it: the floor reflected itself, and through the history's glow kept brightening.
const float SSR_PLANE_TEXELS = 2.0;

/**
 * Where a point is on the history, and how far it is behind (positive) or in front of (negative) what the history
 * shows there. A point outside the picture, behind the eye or where the history has no data (the view model) is far in
 * front, so it never counts as a hit.
 * @param position World position.
 * @param uv Receives the position in the history.
 * @param viewDepth Receives the point's view depth in the history's camera.
 * @returns The difference of the view depths, in units.
 */
float ssrDepthGap(vec3 position, out vec2 uv, out float viewDepth) {
  vec3 viewPosition = worldToView(position, uHistoryViewOrigin, uHistoryViewAngles);
  vec4 clip = viewToClip(viewPosition, uHistoryPerspective);

  uv = clip.xy / max(clip.w, 0.0001) * 0.5 + 0.5;
  viewDepth = viewPosition.y;

  // The depth of one texel, never filtered (the history's filter is linear, for the color's cone): between a near and
  // a far texel a filtered depth is a surface that is not there, and rays hit it as ghosts along every silhouette that
  // shift with each move of the camera.
  ivec2 historySize = textureSize(tReflectionHistory, 0);
  ivec2 texel = min(ivec2(clamp(uv, 0.0, 1.0) * vec2(historySize)), historySize - 1);
  float historyDepth = texelFetch(tReflectionHistory, texel, 0).a;
  float usable = step(0.0001, clip.w) * step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0) * step(0.0001, historyDepth);

  return mix(-1.0e4, viewPosition.y - historyDepth, usable);
}

/**
 * Whether what the history shows behind a point of the ray lies on the plane of the surface the ray left: the ray met
 * its own surface, which a ray leaving a plane never does (see SSR_PLANE_TEXELS).
 * @param position The point of the ray, world space.
 * @param viewDepth Its view depth, from ssrDepthGap.
 * @param gap Its depth gap, from ssrDepthGap.
 * @param origin The surface point the ray left.
 * @param planeNormal The normal of the surface's plane; zero for a surface without one (a model), which never matches.
 * @param tolerancePerDepth How far from the plane still counts as on it, per unit of view depth.
 */
bool ssrOnOwnPlane(vec3 position, float viewDepth, float gap, vec3 origin, vec3 planeNormal, float tolerancePerDepth) {
  float sceneDepth = viewDepth - gap;
  vec3 scenePoint = uHistoryViewOrigin + (position - uHistoryViewOrigin) * (sceneDepth / max(viewDepth, 0.0001));

  return abs(dot(scenePoint - origin, planeNormal)) < tolerancePerDepth * sceneDepth;
}

/**
 * How much a hit counts on a surface of this roughness: 1 up to SSR_ROUGH_START, 0 from SSR_MAX_ROUGHNESS.
 * @param roughness Perceptual roughness of the surface.
 */
float ssrRoughnessFade(float roughness) {
  return 1.0 - smoothstep(SSR_ROUGH_START, SSR_MAX_ROUGHNESS, roughness);
}

/**
 * How much of a screen-space hit a reflection takes, by the weight it is shown with: 0 up to the threshold (not worth
 * the march, the probe alone), rising to 1 at twice the threshold. The weight is faded the way the hit's confidence
 * fades with roughness, so a surface too rough to show a hit never marches. A hard switch at the threshold made every
 * fragment whose weight sits near it jump between the probe and the screen: a flat face (a weapon's blade) all at once
 * as N·V crossed it, a bumped floor texel by texel. The probe and the screen rarely agree (the probe holds lamps at
 * r_envprobe_emissive), so the jump showed as a highlight that went and came back while moving.
 * @param weight How much the reflection contributes to the surface.
 * @param roughness Perceptual roughness of the surface.
 * @param threshold The least weight worth a march.
 * @returns What to scale the hit's confidence with; above 0 means march.
 */
float ssrWeightFade(float weight, float roughness, float threshold) {
  return smoothstep(threshold, 2.0 * threshold, weight * ssrRoughnessFade(roughness));
}

/**
 * How far the reflected directions of neighboring pixels point apart, the pixel's own cone: per unit of travel, the
 * width the pixel covers at the hit. A flat mirror spreads by the pixel's angle, a bumped or curved surface by much more,
 * and then a single tap at the hit picks one spot of a wide area, a different one with every move of the camera: the
 * reflection crawls and sparkles. Call it where all fragments of the quad run (outside a branch that differs from one
 * fragment to the next): derivatives are undefined in divergent control flow.
 * @param direction The reflected view direction.
 */
float ssrPixelSpread(vec3 direction) {
  return max(length(dFdx(direction)), length(dFdy(direction)));
}

// r_envprobe_debug modes that show the march alone: the hit's confidence as gray, and the hit's color at full strength.
const int SSR_DEBUG_CONFIDENCE = 6;
const int SSR_DEBUG_COLOR = 7;
// ... where the hit landed (world-space bands) and the mip level it was read at
const int SSR_DEBUG_POSITION = 8;
const int SSR_DEBUG_LOD = 9;
// Size of the bands of SSR_DEBUG_POSITION, in units.
const float SSR_DEBUG_BAND = 32.0;

// Set by traceScreenSpaceReflection for the debug modes: the hit's world position and the mip level of the read.
vec3 ssrDebugHitPosition = vec3(0.0);
float ssrDebugLod = 0.0;

/**
 * What a fragment shows in the march's debug modes, in lit units (the caller applies gamma as for the lit color): a
 * fragment that did not march is dark blue, a miss black; else the confidence (gray, linear on screen) or the hit's
 * color however little it is trusted, the position (world-space bands of SSR_DEBUG_BAND) or the mip level (gray, 0 to
 * the highest). The history is captured from the screen, so in these modes it holds the last debug picture: the
 * color mode reads that, not the lit scene; the others depend only on depth.
 * @param mode SSR_DEBUG_CONFIDENCE, SSR_DEBUG_COLOR, SSR_DEBUG_POSITION or SSR_DEBUG_LOD.
 * @param marched Whether the fragment marched.
 * @param hit What traceScreenSpaceReflection returned.
 * @param gamma The display gamma the caller applies afterwards.
 */
vec3 ssrDebugColor(int mode, bool marched, vec4 hit, float gamma) {
  float found = step(0.0001, hit.a);
  vec3 shown = hit.rgb * found;

  switch (mode) {
    case SSR_DEBUG_CONFIDENCE:
      shown = pow(vec3(hit.a), vec3(1.0 / gamma));
      break;
    case SSR_DEBUG_POSITION:
      shown = pow(fract(ssrDebugHitPosition / SSR_DEBUG_BAND), vec3(1.0 / gamma)) * found;
      break;
    case SSR_DEBUG_LOD:
      shown = pow(vec3(ssrDebugLod / max(uHistoryMaxLod, 1.0)), vec3(1.0 / gamma)) * found;
      break;
    default:
      break;
  }

  return marched ? shown : pow(vec3(0.0, 0.0, 0.25), vec3(1.0 / gamma));
}

/**
 * Marches a ray from a surface through the history.
 * @param origin The surface point, world space.
 * @param direction The reflected view direction, unit length.
 * @param roughness Perceptual roughness of the surface: a rough one reads a blurrier mip and fades out of the screen's
 * picture altogether.
 * @param pixelSpread The pixel's own cone, from ssrPixelSpread: the mip read is at least as blurry as the area the
 * pixel's rays cover.
 * @param planeNormal The normal of the surface's plane, so the ray does not hit the surface it left; zero for a surface
 * without one (a model).
 * @returns The color of what the ray hit in the units of the lit color, before gamma, and in alpha how much to trust
 * it: 0 for a miss, fading out toward the edges of the picture, the end of the march, rays that point back at the
 * eye and rough surfaces.
 */
vec4 traceScreenSpaceReflection(vec3 origin, vec3 direction, float roughness, float pixelSpread, vec3 planeNormal) {
  vec3 forward = vec3(uHistoryViewAngles[0][1], uHistoryViewAngles[1][1], uHistoryViewAngles[2][1]);
  float facing = smoothstep(0.0, 0.3, dot(direction, forward));
  // the size of a history texel per unit of view depth (its height at that depth: 2 × depth × tan(fov/2) / rows)
  float texelUnitsPerDepth = 2.0 / (uHistoryPerspective[1][1] * float(textureSize(tReflectionHistory, 0).y));
  // zero without a plane, so nothing counts as on it
  float planeTolerancePerDepth = SSR_PLANE_TEXELS * texelUnitsPerDepth * dot(planeNormal, planeNormal);

  vec3 near = origin;
  vec3 hit = origin;
  vec2 uv = vec2(0.0);
  float viewDepth = 0.0;
  float hitGap = 0.0;
  // the surface point itself is in front of the scene
  float previousGap = -1.0;
  float stepLength = SSR_FIRST_STEP;
  float progress = 0.0;
  bool found = false;

  // The march is coherent: neighboring fragments of a face reflect in similar directions.
  for (int i = 0; i < SSR_STEPS; i++) {
    vec3 far = near + direction * stepLength;
    float gap = ssrDepthGap(far, uv, viewDepth);

    // A candidate is where the ray goes behind the scene: from in front of it within this step, however long the
    // step is, or less than SSR_THICKNESS behind it after it was hidden. Testing the thickness at the step's end alone
    // skipped a wall whenever a long step (beyond about 160 units) landed deeper than that behind it, which depends on
    // the distance: bands of hits and misses across a floor seen at a grazing angle.
    if (gap > 0.0 && (gap < SSR_THICKNESS || previousGap <= 0.0)) {
      // narrow it down between the last point in front of the scene and the first one behind it
      vec3 front = near;
      vec3 behind = far;

      for (int j = 0; j < SSR_REFINEMENTS; j++) {
        vec3 middle = (front + behind) * 0.5;

        if (ssrDepthGap(middle, uv, viewDepth) > 0.0) {
          behind = middle;
        } else {
          front = middle;
        }
      }

      // a hit lies on a surface (not behind the edge of one the ray passed) and not on the surface it left; else the
      // ray goes on
      float refinedGap = ssrDepthGap(behind, uv, viewDepth);

      if (refinedGap < SSR_THICKNESS && !ssrOnOwnPlane(behind, viewDepth, refinedGap, origin, planeNormal, planeTolerancePerDepth)) {
        hit = behind;
        hitGap = refinedGap;
        progress = float(i) / float(SSR_STEPS);
        found = true;
        break;
      }
    }

    previousGap = gap;
    near = far;
    stepLength *= SSR_STEP_GROWTH;
  }

  if (!found) {
    return vec4(0.0);
  }

  vec2 edgeDistance = min(uv, 1.0 - uv);
  float edge = clamp(min(edgeDistance.x, edgeDistance.y) / SSR_EDGE_FADE, 0.0, 1.0);
  float ending = 1.0 - smoothstep(0.6, 1.0, progress);
  // the deeper behind the surface the narrowed point still is, the less it is on it
  float solid = 1.0 - smoothstep(0.5, 1.0, hitGap / SSR_THICKNESS);
  float confidence = edge * ending * facing * solid * ssrRoughnessFade(roughness);

  // the farther the ray went and the rougher the surface, the wider the cone and the blurrier the mip it reads; never
  // narrower than what the pixel's rays cover, or the read aliases
  float hitDepth = max(viewDepth, 1.0);
  float texelUnits = hitDepth * texelUnitsPerDepth;
  float travel = length(hit - origin);
  float coneRadius = travel * max(roughness * SSR_CONE_SPREAD, pixelSpread);
  float lod = clamp(log2(max(coneRadius / texelUnits, 1.0)), 0.0, uHistoryMaxLod);
  vec3 color = textureLod(tReflectionHistory, uv, lod).rgb;

  ssrDebugHitPosition = hit;
  ssrDebugLod = lod;

  return vec4(color, confidence);
}

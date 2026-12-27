// Screen-space rays traced through this frame's depth pyramid (ssr-hiz.frag, ScreenSpaceReflections.ts): the march of
// the screen pass (ssr-march.frag) and the forward march of what is drawn after it, liquids and glass (ssr.glsl). The
// pyramid holds window depth of the small view, which leaves the view model out, so a ray never hits the view model.
#include "depth.glsl"
#include "screen-projection.glsl"

uniform sampler2D tHiZ;
// The levels of the depth pyramid.
uniform int uHiZLevels;

// Steps through the pyramid: one is a texel of a level, up or down a level, or past a thin object the ray went behind.
const int SSR_MAX_ITERATIONS = 64;
const int SSR_MAX_LEVEL = 7;
// How far a ray goes, in units.
const float SSR_MAX_DISTANCE = 2048.0;
// How far behind the depth of the scene a ray may be and still hit it; deeper, it passed behind an object.
const float SSR_THICKNESS = 32.0;
// Share of the screen next to its edges over which a hit fades into the probe.
const float SSR_EDGE_FADE = 0.1;
// A hit less than this many texels of the pyramid from the plane of the surface the ray left is that surface, not something in front
// of it: a floor seen at a grazing angle reads up to about a pixel's size (in height, at any angle) closer than it is,
// and a ray rising just above it would count as behind it.
const float SSR_PLANE_TEXELS = 2.0;
// How far above the face's plane a ray is bent, as the least cosine to the geometric normal.
const float HORIZON_MARCH_LIFT = 0.02;

/**
 * A reflected direction lifted just above the face it leaves: a bumped normal or a liquid's wave can mirror the view
 * below the face, and a ray that starts into the face would hit the surface it left. The probe's reflection fades out
 * there instead (horizonOcclusion, specular.glsl).
 * @param direction The reflected direction, unit length.
 * @param faceNormal The geometric normal of the face, unit length.
 * @returns The direction, unit length, at least HORIZON_MARCH_LIFT above the face.
 */
vec3 liftAboveFace(vec3 direction, vec3 faceNormal) {
  return normalize(direction + faceNormal * max(0.0, HORIZON_MARCH_LIFT - dot(direction, faceNormal)));
}

/**
 * A reflected ray as a line on the screen: from its origin to where it leaves the screen, passes the near plane, comes
 * short of the far one or has gone SSR_MAX_DISTANCE, whichever is first.
 * @param origin Where it starts, world space, in front of the camera.
 * @param direction Where it goes, unit length.
 * @param size The size of the pyramid the ray is traced through: its lengths are in texels of level 0.
 * @param start Receives its start, from viewToScreen.
 * @param delta Receives its end minus its start.
 * @returns How many texels it covers along the longer axis; under 1 it goes nowhere on the screen.
 */
float screenRay(vec3 origin, vec3 direction, vec2 size, out vec3 start, out vec3 delta) {
  vec3 startView = worldToView(origin, uViewOrigin, uViewAngles);
  vec3 directionView = uViewAngles * direction;
  float near = uPerspective[3][2] / (uPerspective[2][2] - 1.0);
  float far = uPerspective[3][2] / (uPerspective[2][2] + 1.0);
  float limitDepth = directionView.y < 0.0 ? near * 1.01 : far * 0.999;
  float travel = min(SSR_MAX_DISTANCE, max((limitDepth - startView.y) / (abs(directionView.y) < 1e-6 ? 1e-6 : directionView.y), 0.0));

  start = viewToScreen(startView, size);
  delta = viewToScreen(startView + directionView * travel, size) - start;

  vec2 toEdge = (mix(vec2(0.0), size, step(0.0, delta.xy)) - start.xy) / vec2(abs(delta.x) < 1e-5 ? 1e-5 : delta.x, abs(delta.y) < 1e-5 ? 1e-5 : delta.y);

  delta *= clamp(min(toEdge.x, toEdge.y), 0.0, 1.0);

  return max(abs(delta.x), abs(delta.y));
}

/**
 * Traces a ray across the screen through the depth pyramid (the min-Z traversal of Uludag, "Hi-Z Screen-Space Cone-
 * Traced Reflections", GPU Pro 5, 2014): a texel of a level whose nearest depth is behind the ray all along its span
 * is passed in one step and the next one is looked at a level up; one the ray may go behind is looked at a level down;
 * at level 0 the ray hits where it reaches the depth, unless it is deeper than SSR_THICKNESS behind it there (it passed
 * behind something thin, and goes on) or the point is on the plane the ray left. The ray is a straight line on the
 * screen and in window depth, so it is a parameter t from 0 to 1 between its two ends.
 * @param start The ray's start, from screenRay.
 * @param delta Its end minus its start.
 * @param tStart Where along it to start.
 * @param planePoint A point of the plane the ray left.
 * @param planeNormal That plane's normal.
 * @param planeTolerancePerDepth How far from the plane still counts as on it, per unit of view depth; 0 for none.
 * @param gap Receives how far behind the depth the ray was at the hit, in units.
 * @returns The t of the hit, -1 for a miss.
 */
float traceDepthPyramid(vec3 start, vec3 delta, float tStart, vec3 planePoint, vec3 planeNormal, float planeTolerancePerDepth, out float gap) {
  vec2 size = vec2(textureSize(tHiZ, 0));
  int maxLevel = min(uHiZLevels - 1, SSR_MAX_LEVEL);
  // a component that is 0 keeps its sign and never decides an exit
  vec2 safeDelta = vec2(abs(delta.x) < 1e-5 ? 1e-5 : delta.x, abs(delta.y) < 1e-5 ? 1e-5 : delta.y);
  vec2 heading = step(0.0, safeDelta);
  // a hundredth of a texel along the ray: past a texel's edge into the next one
  float nudge = 0.01 / max(abs(delta.x), abs(delta.y));
  float t = tStart;
  int level = 0;

  gap = 0.0;

  for (int i = 0; i < SSR_MAX_ITERATIONS; i++) {
    if (t > 1.0) {
      break;
    }

    vec3 point = start + delta * t;
    float cellSize = exp2(float(level));
    ivec2 levelSize = textureSize(tHiZ, level);
    ivec2 cell = clamp(ivec2(point.xy / cellSize), ivec2(0), levelSize - 1);
    float nearest = texelFetch(tHiZ, cell, level).r;
    // the last texel of a row or column covers what is left up to the edge
    vec2 low = vec2(cell) * cellSize;
    vec2 high = mix(low + cellSize, size, vec2(equal(cell, levelSize - 1)));
    vec2 exits = (mix(low, high, heading) - start.xy) / safeDelta;
    // never behind where it is (rounding at an edge), never past the ray's end
    float exitT = clamp(min(exits.x, exits.y), t, 1.0);
    float farthest = max(point.z, start.z + delta.z * exitT);

    if (farthest < nearest) {
      t = exitT + nudge;
      level = min(level + 1, maxLevel);
      continue;
    }

    if (level > 0) {
      level--;
      continue;
    }

    // a ray going away reaches the depth inside the texel, one coming closer was behind it from the start
    float reachT = delta.z > 0.0 ? clamp((nearest - start.z) / delta.z, t, exitT) : t;
    vec3 reached = start + delta * reachT;
    float sceneDepth = linearizeDepth(nearest);
    float rayGap = linearizeDepth(reached.z) - sceneDepth;

    // the cheap tests first: most candidates the ray passed behind never need the point of the scene rebuilt
    if (rayGap < SSR_THICKNESS && nearest < 1.0) {
      vec3 scenePoint = viewDepthToWorld((vec2(cell) + 0.5) / size, sceneDepth, uViewOrigin, uViewAngles, uPerspective);
      bool onOwnPlane = abs(dot(scenePoint - planePoint, planeNormal)) < planeTolerancePerDepth * sceneDepth;

      if (!onOwnPlane) {
        gap = rayGap;
        return reachT;
      }
    }

    t = exitT + nudge;
  }

  return -1.0;
}

/**
 * How much a hit counts by the way the ray points: nothing for a ray toward the eye, whose hit is seen from its other
 * side, fading in up to a ray at about 17° away from the camera's plane. A caller may skip the trace where it is 0.
 * @param direction The ray's direction.
 * @returns 0 to 1.
 */
float screenRayFacing(vec3 direction) {
  vec3 forward = vec3(uViewAngles[0][1], uViewAngles[1][1], uViewAngles[2][1]);

  return smoothstep(0.0, 0.3, dot(direction, forward));
}

/**
 * How much a hit counts by where and how it was found: it fades into the probe toward the edges of the screen, the end
 * of the ray, for rays toward the eye (screenRayFacing) and for points the ray was well behind.
 * @param hitUV Where it hit, 0 to 1.
 * @param hitDistance How far the ray went, in units.
 * @param direction The ray's direction.
 * @param gap How far behind the depth the ray was, from traceDepthPyramid.
 * @returns 0 to 1.
 */
float screenHitConfidence(vec2 hitUV, float hitDistance, vec3 direction, float gap) {
  vec2 edgeDistance = min(hitUV, 1.0 - hitUV);
  float edge = clamp(min(edgeDistance.x, edgeDistance.y) / SSR_EDGE_FADE, 0.0, 1.0);
  float ending = 1.0 - smoothstep(0.7, 1.0, hitDistance / SSR_MAX_DISTANCE);
  float solid = 1.0 - smoothstep(0.5, 1.0, gap / SSR_THICKNESS);

  return edge * ending * screenRayFacing(direction) * solid;
}

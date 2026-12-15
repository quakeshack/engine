#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

// Screen-space reflections, the march (ScreenSpaceReflections.ts): at half resolution, the pixel of each 2 × 2 block
// that reflects the most traces one reflected ray through this frame's depth pyramid (ssr-hiz.frag) and reads what it
// hits in this frame's opaque color. A smooth surface traces its mirror direction; a rough one a direction drawn from
// its GGX lobe, another one every frame, which the temporal pass (ssr-resolve.frag) averages.

// In RGB the light the ray found, times the confidence; in A the confidence: 0 for a miss.
layout(location = 0) out vec4 fragHit;
// x: how far the ray went to the hit, y: the linear view depth of the pixel that traced it (0 where nothing in the
// block reflects), zw: where it hit (the debug view of the hit points).
layout(location = 1) out vec4 fragRay;

uniform sampler2D tDepth;
uniform sampler2D tHiZ;
uniform sampler2D tColor;
uniform sampler2D tEmissive;
uniform sampler2D tReflection;
uniform sampler2D tSurface;
uniform vec3 uViewOrigin;
uniform mat3 uViewAngles;
// r_envprobe_emissive: glowing surfaces count this many times more in a reflection than in the lit scene, as in a probe.
uniform float uEmissiveScale;
// The levels of the depth pyramid.
uniform int uHiZLevels;
// Counts frames, so a rough surface draws another direction from its lobe in each.
uniform int uFrame;
#include "depth.glsl"
#include "view-projection.glsl"
#include "display-color.glsl"
#include "surface-encoding.glsl"
#include "specular.glsl"

// The view model is drawn at gl.depthRange(0.0, 0.3); it keeps the reflection of its probe.
const float VIEW_MODEL_DEPTH_FAR = 0.3;
// Steps through the pyramid: one is a texel of a level, up or down a level, or past a thin object the ray went behind.
const int SSR_MAX_ITERATIONS = 64;
const int SSR_MAX_LEVEL = 7;
// How far a ray goes, in units.
const float SSR_MAX_DISTANCE = 2048.0;
// How far behind the depth of the scene a ray may be and still hit it; deeper, it passed behind an object.
const float SSR_THICKNESS = 32.0;
// Share of the screen next to its edges over which a hit fades into the probe.
const float SSR_EDGE_FADE = 0.1;
// A hit less than this many texels from the plane of the surface the ray left is that surface (see ssr.glsl).
const float SSR_PLANE_TEXELS = 2.0;
// How far the ray starts off the surface, along the face's normal, per unit of view depth.
const float SSR_ORIGIN_BIAS = 0.001;
// The share of the GGX lobe directions are drawn from: its long tail costs noise, not detail (Stachowiak, "Stochastic
// Screen-Space Reflections", 2015).
const float SSR_LOBE_TRUNCATION = 0.7;
const float PI = 3.14159265;

/**
 * Where a pixel of the scene is in the world.
 * @param texel The pixel.
 * @param size The size of the scene.
 */
vec3 sceneWorldPosition(ivec2 texel, vec2 size) {
  float depth = texelFetch(tDepth, texel, 0).r;

  return viewDepthToWorld((vec2(texel) + 0.5) / size, linearizeDepth(depth), uViewOrigin, uViewAngles, uPerspective);
}

/**
 * The normal of the face a pixel lies on, from the depth around it: the stored normal is the bumped one, and a ray has
 * to leave the face's plane, not the bump's. Of the two neighbors on each axis the nearer one is taken, the farther one
 * may be on another surface.
 * @param texel The pixel.
 * @param position Its world position.
 * @param size The size of the scene.
 * @returns A unit normal facing the camera.
 */
vec3 faceNormalFromDepth(ivec2 texel, vec3 position, vec2 size) {
  ivec2 last = ivec2(size) - 1;
  vec3 right = sceneWorldPosition(min(texel + ivec2(1, 0), last), size) - position;
  vec3 left = position - sceneWorldPosition(max(texel - ivec2(1, 0), ivec2(0)), size);
  vec3 up = sceneWorldPosition(min(texel + ivec2(0, 1), last), size) - position;
  vec3 down = position - sceneWorldPosition(max(texel - ivec2(0, 1), ivec2(0)), size);
  vec3 alongX = mix(left, right, step(dot(right, right), dot(left, left)));
  vec3 alongY = mix(down, up, step(dot(up, up), dot(down, down)));
  vec3 normal = normalize(cross(alongX, alongY));

  return normal * sign(dot(normal, uViewOrigin - position) + 1e-6);
}

/**
 * Interleaved gradient noise (Jimenez, "Next Generation Post Processing in Call of Duty: Advanced Warfare", 2014).
 * @param pixel A pixel.
 * @returns A value from 0 to 1 that differs from each neighbor's.
 */
float interleavedGradientNoise(vec2 pixel) {
  return fract(52.9829189 * fract(dot(pixel, vec2(0.06711056, 0.00583715))));
}

/**
 * Two random numbers for a pixel and frame: noise across the screen, stepped by the golden ratio from frame to frame,
 * so each pixel's sequence covers its range evenly.
 * @param pixel The pixel.
 * @param frame The frame counter.
 */
vec2 rayRandom(vec2 pixel, int frame) {
  vec2 noise = vec2(interleavedGradientNoise(pixel), interleavedGradientNoise(pixel + vec2(47.0, 17.0)));

  return fract(noise + float(frame & 1023) * vec2(0.6180340, 0.7548777));
}

/**
 * A normal drawn from the GGX distribution of the normals the view sees (Heitz, "Sampling the GGX Distribution of
 * Visible Normals", 2018), in the frame of the surface (z its normal).
 * @param view The direction to the eye, unit length, z above 0.
 * @param alpha The GGX alpha, roughness squared.
 * @param random Two numbers from 0 to 1.
 * @returns A unit normal.
 */
vec3 sampleVisibleNormal(vec3 view, float alpha, vec2 random) {
  vec3 stretched = normalize(vec3(alpha * view.xy, view.z));
  float lengthSquared = dot(stretched.xy, stretched.xy);
  vec3 axisA = lengthSquared > 0.0 ? vec3(-stretched.y, stretched.x, 0.0) * inversesqrt(lengthSquared) : vec3(1.0, 0.0, 0.0);
  vec3 axisB = cross(stretched, axisA);
  float radius = sqrt(random.x);
  float angle = 2.0 * PI * random.y;
  float a = radius * cos(angle);
  float s = 0.5 * (1.0 + stretched.z);
  float b = mix(sqrt(1.0 - a * a), radius * sin(angle), s);
  vec3 normal = a * axisA + b * axisB + sqrt(max(0.0, 1.0 - a * a - b * b)) * stretched;

  return normalize(vec3(alpha * normal.xy, max(normal.z, 0.0)));
}

/**
 * Two unit vectors that make an orthonormal frame with a normal (Duff et al., "Building an Orthonormal Basis,
 * Revisited", 2017).
 * @param normal A unit normal.
 * @param tangent Receives the first.
 * @param bitangent Receives the second.
 */
void surfaceFrame(vec3 normal, out vec3 tangent, out vec3 bitangent) {
  float side = normal.z >= 0.0 ? 1.0 : -1.0;
  float a = -1.0 / (side + normal.z);
  float b = normal.x * normal.y * a;

  tangent = vec3(1.0 + side * normal.x * normal.x * a, side * b, -side * normal.x);
  bitangent = vec3(b, side + normal.y * normal.y * a, -normal.y);
}

/**
 * A view-space point on the screen.
 * @param viewPosition From worldToView, in front of the near plane.
 * @param size The size of the scene.
 * @returns x and y in pixels, z the window depth the depth buffer holds.
 */
vec3 viewToScreen(vec3 viewPosition, vec2 size) {
  vec4 clip = viewToClip(viewPosition, uPerspective);
  vec3 device = clip.xyz / clip.w;

  return vec3((device.xy * 0.5 + 0.5) * size, device.z * 0.5 + 0.5);
}

/**
 * Traces a ray across the screen through the depth pyramid (the min-Z traversal of Uludag, "Hi-Z Screen-Space Cone-
 * Traced Reflections", GPU Pro 5, 2014): a texel of a level whose nearest depth is behind the ray all along its span
 * is passed in one step and the next one is looked at a level up; one the ray may go behind is looked at a level down;
 * at level 0 the ray hits where it reaches the depth, unless it is deeper than SSR_THICKNESS behind it there (it passed
 * behind something thin, and goes on) or the point is on the plane the ray left. The ray is a straight line on the
 * screen and in window depth, so it is a parameter t from 0 to 1 between its two ends.
 * @param start The ray's start, from viewToScreen.
 * @param delta Its end minus its start.
 * @param tStart Where along it to start.
 * @param planePoint A point of the plane the ray left.
 * @param planeNormal That plane's normal.
 * @param planeTolerancePerDepth How far from the plane still counts as on it, per unit of view depth.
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
    vec3 scenePoint = viewDepthToWorld((vec2(cell) + 0.5) / size, sceneDepth, uViewOrigin, uViewAngles, uPerspective);
    bool onOwnPlane = abs(dot(scenePoint - planePoint, planeNormal)) < planeTolerancePerDepth * sceneDepth;

    if (rayGap < SSR_THICKNESS && !onOwnPlane && nearest < 1.0) {
      gap = rayGap;
      return reachT;
    }

    t = exitT + nudge;
  }

  return -1.0;
}

void main(void) {
  ivec2 halfTexel = ivec2(gl_FragCoord.xy);
  ivec2 sceneSize = textureSize(tDepth, 0);
  vec2 size = vec2(sceneSize);

  // the pixel of the block that reflects the most traces for it; the view model does not count, nor what nothing drew
  // (the far plane: the outputs are not cleared, the void keeps an earlier frame's)
  ivec2 texel = min(halfTexel * 2, sceneSize - 1);
  float weight = 0.0;

  for (int i = 0; i < 4; i++) {
    ivec2 candidate = min(halfTexel * 2 + ivec2(i & 1, i >> 1), sceneSize - 1);
    float candidateDepth = texelFetch(tDepth, candidate, 0).r;
    float drawn = step(VIEW_MODEL_DEPTH_FAR, candidateDepth) * (1.0 - step(1.0, candidateDepth));
    float candidateWeight = texelFetch(tReflection, candidate, 0).a * drawn;
    float better = step(weight + 1e-6, candidateWeight);

    weight = mix(weight, candidateWeight, better);
    texel = ivec2(mix(vec2(texel), vec2(candidate), better));
  }

  fragHit = vec4(0.0);
  fragRay = vec4(0.0);

  // nothing in the block reflects: no ray (coherent, whole surfaces take one side)
  if (weight <= 0.0) {
    return;
  }

  vec3 position = sceneWorldPosition(texel, size);
  float viewDepth = linearizeDepth(texelFetch(tDepth, texel, 0).r);
  vec4 surface = texelFetch(tSurface, texel, 0);
  vec3 normal = decodeSurfaceNormal(surface.rg);
  vec3 faceNormal = faceNormalFromDepth(texel, position, size);
  vec3 view = normalize(uViewOrigin - position);

  fragRay.y = viewDepth;

  // the mirror direction of a smooth surface, a direction from the lobe of a rough one
  vec3 tangent;
  vec3 bitangent;
  surfaceFrame(normal, tangent, bitangent);

  vec3 localView = normalize(vec3(dot(view, tangent), dot(view, bitangent), max(dot(view, normal), 1e-4)));
  vec2 random = rayRandom(vec2(halfTexel), uFrame) * vec2(SSR_LOBE_TRUNCATION, 1.0);
  vec3 localHalf = sampleVisibleNormal(localView, max(surface.b * surface.b, 0.002), random);
  vec3 halfVector = tangent * localHalf.x + bitangent * localHalf.y + normal * localHalf.z;
  vec3 direction = reflect(-view, halfVector);

  // a bumped normal can mirror the view below the face; the ray is lifted just above it, as the probe's reflection
  // fades out there (horizonOcclusion)
  direction = normalize(direction + faceNormal * max(0.0, HORIZON_MARCH_LIFT - dot(direction, faceNormal)));

  // the ray on the screen, kept in front of the near plane, short of the far one and on the screen
  vec3 origin = position + faceNormal * (SSR_ORIGIN_BIAS * viewDepth);
  vec3 startView = worldToView(origin, uViewOrigin, uViewAngles);
  vec3 directionView = uViewAngles * direction;
  float near = uPerspective[3][2] / (uPerspective[2][2] - 1.0);
  float far = uPerspective[3][2] / (uPerspective[2][2] + 1.0);
  float limitDepth = directionView.y < 0.0 ? near * 1.01 : far * 0.999;
  float travel = min(SSR_MAX_DISTANCE, max((limitDepth - startView.y) / (abs(directionView.y) < 1e-6 ? 1e-6 : directionView.y), 0.0));
  vec3 start = viewToScreen(startView, size);
  vec3 delta = viewToScreen(startView + directionView * travel, size) - start;
  vec2 toEdge = (mix(vec2(0.0), size, step(0.0, delta.xy)) - start.xy) / vec2(abs(delta.x) < 1e-5 ? 1e-5 : delta.x, abs(delta.y) < 1e-5 ? 1e-5 : delta.y);

  delta *= clamp(min(toEdge.x, toEdge.y), 0.0, 1.0);

  float screenLength = max(abs(delta.x), abs(delta.y));

  // a ray along the line of sight goes nowhere on the screen
  if (screenLength < 1.0) {
    return;
  }

  // the size of a texel per unit of view depth (its height at that depth: 2 × depth × tan(fov/2) / rows)
  float planeTolerancePerDepth = SSR_PLANE_TEXELS * 2.0 / (uPerspective[1][1] * size.y);
  float gap;
  float hitT = traceDepthPyramid(start, delta, 1.0 / screenLength, position, faceNormal, planeTolerancePerDepth, gap);

  if (hitT < 0.0) {
    return;
  }

  vec3 hit = start + delta * hitT;
  vec2 hitUV = hit.xy / size;
  vec3 hitPosition = viewDepthToWorld(hitUV, linearizeDepth(hit.z), uViewOrigin, uViewAngles, uPerspective);
  float hitDistance = distance(hitPosition, position);
  float hitFog = texelFetch(tSurface, clamp(ivec2(hit.xy), ivec2(0), sceneSize - 1), 0).a;
  vec3 forward = vec3(uViewAngles[0][1], uViewAngles[1][1], uViewAngles[2][1]);

  // fading into the probe toward the edges of the screen, the end of the ray, rays toward the eye (what they hit is
  // seen from its other side), points the ray was well behind and what fog hides
  vec2 edgeDistance = min(hitUV, 1.0 - hitUV);
  float edge = clamp(min(edgeDistance.x, edgeDistance.y) / SSR_EDGE_FADE, 0.0, 1.0);
  float ending = 1.0 - smoothstep(0.7, 1.0, hitDistance / SSR_MAX_DISTANCE);
  float facing = smoothstep(0.0, 0.3, dot(direction, forward));
  float solid = 1.0 - smoothstep(0.5, 1.0, gap / SSR_THICKNESS);
  float clear = smoothstep(DISPLAY_COLOR_MIN_FOG, 2.0 * DISPLAY_COLOR_MIN_FOG, hitFog);
  float confidence = edge * ending * facing * solid * clear;

  // the light at the hit as the probes hold it: gamma and fog taken out, glow added again
  vec3 radiance = displayToLit(textureLod(tColor, hitUV, 0.0).rgb, hitFog)
    + displayToLit(textureLod(tEmissive, hitUV, 0.0).rgb, hitFog) * uEmissiveScale;

  fragHit = vec4(min(radiance, vec3(65000.0)) * confidence, confidence);
  fragRay = vec4(hitDistance, viewDepth, hitUV);
}

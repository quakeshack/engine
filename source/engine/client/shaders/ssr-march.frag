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
uniform sampler2D tColor;
uniform sampler2D tEmissive;
uniform sampler2D tReflection;
uniform sampler2D tSurface;
// r_envprobe_emissive: glowing surfaces count this many times more in a reflection than in the lit scene, as in a probe.
uniform float uEmissiveScale;
// Counts frames, so a rough surface draws another direction from its lobe in each.
uniform int uFrame;
#include "ssr-trace.glsl"
#include "display-color.glsl"
#include "surface-encoding.glsl"
#include "specular.glsl"

// The view model is drawn at gl.depthRange(0.0, 0.3); it keeps the reflection of its probe.
const float VIEW_MODEL_DEPTH_FAR = 0.3;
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
  vec3 start;
  vec3 delta;
  float screenLength = screenRay(origin, direction, size, start, delta);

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
  // the hit fades into the probe where it was found badly (screenHitConfidence) and where fog hides it
  float clear = smoothstep(DISPLAY_COLOR_MIN_FOG, 2.0 * DISPLAY_COLOR_MIN_FOG, hitFog);
  float confidence = screenHitConfidence(hitUV, hitDistance, direction, gap) * clear;

  // the light at the hit as the probes hold it: gamma and fog taken out, glow added again
  vec3 radiance = displayToLit(textureLod(tColor, hitUV, 0.0).rgb, hitFog)
    + displayToLit(textureLod(tEmissive, hitUV, 0.0).rgb, hitFog) * uEmissiveScale;

  fragHit = vec4(min(radiance, vec3(65000.0)) * confidence, confidence);
  fragRay = vec4(hitDistance, viewDepth, hitUV);
}

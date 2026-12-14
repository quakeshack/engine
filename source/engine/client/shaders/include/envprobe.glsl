// Reflection probes: the baked surroundings of a point, sampled along the reflected view direction. Every probe is a
// layer of one array of octahedral maps (octahedral.glsl), prefiltered, one mip level per roughness step. Its alpha holds
// how far from the probe each texel's surface is, which, with the box the room fits in, lets a reflection stay on the
// walls it shows while the camera moves (parallax correction). What is known of each probe is a row of a data texture,
// read by index, so a draw names its probes by index and nothing else (EnvProbeAtlas).
precision highp sampler2DArray;

#include "luminance.glsl"
#include "octahedral.glsl"

uniform sampler2DArray tEnvProbes;
// A row of texels per probe (EnvProbeAtlas.writeRow): 0 the origin and the last mip level, 1 the box's minimum corner
// and the luminance of the light at the probe (0 when unknown), 2 the box's maximum corner and 1 when the probe is shown,
// 3 to 8 the ambient cube (+X, -X, +Y, -Y, +Z, -Z), 9 and 10 the influence box (not read yet).
uniform highp sampler2D tEnvProbeData;
// The probes of the draw: x the one the surface mostly reflects, y one blended in near the plane equally far from both;
// -1 for none, and y is -1 whenever x is.
uniform ivec2 uProbeSlots;
// r_envprobe_strength.
uniform float uEnvProbeStrength;
// r_envprobe_debug.
uniform int uEnvProbeDebug;
// r_envprobe_blend: half width of the blend band.
uniform float uEnvProbeBlend;
// r_envprobe_occlusion.
uniform float uEnvProbeOcclusion;
// r_envprobe_parallax and HDR probes: 1 = refine the box's guess against the distances in the probe's alpha, 0 = box only.
uniform int uEnvProbeParallax;
// r_envprobe_ambient: how much the ambient cube shapes the ambient light of a model.
uniform float uEnvProbeAmbient;

// The most the light from a side may exceed the average of the six: a model next to a lamp is not blown out.
const float AMBIENT_MAX_RATIO = 4.0;

// How often the box's guess is refined against the distances of the probe.
const int PARALLAX_STEPS = 2;
// At or beyond this a probe texel is the sky: infinitely far, so no correction applies.
const float PROBE_DISTANCE_SKY = 60000.0;

/**
 * A texel of a probe's data row. A slot of -1 reads the row of probe 0, so that a term weighed by 0 is never a NaN.
 * @param index The probe.
 * @param texel The texel of the row.
 */
vec4 probeTexel(int index, int texel) {
  return texelFetch(tEnvProbeData, ivec2(texel, max(index, 0)), 0);
}

/** @returns Where the probe was baked. */
vec3 probeOrigin(int index) {
  return probeTexel(index, 0).xyz;
}

/** @returns The last mip level of the probe's layer. */
float probeMaxLod(int index) {
  return probeTexel(index, 0).w;
}

/** @returns The luminance of the light where the probe was baked, 0 when unknown. */
float probeLight(int index) {
  return probeTexel(index, 1).w;
}

/**
 * Reads a probe's layer.
 * @param index The probe.
 * @param direction The direction from the probe, of any length.
 * @param lod The mip level.
 */
vec4 sampleProbeLayer(int index, vec3 direction, float lod) {
  return textureLod(tEnvProbes, vec3(octahedralEncode(direction), float(index)), lod);
}

/**
 * The direction to sample a probe in so that a reflection that hits the walls of the room lands where the wall is
 * seen from the probe, not from the surface. Outside the box (a surface the probe does not enclose) it is the plain
 * direction.
 * @param worldPos The surface point.
 * @param R The reflected view direction.
 * @param origin Where the probe was baked.
 * @param boxMins Minimum corner of the box.
 * @param boxMaxs Maximum corner of the box.
 */
vec3 boxProjectedDirection(vec3 worldPos, vec3 R, vec3 origin, vec3 boxMins, vec3 boxMaxs) {
  if (uEnvProbeDebug == 3 || any(lessThan(worldPos, boxMins)) || any(greaterThan(worldPos, boxMaxs))) {
    return R;
  }

  vec3 safeR = sign(R) * max(abs(R), vec3(1e-4));
  vec3 toMaxs = (boxMaxs - worldPos) / safeR;
  vec3 toMins = (boxMins - worldPos) / safeR;
  vec3 farthest = max(toMaxs, toMins);
  float distanceToWall = min(farthest.x, min(farthest.y, farthest.z));

  return worldPos + R * distanceToWall - origin;
}

/**
 * The direction to sample a probe in so that what it shows lines up with where it is, seen from the surface: the box's
 * guess, refined against the distances the probe baked. Each step moves along the reflected ray to the point whose
 * distance from the probe is what the probe saw in the current direction (a fixed-point iteration, after Szirmay-Kalos
 * et al., distance impostors). A fragment outside the box starts from the plain direction.
 * @param index The probe; its alpha holds the distances.
 * @param worldPos The surface point.
 * @param R The reflected view direction.
 * @param lod The mip level the distances are read at: the level the color is read at, so a rough surface sees smooth
 * distances (sharp ones step with the texels of the probe and make a rough floor's reflection zigzag).
 * @param seen Receives the distance the probe saw along the result, 0 when no correction ran.
 */
vec3 parallaxCorrectedDirection(int index, vec3 worldPos, vec3 R, float lod, out float seen) {
  vec3 origin = probeOrigin(index);
  vec3 direction = boxProjectedDirection(worldPos, R, origin, probeTexel(index, 1).xyz, probeTexel(index, 2).xyz);

  seen = 0.0;

  if (uEnvProbeParallax == 0 || uEnvProbeDebug == 3) {
    return direction;
  }

  vec3 fromOrigin = worldPos - origin;
  float projected = dot(fromOrigin, R);
  float squared = dot(fromOrigin, fromOrigin);

  for (int iteration = 0; iteration < PARALLAX_STEPS; iteration++) {
    // not named `distance`: a GLSL built-in
    seen = sampleProbeLayer(index, direction, lod).a;

    if (seen >= PROBE_DISTANCE_SKY) {
      return R;
    }

    float discriminant = projected * projected - squared + seen * seen;

    // the ray never gets that close to the probe: keep the last guess
    if (discriminant < 0.0) {
      break;
    }

    direction = fromOrigin + R * (sqrt(discriminant) - projected);
  }

  return direction;
}

/**
 * How much of the second probe a surface takes. It depends on the distances to the two probes alone, so two leafs that
 * carry the same pair agree at their border.
 * @param worldPos The surface point.
 * @returns 0 for the primary probe only, 1 for the secondary only; 0 without a secondary or with the blend off.
 */
float envProbeBlendWeight(vec3 worldPos) {
  if (uProbeSlots.y < 0 || uEnvProbeBlend <= 0.0) {
    return 0.0;
  }

  float distanceA = length(worldPos - probeOrigin(uProbeSlots.x));
  float distanceB = length(worldPos - probeOrigin(uProbeSlots.y));

  return smoothstep(0.5 - uEnvProbeBlend, 0.5 + uEnvProbeBlend, distanceA / max(distanceA + distanceB, 1e-4));
}

/**
 * Specular occlusion: how much of the probe's reflection a surface darker than the spot the probe was baked at keeps.
 * Only dims.
 * @param worldPos The surface point.
 * @param surfaceLight Luminance of the static light at the surface, in the units of the probe's light.
 */
float envProbeOcclusion(vec3 worldPos, float surfaceLight) {
  float probeLightValue = mix(probeLight(uProbeSlots.x), probeLight(uProbeSlots.y), envProbeBlendWeight(worldPos));

  if (probeLightValue <= 0.0) {
    return 1.0;
  }

  return mix(1.0, clamp(surfaceLight / probeLightValue, 0.0, 1.0), uEnvProbeOcclusion);
}

/**
 * What one probe reflects along R, parallax-corrected.
 * @param index The probe.
 * @param worldPos The surface point.
 * @param R The reflected view direction.
 * @param roughness Perceptual roughness, 0 to 1, picks the mip level.
 */
vec3 sampleProbe(int index, vec3 worldPos, vec3 R, float roughness) {
  float lod = roughness * probeMaxLod(index);
  float seen;

  return sampleProbeLayer(index, parallaxCorrectedDirection(index, worldPos, R, lod, seen), lod).rgb;
}

/**
 * What the surface reflects of its surroundings, before Fresnel.
 * @param worldPos The surface point.
 * @param N The surface normal.
 * @param V The unit vector from the surface to the eye.
 * @param roughness Perceptual roughness, picks the mip level.
 * @returns The color in lit-scene units, black when no probe is bound.
 */
vec3 sampleEnvProbe(vec3 worldPos, vec3 N, vec3 V, float roughness) {
  if (uProbeSlots.x < 0) {
    return vec3(0.0);
  }

  vec3 R = reflect(-V, N);
  float clamped = clamp(roughness, 0.0, 1.0);
  vec3 reflection = sampleProbe(uProbeSlots.x, worldPos, R, clamped);
  float weightB = envProbeBlendWeight(worldPos);

  if (weightB > 0.001) {
    reflection = mix(reflection, sampleProbe(uProbeSlots.y, worldPos, R, clamped), weightB);
  }

  return reflection;
}

/**
 * Debug mode 5: the distance the primary probe saw along the corrected direction, as gray bands 128 units wide. They
 * stay on the walls they show while the camera moves when the correction is right.
 * @param worldPos The surface point.
 * @param N The surface normal.
 * @param V The unit vector from the surface to the eye.
 * @returns Gray; black where nothing was measured (no parallax, LDR, the sky).
 */
vec3 envProbeDistanceBands(vec3 worldPos, vec3 N, vec3 V) {
  float seen;

  parallaxCorrectedDirection(uProbeSlots.x, worldPos, reflect(-V, N), 0.0, seen);

  return vec3(seen > 0.0 && seen < PROBE_DISTANCE_SKY ? fract(seen / 128.0) : 0.0);
}

/**
 * The ambient cube of a probe along a normal, with Source's weights: each axis weighs by the square of the normal's
 * component along it.
 * @param index The probe.
 * @param N Unit normal in world space.
 */
vec3 ambientCube(int index, vec3 N) {
  vec3 weights = N * N;

  return weights.x * probeTexel(index, N.x >= 0.0 ? 3 : 4).rgb
    + weights.y * probeTexel(index, N.y >= 0.0 ? 5 : 6).rgb
    + weights.z * probeTexel(index, N.z >= 0.0 ? 7 : 8).rgb;
}

/**
 * @param index The probe.
 * @returns The luminance of the mean of the six colors of the probe's ambient cube.
 */
float ambientAverage(int index) {
  vec3 sum = probeTexel(index, 3).rgb + probeTexel(index, 4).rgb + probeTexel(index, 5).rgb
    + probeTexel(index, 6).rgb + probeTexel(index, 7).rgb + probeTexel(index, 8).rgb;

  return dot(sum / 6.0, LUMINANCE_WEIGHTS);
}

/**
 * The light that reaches a white surface with this normal from the probes' pictures.
 * @param worldPos The surface point, picks the blend between the two probes.
 * @param N Unit normal in world space.
 * @returns The color in lit-scene units; black without a probe and while its cube is not measured.
 */
vec3 envProbeIrradiance(vec3 worldPos, vec3 N) {
  float averageA = ambientAverage(uProbeSlots.x);
  float hasProbe = step(0.0, float(uProbeSlots.x)) * step(0.0001, averageA);
  // the secondary only counts when its cube is measured too (a bake that is still waiting for its readback)
  float weightB = envProbeBlendWeight(worldPos) * step(0.0001, ambientAverage(uProbeSlots.y));

  return mix(ambientCube(uProbeSlots.x, N), ambientCube(uProbeSlots.y, N), weightB) * hasProbe;
}

/**
 * How much brighter than the average the light from the side of a normal is, to scale the flat ambient light of a model
 * with.
 * @param worldPos The surface point.
 * @param N Unit normal in world space.
 * @returns A color around 1, at most AMBIENT_MAX_RATIO; 1 without a probe and while its cube is not measured.
 */
vec3 envProbeAmbientRatio(vec3 worldPos, vec3 N) {
  float averageA = ambientAverage(uProbeSlots.x);
  float averageB = ambientAverage(uProbeSlots.y);
  float weightB = envProbeBlendWeight(worldPos) * step(0.0001, averageB);
  float average = mix(averageA, averageB, weightB);
  float measured = step(0.0, float(uProbeSlots.x)) * step(0.0001, averageA);
  vec3 ratio = min(envProbeIrradiance(worldPos, N) / max(average, 0.0001), vec3(AMBIENT_MAX_RATIO));

  return mix(vec3(1.0), ratio, measured);
}

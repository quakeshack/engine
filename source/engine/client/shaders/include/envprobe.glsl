// Reflection probes: the baked cube map of the room a surface is in, sampled along the reflected view direction. The
// cube is prefiltered, one mip level per roughness step. Its alpha holds how far from the probe each texel's surface is,
// which, with the box the room fits in, lets a reflection stay on the walls it shows while the camera moves (parallax
// correction).
precision highp samplerCube;

uniform samplerCube tEnvProbe;
// A second probe, blended in near the plane equally far from both; w is 0 when none is bound.
uniform samplerCube tEnvProbeB;
// xyz is the origin the cube was baked from, w is the index of the probe plus one, 0 when none is bound.
uniform vec4 uProbeOrigin;
uniform vec4 uProbeOriginB;
uniform vec3 uProbeBoxMins;
uniform vec3 uProbeBoxMaxs;
uniform vec3 uProbeBoxMinsB;
uniform vec3 uProbeBoxMaxsB;
// The last mip level of the cubes.
uniform float uProbeMaxLod;
uniform float uProbeMaxLodB;
// The luminance of the light where each probe was baked, 0 when unknown.
uniform float uProbeLight;
uniform float uProbeLightB;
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
// The ambient cube of each probe: the light a white surface facing +X, -X, +Y, -Y, +Z, -Z receives from the probe's
// picture, all zero until measured.
uniform vec3 uProbeAmbient[6];
uniform vec3 uProbeAmbientB[6];
// r_envprobe_ambient: how much the ambient cube shapes the ambient light of a model.
uniform float uEnvProbeAmbient;

// The most the light from a side may exceed the average of the six: a model next to a lamp is not blown out.
const float AMBIENT_MAX_RATIO = 4.0;

// How often the box's guess is refined against the distances of the probe.
const int PARALLAX_STEPS = 2;
// At or beyond this a probe texel is the sky: infinitely far, so no correction applies.
const float PROBE_DISTANCE_SKY = 60000.0;

const vec3 LUMINANCE_WEIGHTS = vec3(0.2126, 0.7152, 0.0722);

/**
 * The direction to sample a cube in so that a reflection that hits the walls of the room lands where the wall is
 * seen from the probe, not from the surface. Outside the box (a surface the probe does not enclose) it is the plain
 * direction.
 * @param worldPos The surface point.
 * @param R The reflected view direction.
 * @param origin Where the cube was baked.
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
 * @param probe The probe's cube; its alpha holds the distances.
 * @param worldPos The surface point.
 * @param R The reflected view direction.
 * @param origin Where the cube was baked.
 * @param boxMins Minimum corner of the box.
 * @param boxMaxs Maximum corner of the box.
 * @param lod The mip level the distances are read at: the level the color is read at, so a rough surface sees smooth
 * distances (sharp ones step with the texels of the probe and make a rough floor's reflection zigzag).
 * @param seen Receives the distance the probe saw along the result, 0 when no correction ran.
 */
vec3 parallaxCorrectedDirection(samplerCube probe, vec3 worldPos, vec3 R, vec3 origin, vec3 boxMins, vec3 boxMaxs, float lod, out float seen) {
  vec3 direction = boxProjectedDirection(worldPos, R, origin, boxMins, boxMaxs);

  seen = 0.0;

  if (uEnvProbeParallax == 0 || uEnvProbeDebug == 3) {
    return direction;
  }

  vec3 fromOrigin = worldPos - origin;
  float projected = dot(fromOrigin, R);
  float squared = dot(fromOrigin, fromOrigin);

  for (int iteration = 0; iteration < PARALLAX_STEPS; iteration++) {
    // not named `distance`: a GLSL built-in
    seen = textureLod(probe, direction, lod).a;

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
  if (uProbeOriginB.w < 0.5 || uEnvProbeBlend <= 0.0) {
    return 0.0;
  }

  float distanceA = length(worldPos - uProbeOrigin.xyz);
  float distanceB = length(worldPos - uProbeOriginB.xyz);

  return smoothstep(0.5 - uEnvProbeBlend, 0.5 + uEnvProbeBlend, distanceA / max(distanceA + distanceB, 1e-4));
}

/**
 * Specular occlusion: how much of the probe's reflection a surface darker than the spot the probe was baked at keeps.
 * Only dims.
 * @param worldPos The surface point.
 * @param surfaceLight Luminance of the static light at the surface, in the units of the probe's light.
 */
float envProbeOcclusion(vec3 worldPos, float surfaceLight) {
  float probeLight = mix(uProbeLight, uProbeLightB, envProbeBlendWeight(worldPos));

  if (probeLight <= 0.0) {
    return 1.0;
  }

  return mix(1.0, clamp(surfaceLight / probeLight, 0.0, 1.0), uEnvProbeOcclusion);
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
  if (uProbeOrigin.w < 0.5) {
    return vec3(0.0);
  }

  vec3 R = reflect(-V, N);
  float lod = clamp(roughness, 0.0, 1.0);
  float seen;
  vec3 reflection = textureLod(tEnvProbe, parallaxCorrectedDirection(tEnvProbe, worldPos, R, uProbeOrigin.xyz, uProbeBoxMins, uProbeBoxMaxs, lod * uProbeMaxLod, seen), lod * uProbeMaxLod).rgb;
  float weightB = envProbeBlendWeight(worldPos);

  if (weightB > 0.001) {
    vec3 reflectionB = textureLod(tEnvProbeB, parallaxCorrectedDirection(tEnvProbeB, worldPos, R, uProbeOriginB.xyz, uProbeBoxMinsB, uProbeBoxMaxsB, lod * uProbeMaxLodB, seen), lod * uProbeMaxLodB).rgb;

    reflection = mix(reflection, reflectionB, weightB);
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

  parallaxCorrectedDirection(tEnvProbe, worldPos, reflect(-V, N), uProbeOrigin.xyz, uProbeBoxMins, uProbeBoxMaxs, 0.0, seen);

  return vec3(seen > 0.0 && seen < PROBE_DISTANCE_SKY ? fract(seen / 128.0) : 0.0);
}

/**
 * The ambient cube of the primary probe along a normal, with Source's weights: each axis weighs by the square of the
 * normal's component along it. Constant indices only.
 * @param N Unit normal in world space.
 */
vec3 ambientCubeA(vec3 N) {
  vec3 weights = N * N;

  return weights.x * (N.x >= 0.0 ? uProbeAmbient[0] : uProbeAmbient[1])
    + weights.y * (N.y >= 0.0 ? uProbeAmbient[2] : uProbeAmbient[3])
    + weights.z * (N.z >= 0.0 ? uProbeAmbient[4] : uProbeAmbient[5]);
}

/**
 * The same for the secondary probe.
 * @param N Unit normal in world space.
 */
vec3 ambientCubeB(vec3 N) {
  vec3 weights = N * N;

  return weights.x * (N.x >= 0.0 ? uProbeAmbientB[0] : uProbeAmbientB[1])
    + weights.y * (N.y >= 0.0 ? uProbeAmbientB[2] : uProbeAmbientB[3])
    + weights.z * (N.z >= 0.0 ? uProbeAmbientB[4] : uProbeAmbientB[5]);
}

/**
 * @returns The luminance of the mean of the six colors of the primary probe's cube.
 */
float ambientAverageA() {
  vec3 mean = (uProbeAmbient[0] + uProbeAmbient[1] + uProbeAmbient[2] + uProbeAmbient[3] + uProbeAmbient[4] + uProbeAmbient[5]) / 6.0;

  return dot(mean, LUMINANCE_WEIGHTS);
}

/**
 * @returns The same for the secondary probe.
 */
float ambientAverageB() {
  vec3 mean = (uProbeAmbientB[0] + uProbeAmbientB[1] + uProbeAmbientB[2] + uProbeAmbientB[3] + uProbeAmbientB[4] + uProbeAmbientB[5]) / 6.0;

  return dot(mean, LUMINANCE_WEIGHTS);
}

/**
 * The light that reaches a white surface with this normal from the probes' pictures.
 * @param worldPos The surface point, picks the blend between the two probes.
 * @param N Unit normal in world space.
 * @returns The color in lit-scene units; black without a probe and while its cube is not measured.
 */
vec3 envProbeIrradiance(vec3 worldPos, vec3 N) {
  float averageA = ambientAverageA();
  float hasProbe = step(0.5, uProbeOrigin.w) * step(0.0001, averageA);
  // the secondary only counts when its cube is measured too (a bake that is still waiting for its readback)
  float weightB = envProbeBlendWeight(worldPos) * step(0.0001, ambientAverageB());

  return mix(ambientCubeA(N), ambientCubeB(N), weightB) * hasProbe;
}

/**
 * How much brighter than the average the light from the side of a normal is, to scale the flat ambient light of a model
 * with.
 * @param worldPos The surface point.
 * @param N Unit normal in world space.
 * @returns A color around 1, at most AMBIENT_MAX_RATIO; 1 without a probe and while its cube is not measured.
 */
vec3 envProbeAmbientRatio(vec3 worldPos, vec3 N) {
  float averageA = ambientAverageA();
  float weightB = envProbeBlendWeight(worldPos) * step(0.0001, ambientAverageB());
  float average = mix(averageA, ambientAverageB(), weightB);
  float measured = step(0.5, uProbeOrigin.w) * step(0.0001, averageA);
  vec3 ratio = min(envProbeIrradiance(worldPos, N) / max(average, 0.0001), vec3(AMBIENT_MAX_RATIO));

  return mix(vec3(1.0), ratio, measured);
}

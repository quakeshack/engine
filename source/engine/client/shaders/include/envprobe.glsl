// Reflection probes: the baked surroundings of a point, sampled along the reflected view direction. Every probe is a
// layer of one array of octahedral maps (octahedral.glsl), prefiltered, one mip level per roughness step. Its alpha holds
// how far from the probe each texel's surface is, which, with the box the room fits in, lets a reflection stay on the
// walls it shows while the camera moves (parallax correction). What is known of each probe is a row of a data texture,
// read by index, so a draw names its probes by index and nothing else (EnvProbeAtlas). A draw gets a short list of
// probes; each pixel weighs them by their influence (1 inside a probe's box, falling to 0 over its blend distance outside
// it), smallest box first, and what the list leaves goes to the draw's fallback probe (envProbeBlend). The program declares
// `precision highp sampler2DArray`.

#include "luminance.glsl"
#include "octahedral.glsl"

uniform sampler2DArray tEnvProbes;
// A row of texels per probe (EnvProbeAtlas.writeRow): 0 the origin and the last mip level, 1 the box's minimum corner
// and the luminance of the light at the probe (0 when unknown), 2 the box's maximum corner, 3 to 8 the ambient cube
// (+X, -X, +Y, -Y, +Z, -Z). The box is both what the reflection is projected onto and where the probe's influence is 1.
uniform highp sampler2D tEnvProbeData;
// The probes the draw weighs (EnvProbes.bind), smallest box first, -1 for an unused entry; PROBE_LIST_SIZE of them.
uniform ivec4 uProbeList[2];
// The probe that takes what the list leaves, -1 for none.
uniform int uProbeFallback;
// r_envprobe_strength: scales the whole reflection, probe, planar picture and screen alike, so none of them steps
// against another where they meet. Set with or without a probe: hasEnvProbe() is what says whether there is one.
uniform float uEnvProbeStrength;
// r_envprobe_debug.
uniform int uEnvProbeDebug;
// r_envprobe_occlusion.
uniform float uEnvProbeOcclusion;
// r_envprobe_parallax and HDR probes: 1 = refine the box's guess against the distances in the probe's alpha, 0 = box only.
uniform int uEnvProbeParallax;
// r_envprobe_blend_distance as the map was placed with: how far outside its box a probe's influence falls to 0.
uniform float uEnvProbeBlendDistance;

// The most the light from a side may exceed the average of the six: a model next to a lamp is not blown out.
const float AMBIENT_MAX_RATIO = 4.0;

// How often the box's guess is refined against the distances of the probe.
const int PARALLAX_STEPS = 2;
// At or beyond this a probe texel is the sky: infinitely far, so no correction applies. Below the distance the sky is
// baked at (PROBE_DISTANCE_INFINITE, envprobe-compose.frag), which the filter's mip levels blur down a little.
const float PROBE_DISTANCE_SKY = 60000.0;

// The length of a draw's list (EnvProbePlacement's PROBE_LIST_SIZE); the blend's last slot is the fallback.
const int PROBE_LIST_SIZE = 8;
const int PROBE_BLEND_SLOTS = PROBE_LIST_SIZE + 1;
// A probe weighed less than this at a pixel is not read; the others are scaled up to make up for it.
const float PROBE_MIN_WEIGHT = 0.004;

/** How much each probe of the draw counts at one pixel: the list's slots, then the fallback's; they add up to 1 or less. */
struct EnvProbeBlend {
  float weights[PROBE_BLEND_SLOTS];
};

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
  bool plain = uEnvProbeDebug == 3 || any(lessThan(worldPos, boxMins)) || any(greaterThan(worldPos, boxMaxs));
  // sign() is 0 for a component that is exactly 0, which would divide by zero again: that one counts as positive
  vec3 safeR = (step(vec3(0.0), R) * 2.0 - 1.0) * max(abs(R), vec3(1e-4));
  vec3 toMaxs = (boxMaxs - worldPos) / safeR;
  vec3 toMins = (boxMins - worldPos) / safeR;
  vec3 farthest = max(toMaxs, toMins);
  float distanceToWall = min(farthest.x, min(farthest.y, farthest.z));

  // a select of two cheap results, not a branch
  return plain ? R : worldPos + R * distanceToWall - origin;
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

  // uniforms: every fragment of the draw takes the same side, and this side skips the texture reads of the loop
  if (uEnvProbeParallax == 0 || uEnvProbeDebug == 3) {
    return direction;
  }

  vec3 fromOrigin = worldPos - origin;
  float projected = dot(fromOrigin, R);
  float squared = dot(fromOrigin, fromOrigin);

  // The two exits below skip the texture reads of the steps left. They change only along what the reflection shows
  // (the sky, or a ray that misses the distance read), which neighboring fragments mostly share, so they diverge little.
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
 * @param slot A slot of the blend: the list's entries, then the fallback.
 * @returns The probe in it, -1 for none.
 */
int blendProbe(int slot) {
  return slot < PROBE_LIST_SIZE ? uProbeList[slot / 4][slot % 4] : uProbeFallback;
}

/** @returns Whether the draw has a probe at all: in its list or as its fallback. Uniforms only, no divergence. */
bool hasEnvProbe() {
  return uProbeFallback >= 0 || any(greaterThanEqual(uProbeList[0], ivec4(0))) || any(greaterThanEqual(uProbeList[1], ivec4(0)));
}

/**
 * The influence of a probe at a point: 1 inside its projection box, falling smoothly to 0 over its blend distance
 * outside it, the product over the axes (EnvProbePlacement.InfluenceWeight on the CPU).
 * @param index The probe.
 * @param worldPos The point.
 */
float probeInfluence(int index, vec3 worldPos) {
  vec3 boxMins = probeTexel(index, 1).xyz;
  vec3 boxMaxs = probeTexel(index, 2).xyz;
  vec3 outside = max(max(boxMins - worldPos, worldPos - boxMaxs), vec3(0.0));
  vec3 weights = vec3(1.0) - smoothstep(vec3(0.0), vec3(max(uEnvProbeBlendDistance, 0.001)), outside);

  return weights.x * weights.y * weights.z;
}

/** @returns A blend in which no probe counts. */
EnvProbeBlend envProbeNoBlend() {
  EnvProbeBlend blend;

  for (int slot = 0; slot < PROBE_BLEND_SLOTS; slot++) {
    blend.weights[slot] = 0.0;
  }

  return blend;
}

/**
 * How much each probe of the draw counts at a point. The list goes smallest box first, and each probe takes its
 * influence of what the ones before it left (a small room's probe covers its room alone, the hall's fills around it);
 * what the list leaves goes to the fallback. A face listed by two leafs is drawn with either leaf's list, and both hold
 * the probes that reach the face (EnvProbePlacement.InfluenceLists), so the weights depend on the point alone.
 * @param worldPos The surface point.
 */
EnvProbeBlend envProbeBlend(vec3 worldPos) {
  EnvProbeBlend blend;
  float remaining = 1.0;

  for (int slot = 0; slot < PROBE_LIST_SIZE; slot++) {
    int index = blendProbe(slot);
    float weight = index >= 0 ? probeInfluence(index, worldPos) * remaining : 0.0;

    blend.weights[slot] = weight;
    remaining -= weight;
  }

  blend.weights[PROBE_LIST_SIZE] = uProbeFallback >= 0 ? remaining : 0.0;

  return blend;
}

/**
 * Specular occlusion: how much of the probes' reflection a surface darker than the spots they were baked at keeps.
 * Only dims.
 * @param blend The weights of the probes at the surface.
 * @param surfaceLight Luminance of the static light at the surface, in the units of the probes' light.
 */
float envProbeOcclusion(EnvProbeBlend blend, float surfaceLight) {
  float light = 0.0;
  float known = 0.0;

  for (int slot = 0; slot < PROBE_BLEND_SLOTS; slot++) {
    float probeLightValue = blend.weights[slot] > 0.0 ? probeLight(blendProbe(slot)) : 0.0;
    float weight = blend.weights[slot] * step(1e-6, probeLightValue);

    light += probeLightValue * weight;
    known += weight;
  }

  // no probe of the blend knows its light (known 0, and light 0 with it): no dimming
  return mix(1.0, clamp(surfaceLight * known / max(light, 1e-6), 0.0, 1.0), uEnvProbeOcclusion * step(1e-6, known));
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
 * What the surface reflects of its surroundings, before Fresnel: every probe of the blend, weighed.
 * @param blend The weights of the probes at the surface.
 * @param worldPos The surface point.
 * @param N The surface normal.
 * @param V The unit vector from the surface to the eye.
 * @param roughness Perceptual roughness, picks the mip level.
 * @returns The color in lit-scene units, black when no probe weighs.
 */
vec3 sampleEnvProbe(EnvProbeBlend blend, vec3 worldPos, vec3 N, vec3 V, float roughness) {
  vec3 R = reflect(-V, N);
  float clamped = clamp(roughness, 0.0, 1.0);
  vec3 reflection = vec3(0.0);
  float total = 0.0;
  float read = 0.0;

  for (int slot = 0; slot < PROBE_BLEND_SLOTS; slot++) {
    float weight = blend.weights[slot];

    total += weight;

    // the weights change smoothly across a surface, so neighboring fragments skip the same probes' reads
    if (weight < PROBE_MIN_WEIGHT) {
      continue;
    }

    reflection += sampleProbe(blendProbe(slot), worldPos, R, clamped) * weight;
    read += weight;
  }

  return reflection * (total / max(read, 1e-4));
}

/**
 * @param blend The weights of the probes at a point.
 * @returns The probe that weighs most there, -1 for none.
 */
int strongestProbe(EnvProbeBlend blend) {
  int strongest = -1;
  float most = 0.0;

  for (int slot = 0; slot < PROBE_BLEND_SLOTS; slot++) {
    if (blend.weights[slot] > most) {
      most = blend.weights[slot];
      strongest = blendProbe(slot);
    }
  }

  return strongest;
}

/**
 * Debug mode 5: the distance the strongest probe saw along the corrected direction, as gray bands 128 units wide. They
 * stay on the walls they show while the camera moves when the correction is right.
 * @param blend The weights of the probes at the surface.
 * @param worldPos The surface point.
 * @param N The surface normal.
 * @param V The unit vector from the surface to the eye.
 * @returns Gray; black where nothing was measured (no parallax, LDR, the sky, no probe).
 */
vec3 envProbeDistanceBands(EnvProbeBlend blend, vec3 worldPos, vec3 N, vec3 V) {
  int strongest = strongestProbe(blend);
  float seen = 0.0;

  if (strongest >= 0) {
    parallaxCorrectedDirection(strongest, worldPos, reflect(-V, N), 0.0, seen);
  }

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
 * The light that reaches a white surface with this normal from the probes' pictures: the ambient cubes of the blend,
 * weighed; a probe whose cube is not measured yet (a bake still waiting for its readback) is left out and the others
 * are scaled up to make up for it.
 * @param blend The weights of the probes at the surface.
 * @param N Unit normal in world space.
 * @returns The color in lit-scene units; black without a probe and while no cube of the blend is measured.
 */
vec3 envProbeIrradiance(EnvProbeBlend blend, vec3 N) {
  vec3 irradiance = vec3(0.0);
  float total = 0.0;
  float measured = 0.0;

  for (int slot = 0; slot < PROBE_BLEND_SLOTS; slot++) {
    float weight = blend.weights[slot];

    total += weight;

    if (weight < PROBE_MIN_WEIGHT) {
      continue;
    }

    int index = blendProbe(slot);
    float known = weight * step(0.0001, ambientAverage(index));

    irradiance += ambientCube(index, N) * known;
    measured += known;
  }

  return irradiance * (total / max(measured, 1e-4)) * step(1e-4, measured);
}

/**
 * How much brighter than the average the light from the side of a normal is, to scale the flat ambient light of a model
 * with. Brightness only: the color of a model's light is the light grid's, which the light compiler made with the
 * colored lights and the bounce; the probe's picture holds that light again, so its color on top would count it twice
 * (a probe of a green-lit room tinted every model green under a white grid).
 * @param blend The weights of the probes at the surface.
 * @param N Unit normal in world space.
 * @returns Around 1, at most AMBIENT_MAX_RATIO; 1 without a probe and while no cube of the blend is measured.
 */
float envProbeAmbientRatio(EnvProbeBlend blend, vec3 N) {
  float irradiance = 0.0;
  float average = 0.0;
  float measured = 0.0;

  for (int slot = 0; slot < PROBE_BLEND_SLOTS; slot++) {
    float weight = blend.weights[slot];

    if (weight < PROBE_MIN_WEIGHT) {
      continue;
    }

    int index = blendProbe(slot);
    float probeAverage = ambientAverage(index);
    float known = weight * step(0.0001, probeAverage);

    irradiance += dot(ambientCube(index, N), LUMINANCE_WEIGHTS) * known;
    average += probeAverage * known;
    measured += known;
  }

  float ratio = min(irradiance / max(average, 0.0001), AMBIENT_MAX_RATIO);

  return mix(1.0, ratio, step(1e-4, measured));
}

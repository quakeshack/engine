// Reflection probes: the baked cube map of the room a surface is in, sampled along the reflected view direction. The
// cube is prefiltered, one mip level per roughness step, and box-projected so a floor reflects the walls where they are.
precision highp samplerCube;

uniform samplerCube tEnvProbe;
// xyz is the origin the cube was baked from, w is the index of the probe plus one, 0 when none is bound.
uniform vec4 uProbeOrigin;
uniform vec3 uProbeBoxMins;
uniform vec3 uProbeBoxMaxs;
// The last mip level of the cube.
uniform float uProbeMaxLod;
// r_envprobe_strength.
uniform float uEnvProbeStrength;
// r_envprobe_debug.
uniform int uEnvProbeDebug;

/**
 * The direction to sample the cube in so that a reflection that hits the walls of the room lands where the wall is
 * seen from the probe, not from the surface. Outside the box (a surface the probe does not enclose) it is the plain
 * direction.
 * @param worldPos The surface point.
 * @param R The reflected view direction.
 */
vec3 boxProjectedDirection(vec3 worldPos, vec3 R) {
  if (uEnvProbeDebug == 3 || any(lessThan(worldPos, uProbeBoxMins)) || any(greaterThan(worldPos, uProbeBoxMaxs))) {
    return R;
  }

  vec3 safeR = sign(R) * max(abs(R), vec3(1e-4));
  vec3 toMaxs = (uProbeBoxMaxs - worldPos) / safeR;
  vec3 toMins = (uProbeBoxMins - worldPos) / safeR;
  vec3 farthest = max(toMaxs, toMins);
  float distanceToWall = min(farthest.x, min(farthest.y, farthest.z));

  return worldPos + R * distanceToWall - uProbeOrigin.xyz;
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

  return textureLod(tEnvProbe, boxProjectedDirection(worldPos, R), clamp(roughness, 0.0, 1.0) * uProbeMaxLod).rgb;
}

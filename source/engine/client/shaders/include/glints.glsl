// Glints: the glowing things of the map (lamps, glowing textures, torches) as small spheres that a model reflects with a
// GGX lobe, on top of the probe reflection. The CPU picks the strongest few per draw (`Glints.bind`).

// Must equal MAX_GLINTS in GlintSources.ts.
const int MAX_GLINTS = 8;
const float GLINT_PI = 3.14159265;

// xyz the center of a glowing source, w its radius.
uniform vec4 uGlintPosition[MAX_GLINTS];
// rgb its radiance in lit units, w unused.
uniform vec4 uGlintRadiance[MAX_GLINTS];
uniform int uGlintCount;

/**
 * Specular of one sphere light, after Karis 2013 ("Real Shading in Unreal Engine 4"): the representative point on the
 * sphere, and D at the material's own roughness renormalized by (alpha / alphaWide)^2 so the lobe keeps its energy.
 * Evaluating D at the widened roughness instead would widen the lobe twice (the representative point already does
 * once). At the peak both give 1 / (pi alphaWide^2), so the calibration below holds either way.
 * The 2 in `alphaWide` is not from the paper: it makes a mirror looking straight at a source reflect `F * radiance`
 * (there D peaks at 4 d^2 / (pi r^2), visibility is 1 / (4 NdotL NdotV), and with NdotL * pi r^2 / d^2 that is F).
 * @param worldPos Fragment position.
 * @param N Unit surface normal.
 * @param V Unit vector to the eye.
 * @param roughness GGX roughness.
 * @param F0 Reflectance at normal incidence.
 * @param positionRadius Center (xyz) and radius (w) of the sphere.
 * @param radiance Radiance of the sphere.
 * @returns The light it adds to the specular.
 */
vec3 sphereLightSpecular(vec3 worldPos, vec3 N, vec3 V, float roughness, float F0, vec4 positionRadius, vec3 radiance) {
  vec3 toCenter = positionRadius.xyz - worldPos;
  float radius = positionRadius.w;
  float distanceToLight = max(length(toCenter), radius);
  vec3 R = reflect(-V, N);
  vec3 centerToRay = dot(toCenter, R) * R - toCenter;
  vec3 L = normalize(toCenter + centerToRay * clamp(radius / max(length(centerToRay), 1e-4), 0.0, 1.0));
  float NdotL = dot(N, L);
  float NdotV = max(dot(N, V), 1e-4);
  vec3 H = normalize(L + V);
  float NdotH = clamp(dot(N, H), 0.0, 1.0);
  float alpha = max(roughness * roughness, 0.002);
  float alphaWide = clamp(alpha + radius / (2.0 * distanceToLight), 0.0, 1.0);
  float materialA2 = alpha * alpha;
  float d = NdotH * NdotH * (materialA2 - 1.0) + 1.0;
  float normalization = alpha / alphaWide;
  float D = materialA2 / (GLINT_PI * d * d) * normalization * normalization;
  float a2 = alphaWide * alphaWide;
  float nl = max(NdotL, 1e-4);
  float visibility = 0.5 / (nl * sqrt(NdotV * NdotV * (1.0 - a2) + a2) + NdotV * sqrt(nl * nl * (1.0 - a2) + a2));
  float F = F0 + (1.0 - F0) * pow(1.0 - clamp(dot(V, H), 0.0, 1.0), 5.0);
  float solidAngle = GLINT_PI * radius * radius / (distanceToLight * distanceToLight);

  // a light below the surface adds nothing
  return radiance * (D * visibility * F * max(NdotL, 0.0) * solidAngle) * step(0.0, NdotL);
}

/**
 * @param worldPos Fragment position.
 * @param N Unit surface normal.
 * @param V Unit vector to the eye.
 * @param roughness GGX roughness.
 * @param F0 Reflectance at normal incidence.
 * @returns The sum of the glints the draw was given.
 */
vec3 computeGlints(vec3 worldPos, vec3 N, vec3 V, float roughness, float F0) {
  vec3 total = vec3(0.0);

  for (int i = 0; i < MAX_GLINTS; i++) {
    if (i >= uGlintCount) {
      break;
    }

    total += sphereLightSpecular(worldPos, N, V, roughness, F0, uGlintPosition[i], uGlintRadiance[i].rgb);
  }

  return total;
}

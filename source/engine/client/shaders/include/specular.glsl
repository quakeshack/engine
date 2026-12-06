// Specular highlight shape shared by the brush and entity lighting: a GGX lobe shaped by the material's roughness,
// and the Schlick Fresnel term reflections are weighted with.

// α² of the default roughness (0.577): its lobe peaks at 1 like the Blinn-Phong pow(N·H, 16.0) it replaces, so a
// material at the default roughness keeps the brightness the spec maps were painted against.
const float GGX_REFERENCE_ALPHA2 = 0.1111;

/**
 * GGX normal distribution, scaled so the default roughness peaks at 1. A smaller roughness gives a narrower and
 * brighter lobe, a larger one a wider and dimmer lobe (the energy stays).
 * @param NdotH Cosine between the surface normal and the half vector, clamped to 0..1 here.
 * @param roughness Perceptual roughness, 0.05..1.
 */
float ggxLobe(float NdotH, float roughness) {
  float a = roughness * roughness;
  float a2 = a * a;
  float c = clamp(NdotH, 0.0, 1.0);
  float d = c * c * (a2 - 1.0) + 1.0;

  return GGX_REFERENCE_ALPHA2 * a2 / (d * d);
}

/** The same lobe for four lightstyles at once. */
vec4 ggxLobe4(vec4 NdotH, float roughness) {
  float a = roughness * roughness;
  float a2 = a * a;
  vec4 c = clamp(NdotH, 0.0, 1.0);
  vec4 d = c * c * (a2 - 1.0) + 1.0;

  return GGX_REFERENCE_ALPHA2 * a2 / (d * d);
}

/**
 * Schlick Fresnel with a roughness-limited grazing value, so a rough surface does not turn into a mirror at the
 * edge.
 * @param NdotV Cosine between the surface normal and the view vector.
 * @param F0 Reflectance when looking straight at the surface.
 * @param roughness Perceptual roughness.
 */
float fresnelSchlickRoughness(float NdotV, float F0, float roughness) {
  float grazing = max(1.0 - roughness, F0);

  return F0 + (grazing - F0) * pow(1.0 - clamp(NdotV, 0.0, 1.0), 5.0);
}

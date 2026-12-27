// Lighting of the lit entity programs (alias, mesh, player, skeletal): top-down and point-light shadows, the shade and
// dynamic light terms, and a GGX specular highlight. The program keeps its texturing, fog and emissive output.
#include "shadow-entity.glsl"
#include "entity-varyings-in.glsl"
#include "specular.glsl"
#include "envprobe.glsl"
#include "screen-reflection.glsl"

uniform vec3 uAmbientLight;
uniform vec3 uShadeLight;
uniform vec3 uDynamicShadeLight;
// r_envprobe_entities: scales the probe reflection on models, 0 keeps the highlight of the nearest static light.
uniform float uEnvProbeEntities;
// r_envprobe_ambient: how much the ambient cube shapes how bright each side of a model's ambient light is.
uniform float uEnvProbeAmbient;
// 0 in a probe bake (FrameUniforms): no highlight of the nearest static light, which would show from the probe's origin.
uniform float uStaticHighlight;
// How much each probe of the draw's list counts (EnvProbes.bindEntity): the nearest probes that see the model, the same
// over the whole model; all 0 when none does, and the fallback takes it all.
uniform vec4 uEntityProbeWeights;

// What a model's reflection and highlights are weighted with: models are dielectrics.
const float ENTITY_F0 = DIELECTRIC_F0;

// How many of the list's slots uEntityProbeWeights covers (EnvProbePlacement's ENTITY_PROBE_COUNT is at most this).
const int ENTITY_PROBE_SLOTS = 4;

/**
 * How much each probe of a model's draw counts: the weights it was given, for the probes of its list that can be shown
 * (a probe not baked yet is -1 in the list); what they leave goes to the fallback. Not weighed by influence boxes per
 * pixel: those are made for the surfaces of a leaf, and a box that holds a model's leaf can belong to a probe that does
 * not see the model.
 */
EnvProbeBlend entityProbeBlend() {
  EnvProbeBlend blend = envProbeNoBlend();
  float total = 0.0;

  for (int slot = 0; slot < ENTITY_PROBE_SLOTS; slot++) {
    float weight = blendProbe(slot) >= 0 ? uEntityProbeWeights[slot] : 0.0;

    blend.weights[slot] = weight;
    total += weight;
  }

  // all 0 without a probe that can be shown, else they add up to 1
  for (int slot = 0; slot < ENTITY_PROBE_SLOTS; slot++) {
    blend.weights[slot] /= max(total, 1e-4);
  }

  blend.weights[PROBE_LIST_SIZE] = (1.0 - step(1e-4, total)) * float(uProbeFallback >= 0);

  return blend;
}

/**
 * Lighting of one fragment of a lit entity.
 * @param specularRoughness GGX roughness, fixed per model kind.
 * @param specularIntensity Strength at the peak of its lobe of the highlight of the nearest static light, fixed per model
 *   kind. Only that fallback highlight (no probe bound, or `r_envprobe_entities` 0) uses it.
 * @param lighting Shadowed diffuse light, to multiply the base color with. The ambient part is shaped by the ambient cube
 *   of the probes (`r_envprobe_ambient`): brighter on the sides that face light, darker on the others, in the light
 *   grid's color.
 * @param specular Shadowed highlight and reflection, to add to the lit color. With a reflection probe bound the
 *   highlight of the one nearest static light is replaced by what the probe reflects (light of every lamp it sees);
 *   without one it stays, except in a probe bake (`uStaticHighlight` 0). The dynamic light has a highlight of its own,
 *   physically normalized with Fresnel at `ENTITY_F0`.
 * @param reflection The probe's share of the reflection (RGB, weighted) and its weight (A: Fresnel, shadow and strength),
 *   zero without a probe: for the outputs of the small view (reflection-outputs.glsl), where it is all specular holds of
 *   a reflection. In the frame's own opaque pass specular holds what is on screen in its place, as far as that was
 *   traced (screen-reflection.glsl). The caller scales both as it scales specular.
 */
void computeEntityLighting(float specularRoughness, float specularIntensity, out vec3 lighting, out vec3 specular, out vec4 reflection) {
  vec3 N = normalize(vNormal);
  vec3 V = normalize(vViewVec);
  // how much each probe of the draw counts, read once for the ambient cube and the reflection
  EnvProbeBlend probeBlend = entityProbeBlend();
  // the ambient light, shaped by what is around the model: brighter on the sides that face light (the cube scales its
  // brightness, its color stays the ambient light's)
  vec3 ambientLight = uAmbientLight * mix(1.0, envProbeAmbientRatio(probeBlend, N), uEnvProbeAmbient);

  // Top-down shadow — fades smoothly to fully-lit at the coverage edge (no hard clip).
  float shadow = sampleLocalShadow(tShadowMap, vShadowCoord);

  // Mask the shadow off surfaces that face away from the top-down light
  // direction — see brush.frag's main() for why.
  float shadowFacing = clamp(dot(normalize(vNormal), -uShadowLightDir), 0.0, 1.0);
  shadow = mix(1.0, shadow, shadowFacing);

  // Point light shadows — entity shadows from up to 3 nearby dynamic lights.
  // Combined via min() since this model only tracks one dominant analytic
  // dlight term below, so it darkens if occluded from any active light.
  float pointShadow0 = samplePointShadow(tPointShadowMap0, uPointLightPos0, uPointLightRadius0, vNormal);
  float pointShadow1 = samplePointShadow(tPointShadowMap1, uPointLightPos1, uPointLightRadius1, vNormal);
  float pointShadow2 = samplePointShadow(tPointShadowMap2, uPointLightPos2, uPointLightRadius2, vNormal);
  float pointShadow = min(min(pointShadow0, pointShadow1), pointShadow2);

  // A nearby, unoccluded shadow-casting dlight locally fills in the top-down
  // shadow — see brush.frag's main() for why. pointShadow already accounts
  // for the dlight being blocked by geometry between it and this fragment.
  float dlightFill = clamp(vDynamicLightDot * max(uDynamicShadeLight.r, max(uDynamicShadeLight.g, uDynamicShadeLight.b)) * pointShadow, 0.0, 1.0);
  shadow = max(shadow, dlightFill);

  // Point shadow only occludes the dynamic light term — dlights are
  // additive, so it must never darken the base ambient/shade lighting.
  lighting = ((vLightDot * uShadeLight + ambientLight)
            + vDynamicLightDot * uDynamicShadeLight * pointShadow) * shadow;

  // GGX specular, tinted by the light color rather than the diffuse
  // texture (a dielectric-style highlight), gated by the same shadow terms
  // as the matching diffuse contribution above.
  float specDot = max(0.0, dot(N, normalize(vLightVec + V)));
  // an interpolated unit vector is not one: normalized again
  vec3 dynamicLightDirection = vDynamicLightVec / max(length(vDynamicLightVec), 1e-4);
  vec3 dynamicSpecular = ggxSpecular(N, V, dynamicLightDirection, specularRoughness, ENTITY_F0) * uDynamicShadeLight * pointShadow;
  vec3 staticSpecular;

  reflection = vec4(0.0);

  if (hasEnvProbe() && uEnvProbeEntities > 0.0) {
    float NdotV = max(dot(N, V), 0.0);
    float fresnel = fresnelSchlickRoughness(NdotV, ENTITY_F0, specularRoughness);
    // the probe's picture; what is on screen replaces it below
    vec3 probeReflection = sampleEnvProbe(probeBlend, vWorldPos, N, V, specularRoughness)
      * envProbeOcclusion(probeBlend, dot(uAmbientLight, LUMINANCE_WEIGHTS));
    float reflectionWeight = fresnel * shadow * uEnvProbeStrength * uEnvProbeEntities;

    reflection = vec4(probeReflection * reflectionWeight, reflectionWeight);

    vec4 traced = tracedReflection(gl_FragCoord.xy, 1.0 / gl_FragCoord.w, reflectionWeight);

    // rounding may leave the swap a hair below 0, which the callers' gamma would turn into NaN
    staticSpecular = max(reflection.rgb + tracedReflectionSwap(traced, reflection), vec3(0.0));
  } else {
    staticSpecular = ggxLobe(specDot, specularRoughness) * uShadeLight * shadow * specularIntensity * uStaticHighlight;
  }

  specular = staticSpecular + dynamicSpecular;
}

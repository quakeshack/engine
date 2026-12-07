// Lighting of the lit entity programs (alias, mesh, player): top-down and point-light shadows, the shade and
// dynamic light terms, and a GGX specular highlight. The program keeps its texturing, fog and emissive output.
#include "shadow-entity.glsl"
#include "entity-varyings-in.glsl"
#include "specular.glsl"
#include "envprobe.glsl"
#include "ssr.glsl"
#include "glints.glsl"

uniform vec3 uAmbientLight;
uniform vec3 uShadeLight;
uniform vec3 uDynamicShadeLight;
// r_envprobe_entities: scales the probe reflection on models, 0 keeps the highlight of the nearest static light.
uniform float uEnvProbeEntities;

// Fresnel reflectance at normal incidence of a dielectric, what a model's probe reflection is weighted with.
const float ENTITY_F0 = 0.04;

/**
 * Lighting of one fragment of a lit entity.
 * @param specularRoughness GGX roughness, fixed per model kind.
 * @param specularIntensity Strength of the highlight at the peak of its lobe, fixed per model kind.
 * @param lighting Shadowed diffuse light, to multiply the base color with. The ambient part is shaped by the ambient cube
 *   of the probes (`r_envprobe_ambient`): brighter or colored on the sides that face light, the same average.
 * @param specular Shadowed highlight and reflection, to add to the lit color. With a reflection probe bound the
 *   highlight of the one nearest static light is replaced by what the probe reflects (light of every lamp it sees);
 *   the highlight of the dynamic light stays. The glints of the glowing things the probes see (lamps, glowing
 *   textures, torches) are added to it, not shadowed or occluded: a lamp the probe sees is a lamp.
 */
void computeEntityLighting(float specularRoughness, float specularIntensity, out vec3 lighting, out vec3 specular) {
  vec3 N = normalize(vNormal);
  vec3 V = normalize(vViewVec);
  // the ambient light, shaped by what is around the model: brighter or colored on the sides that face light
  vec3 ambientLight = uAmbientLight * mix(vec3(1.0), envProbeAmbientRatio(vWorldPos, N), uEnvProbeAmbient);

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
  float dynamicSpecDot = max(0.0, dot(N, normalize(vDynamicLightVec + V)));
  vec3 dynamicSpecular = ggxLobe(dynamicSpecDot, specularRoughness) * uDynamicShadeLight * pointShadow * specularIntensity;
  vec3 staticSpecular;

  if (uProbeOrigin.w > 0.5 && uEnvProbeEntities > 0.0) {
    float NdotV = max(dot(N, V), 0.0);
    float fresnel = fresnelSchlickRoughness(NdotV, ENTITY_F0, specularRoughness);
    vec3 probeReflection = sampleEnvProbe(vWorldPos, N, V, specularRoughness)
      * envProbeOcclusion(vWorldPos, dot(uAmbientLight, LUMINANCE_WEIGHTS));

    // what is on screen replaces the probe's picture where the ray meets it: only on the rim, where the Fresnel has
    // risen well above F0 (the Fresnel never drops below F0, so a plain weight test would march every fragment)
    float marchWeight = (fresnel - ENTITY_F0) * uEnvProbeStrength * uEnvProbeEntities;

    if (uSSR > 0.5 && ssrWorthMarching(marchWeight, specularRoughness, SSR_MIN_WEIGHT_ENTITY)) {
      vec4 hit = traceScreenSpaceReflection(vWorldPos, reflect(-V, N), specularRoughness);

      probeReflection = mix(probeReflection, hit.rgb, hit.a);
    }

    staticSpecular = probeReflection * fresnel * shadow * uEnvProbeStrength * uEnvProbeEntities;
  } else {
    staticSpecular = ggxLobe(specDot, specularRoughness) * uShadeLight * shadow * specularIntensity;
  }

  specular = staticSpecular + dynamicSpecular + computeGlints(vWorldPos, N, V, specularRoughness, ENTITY_F0);
}

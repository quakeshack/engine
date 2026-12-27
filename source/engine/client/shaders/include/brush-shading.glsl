// The shading of a brush surface, shared by `brush` and `brush-refract`: textures, lightstyles, lightmap, bump and
// specular lighting, dynamic lights, gamma and fog. The program supplies the shadows.
#include "brush-fragment-inputs.glsl"
#include "specular.glsl"
#include "envprobe.glsl"
#include "hash.glsl"
#include "planar-reflection.glsl"

// The first layer of the deluxemap in tLightmap, behind the three of the light. Has to match DELUXEMAP_FIRST_LAYER in
// Lightmaps.ts.
const float DELUXEMAP_LAYER = 3.0;

/** A color that tells probes apart in the debug view; black for none (index 0). */
vec3 probeDebugColor(float probeNumber) {
  return probeNumber < 0.5 ? vec3(0.0) : vec3(hash2D(vec2(probeNumber, 1.0)), hash2D(vec2(probeNumber, 2.0)), hash2D(vec2(probeNumber, 3.0)));
}

/**
 * Light of a point light at this fragment, before any shadow: the linear falloff and 2.0/255.0 scale reproduce the
 * brightness curve of the baked surface dlight (see R.AddDynamicLights: byte = clamp((radius - dist) * 2 * color, 0,
 * 255)), evaluated per fragment against the true 3D distance. Radius is floored like the cube shadow floors it
 * (samplePointLightContribution in brush.frag), so an unused (zero-radius) slot adds nothing.
 */
vec3 pointLightAttenuation(vec3 lightPos, float lightRadius, vec3 lightColor) {
  float fragDist = length(vWorldPos - lightPos);
  float f = max(lightRadius, 2.0);

  return clamp((f - fragDist) * (2.0 / 255.0) * lightColor, 0.0, 1.0);
}

/**
 * A lit color of shadeBrushSurface as it is drawn: gamma applied, then fog.
 * @param lit The lit color, or the lit emissive.
 */
vec3 brushDisplayColor(vec3 lit) {
  // the caller adds the screen's reflection and takes the probe's away, which can dip below 0
  return mix(uFogColor, pow(max(lit, vec3(0.0)), vec3(uGamma)), vFog);
}

/**
 * Shades the surface.
 *
 * shadow is the top-down shadow factor (1 = lit), pointDlight the light of the point lights that are not in the baked
 * dlight texture. color and emissive come out lit, before gamma and fog (brushDisplayColor puts them on); alpha is the
 * texel's alpha times uAlpha.
 *
 * The color holds the reflection, scaled by r_envprobe_strength: the probe's, or the mirrored scene's where the draw has
 * a picture of its plane (a material with the `mirrorDistort` key, PlanarReflections). emissive holds it times
 * uBloomSpecularScale.
 *
 * reflection is the part of it the screen may swap (RGB, weighted) and its weight (A): the probe's share. It is none
 * where nothing reflects, where a debug view replaced the color, where no probe is bound and where the picture is all
 * of the reflection (the picture shows the mirror image the screen would only approximate; the probe keeps the rest
 * where the picture has nothing, fades or is too far away). reflectionNormal is the normal it was taken along. The
 * caller swaps that part for the screen's by that weight: `brush` for what the screen-space passes traced
 * (screen-reflection.glsl), glass for what it traces itself (brush-refract.frag). `brush` also writes both for those
 * passes (reflection-outputs.glsl).
 */
void shadeBrushSurface(float shadow, vec3 pointDlight, out vec3 color, out vec3 emissive, out float alpha, out vec4 reflection, out vec3 reflectionNormal) {
  // Combine texture samples at the start
  vec4 textureA = texture(tTextureA, vTexCoord.xy);
  vec4 textureB = texture(tTextureB, vTexCoord.xy);
  vec4 luminance = texture(tLuminance, vTexCoord.xy);

  // interpolation
  vec4 texel = mix(textureA, textureB, uInterpolation);

  // Sample lightmap layers (R, G, B each in a separate array layer). Each
  // column holds the four lightstyles of one color channel, so a row vector of
  // per-style weights times this matrix sums the styles per channel.
  vec4 lightmapR = texture(tLightmap, vec3(vTexCoord.zw, 0.0));
  vec4 lightmapG = texture(tLightmap, vec3(vTexCoord.zw, 1.0));
  vec4 lightmapB = texture(tLightmap, vec3(vTexCoord.zw, 2.0));
  mat3x4 lightmapStyles = mat3x4(lightmapR, lightmapG, lightmapB);
  float surfaceLight = dot(vLightstyleBrightness * lightmapStyles, LUMINANCE_WEIGHTS);

  vec3 surfaceDlight = texture(tDlight, vTexCoord.zw).rgb + pointDlight;

  // Every lightstyle is shaded as a light of its own, against its own baked
  // direction, and the styles are summed afterwards. Blending the directions
  // first would swing the shading direction whenever one style flickers, which
  // makes the bump-mapped surface look as if its geometry were moving.
  vec4 styleBump = vec4(1.0);
  vec4 styleSpecular = vec4(0.0);
  float dlightBump = 1.0;
  float dynamicSpecular = 0.0;

  // What the reflection is taken along: the surface itself until the normal map is read.
  reflectionNormal = normalize(vNormal);
  vec3 reflectionView = normalize(vViewVec);
  // Where and how much the surface reflects: evenly, unless the material has a reflection mask (read below; outside
  // the block tSpecular is not bound).
  float reflectionMask = 1.0;

  // The cube map is the specular: where a probe is bound, its reflection (and SSR) shows the lamps at their place, so
  // the lightstyles' highlight along the deluxemap is only the fallback without one. Never in a bake, where it would
  // show from the probe's origin. Both tests are on uniforms: no divergence.
  bool staticHighlight = uStaticHighlight > 0.5 && !hasEnvProbe();

  if (uPerformDotLighting) {
    float dynamicStrength = clamp(max(uDynamicShadeLight.r, max(uDynamicShadeLight.g, uDynamicShadeLight.b)), 0.0, 1.0);

    // Sample the normal map and the specular map, or the reflection mask in its place, once
    vec3 normalPoint = texture(tNormal, vTexCoord.xy).xyz;
    vec4 specularSample = texture(tSpecular, vTexCoord.xy);
    float specularTexel = uReflectMask ? dot(specularSample.rgb, LUMINANCE_WEIGHTS) : specularSample.r;

    // Convert normal from [0,1] to [-1,1] and invert X,Y in one operation
    vec3 normalMap = normalize(vec3(
      -(normalPoint.x * 2.0 - 1.0),
      -(normalPoint.y * 2.0 - 1.0),
      normalPoint.z * 2.0 - 1.0
    ));

    // Gram-Schmidt orthogonalize tangent against normal (inline to avoid extra variables)
    vec3 n = normalize(vNormal);
    vec3 t = normalize(vTangent - n * dot(n, vTangent));
    vec3 b = normalize(vBitangent - n * dot(n, vBitangent) - t * dot(t, vBitangent));

    // Build TBN transform and apply to normal
    vec3 N = normalize(t * normalMap.x + b * normalMap.y + n * normalMap.z);
    vec3 V = normalize(vViewVec);

    reflectionNormal = N;
    reflectionMask = uReflectMask ? specularTexel : 1.0;

    // A material that reflects lights its highlights like its reflection (its F0 and mask); any other is a dielectric
    // whose specular map scales them.
    bool reflects = uReflectivity > 0.0;
    float highlightMask = reflects ? reflectionMask : specularTexel;
    float highlightF0 = reflects ? uReflectivity : DIELECTRIC_F0;

    // Per-style light directions in the face's texture space (s, -t, normal),
    // the basis ericw-tools writes the LIGHTINGDIR lump in. Without a
    // deluxemap, every style shares the direction the vertex shader has.
    vec3 fallbackLight = normalize(vLightVec);
    vec4 lightS = vec4(dot(fallbackLight, t));
    vec4 lightT = vec4(-dot(fallbackLight, b));
    vec4 lightN = vec4(dot(fallbackLight, n));

    if (uHaveDeluxemap) {
      // Each component is stored as (v + 1) * 128 in a byte.
      const float DELUXEMAP_DECODE = 255.0 / 128.0;
      lightS = texture(tLightmap, vec3(vTexCoord.zw, DELUXEMAP_LAYER)) * DELUXEMAP_DECODE - 1.0;
      lightT = texture(tLightmap, vec3(vTexCoord.zw, DELUXEMAP_LAYER + 1.0)) * DELUXEMAP_DECODE - 1.0;
      lightN = texture(tLightmap, vec3(vTexCoord.zw, DELUXEMAP_LAYER + 2.0)) * DELUXEMAP_DECODE - 1.0;
    }

    // t, b and n are orthonormal, so a dot product with a style's world-space
    // direction is the same combination of the basis projections, and its
    // length is the length of the texture-space vector.
    vec4 styleInvLength = inversesqrt(max(lightS * lightS + lightT * lightT + lightN * lightN, 0.0001));
    vec4 styleNdotL = (lightS * dot(N, t) - lightT * dot(N, b) + lightN * dot(N, n)) * styleInvLength;
    vec4 styleVdotL = (lightS * dot(V, t) - lightT * dot(V, b) + lightN * dot(V, n)) * styleInvLength;
    // N·H with H = normalize(L + V), where |L + V|² = 2 + 2 L·V.
    vec4 styleNdotH = (styleNdotL + dot(N, V)) * inversesqrt(max(2.0 + 2.0 * styleVdotL, 0.0001));

    // Add dynamic light contribution: dynamic lights are not in the probes, so they keep a highlight of their own,
    // physically normalized and Fresnel-weighted (an interpolated unit vector is not one: normalized again)
    float dynLightDot = max(dot(N, vDynamicLightVec), 0.0) * dynamicStrength;
    vec3 dynamicLightDirection = vDynamicLightVec / max(length(vDynamicLightVec), 1e-4);
    dynamicSpecular = highlightMask * ggxSpecular(N, V, dynamicLightDirection, uRoughness, highlightF0) * dynamicStrength;

    // The lightmap already holds the cosine against the flat surface, so the
    // bumped normal only rescales it by how much more or less it faces the
    // light than the flat surface does. A flat normal reproduces the lightmap
    // exactly, also where the baked direction is grazing (multiplying by N·L
    // there counts the cosine twice and leaves dark blotches). The softening
    // term keeps that ratio bounded at grazing angles.
    const float GRAZING_SOFTENING = 0.25;
    const float MAX_BUMP_GAIN = 2.0;
    vec4 styleFlatNdotL = lightN * styleInvLength;
    vec4 styleGain = (max(styleNdotL, 0.0) + GRAZING_SOFTENING) / (max(styleFlatNdotL, 0.0) + GRAZING_SOFTENING);
    styleGain = min(styleGain, MAX_BUMP_GAIN);

    // Blend between full lighting and bump-modified lighting, which keeps
    // surfaces facing away from a light from going completely black while
    // still letting the bump mapping show.
    const float minAmbient = 0.5;
    styleBump = minAmbient + (1.0 - minAmbient) * pow(styleGain + dynLightDot, vec4(0.7));
    styleSpecular = specularTexel * ggxLobe4(styleNdotH, uRoughness) * float(staticHighlight);

    // Dynamic lights have no direction here, so they take the bump shading of
    // the baked lights, weighted by how bright each style was baked rather
    // than by its current value, so a flickering style does not move it either.
    vec4 styleWeight = max(lightmapR, max(lightmapG, lightmapB));
    dlightBump = (dot(styleWeight, styleBump) + 0.0001) / (dot(styleWeight, vec4(1.0)) + 0.0001);
  }

  vec3 shadedLightmap = (vLightstyleBrightness * styleBump) * lightmapStyles;
  vec3 specularLightmap = (vLightstyleBrightness * styleSpecular) * lightmapStyles;

  // Pre-calculate common factors to avoid redundant calculations
  vec3 shadeAmbient = vLightDot * uShadeLight + uAmbientLight + vDynamicLightDot * uDynamicShadeLight;
  vec3 lightingFactor = (shadedLightmap * shadow + surfaceDlight * dlightBump) * shadeAmbient;
  vec3 emissiveMask = clamp(luminance.rgb + vec3(uBloomEmissiveScale), 0.0, 1.0);
  // Static specular is attenuated by the shadow maps; dynamic specular is
  // attenuated via surfaceDlight, which already has the point shadows baked in.
  vec3 specularColor = (specularLightmap * shadow + dynamicSpecular * surfaceDlight) * uSpecularFactor;

  // How much each probe of the draw counts here, read once for the reflection, the light of the surroundings and the
  // debug views; a surface that needs none of them (a uniform test, no divergence) skips the reads of the data rows.
  // The specular occlusion, the same for the reflection and the light of the surroundings, is read with it.
  EnvProbeBlend probeBlend = envProbeNoBlend();
  float probeOcclusion = 1.0;

  if (uReflectivity > 0.0 || uProbeLight > 0.0 || uEnvProbeDebug != 0) {
    probeBlend = envProbeBlend(vWorldPos);
    probeOcclusion = envProbeOcclusion(probeBlend, surfaceLight);
  }

  float reflectionFresnel = fresnelSchlickRoughness(max(dot(reflectionNormal, reflectionView), 0.0), uReflectivity, uRoughness);
  reflection = vec4(0.0);
  vec3 reflected = reflect(-reflectionView, reflectionNormal);
  vec4 planar = vec4(0.0);
  vec4 probeReflection = vec4(0.0);

  // The surroundings the surface mirrors: the probe, weighted by Fresnel and by the reflection mask, on a material whose
  // F0 is above 0 (opt-in per material). In the probe's units, which are those of the lit color, so it goes in before
  // gamma. F0 0 is a material that reflects nothing: the roughness-limited Fresnel alone would still rise at grazing angles.
  if (reflectionMask > 0.0 && uReflectivity > 0.0) {
    // A bumped normal can mirror the view below the face's own plane; that part of the reflection fades out instead
    // of showing what lies under the floor.
    vec3 faceNormal = normalize(vNormal);
    float horizon = horizonOcclusion(reflected, faceNormal);
    float reflectionWeight = reflectionFresnel * reflectionMask * uEnvProbeStrength * horizon;
    vec3 base = sampleEnvProbe(probeBlend, vWorldPos, reflectionNormal, reflectionView, uRoughness) * probeOcclusion;

    // The scene mirrored about the surface's plane replaces the probe where it drew something: the real room, no
    // occlusion to guess. uPlanarReflection is one value per draw.
    if (uPlanarReflection > 0.0) {
      planar = samplePlanarReflection(vWorldPos, reflected, faceNormal, PLANAR_REFLECTION_LOOKUP_DISTANCE * uReflectDistort, uRoughness, true);
    }

    // the probe's share is the one the screen may swap; without a probe there is none (a uniform test), so the surface
    // reflects only its picture, and the screen, which only ever refines the probe, nothing
    float probeShare = (1.0 - planar.a) * float(hasEnvProbe());
    probeReflection = vec4(base, 1.0) * reflectionWeight * probeShare;
    reflection = vec4((base * probeShare + planar.rgb * planar.a) * reflectionWeight, reflectionWeight);
  }

  // The light of the surroundings, on top of the lightmap (which has it already, so this is opt-in per material); the
  // irradiance is black without a probe.
  vec3 probeLight = vec3(0.0);

  if (uProbeLight > 0.0) {
    probeLight = texel.rgb * envProbeIrradiance(probeBlend, reflectionNormal)
      * probeOcclusion * uProbeLight * uEnvProbeStrength;
  }

  // Combine lighting in one operation per channel
  vec3 emissiveColor = texel.rgb * emissiveMask;
  vec3 finalColor = texel.rgb * lightingFactor + specularColor + emissiveColor + reflection.rgb + probeLight;

  bool probeDebugView = uEnvProbeDebug != 0 && hasEnvProbe();
  bool planarDebugView = planarReflectionDebugView();

  if (probeDebugView) {
    // 1 and 3: a mirror, 2: the probes the surface takes its reflection from, as colors weighed like the probes, 4: the
    // light around the surface, 5: distance bands along the corrected direction
    switch (uEnvProbeDebug) {
      case 2:
        finalColor = vec3(0.0);

        for (int slot = 0; slot < PROBE_BLEND_SLOTS; slot++) {
          finalColor += probeDebugColor(float(blendProbe(slot) + 1)) * probeBlend.weights[slot];
        }

        finalColor *= 0.5 + 0.5 * dot(reflectionNormal, vec3(0.0, 0.0, 1.0));
        break;
      case 4:
        finalColor = envProbeIrradiance(probeBlend, reflectionNormal);
        break;
      case 5:
        finalColor = envProbeDistanceBands(probeBlend, vWorldPos, reflectionNormal, reflectionView);
        break;
      default:
        finalColor = sampleEnvProbe(probeBlend, vWorldPos, reflectionNormal, reflectionView, 0.0);
        break;
    }
  }

  // r_planar_reflections_debug 1: the mirrored scene alone where the draw has a picture, black where it has nothing
  if (planarDebugView) {
    finalColor = planar.rgb * planar.a;
  }

  color = finalColor;
  alpha = texel.a * uAlpha;

  emissiveColor += texel.rgb * surfaceDlight * uBloomDlightScale;
  emissiveColor += (specularColor + reflection.rgb) * uBloomSpecularScale;
  emissive = emissiveColor;

  // The screen swaps only the probe's share, never a picture's. A debug view is all the color holds, so there is
  // nothing for the screen to swap; the emissive keeps the reflection for bloom.
  reflection = probeReflection * float(!probeDebugView && !planarDebugView);
}

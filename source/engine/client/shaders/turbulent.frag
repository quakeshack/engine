#version 300 es
precision highp float;
precision highp sampler2D;
precision highp sampler2DArray;

layout(location = 0) out vec4 fragColor;
layout(location = 1) out vec4 fragEmissive;

uniform float uGamma;
uniform float uTime;
uniform float uInterpolation;
uniform float uAlpha;
uniform float uBloomEmissiveScale;
uniform float uBloomDlightScale;
uniform sampler2D tTexture;
uniform sampler2D tLuminance;
uniform sampler2DArray tLightmap;
uniform sampler2D tDlight;
#include "refraction.glsl"
#include "ssr.glsl"
#include "planar-reflection.glsl"
#include "specular.glsl"
#include "envprobe.glsl"
uniform float uWaterFogDensity;
uniform float uCameraInside;
uniform float uBloomSpecularScale;

// Reflectance of the liquid looking straight at it (Fresnel F0), 0 = it does not reflect and the draw is unchanged.
uniform float uReflection;

// A liquid is a smooth surface: the probe's reflection stays sharp, and the waves tilt the normal by this much.
const float LIQUID_ROUGHNESS = 0.2;
const float WAVE_NORMAL_TILT = 0.15;

in vec4 vTexCoord;
#include "lightstyle-fragment.glsl"
#include "fog-fragment.glsl"
in vec3 vFallbackLight;
in vec2 vDlightTexCoord;
in float vHasLightmap;
in vec3 vFaceNormal;
in vec3 vViewVec;
in vec3 vWorldPos;

void main(void) {
  vec2 warpPhase = vec2(vTexCoord.t, vTexCoord.s) * 3.141593 + uTime;
  vec2 warpedTexCoord = vTexCoord.st + sin(warpPhase) * 0.125;
  // liquids are opaque per texel, their translucency is uAlpha
  vec3 texel = texture(tTexture, warpedTexCoord).rgb;
  vec3 luminance = texture(tLuminance, warpedTexCoord).rgb;

  vec3 d = mix(
    vFallbackLight,
    vec3(
      dot(texture(tLightmap, vec3(vTexCoord.zw, 0.0)), vLightstyleBrightness),
      dot(texture(tLightmap, vec3(vTexCoord.zw, 1.0)), vLightstyleBrightness),
      dot(texture(tLightmap, vec3(vTexCoord.zw, 2.0)), vLightstyleBrightness)
    ),
    step(0.5, vHasLightmap)
  );

  vec3 dlight = texture(tDlight, vDlightTexCoord).rgb;

  vec3 emissiveColor = texel * clamp(luminance + vec3(uBloomEmissiveScale), 0.0, 1.0);

  // Refraction shifts what is seen behind the surface along the slope of the same waves that warp its texture.
  // uRefraction is one value per draw, so every fragment takes the same side of these branches: they cost no
  // divergence and spare the liquids that do not refract (opaque ones, maps that did not opt in) the texture reads.
  vec2 screenUV = gl_FragCoord.xy / uScreenSize;
  float surfaceDepth = linearizeDepth(gl_FragCoord.z);
  bool refracts = uRefraction > 0.0;
  vec2 behindUV = screenUV;
  if (refracts) {
    behindUV = refractedScreenUV(tDepth, screenUV, cos(warpPhase), surfaceDepth);
  }

  // Depth-based water fog: sample scene depth and compare to surface depth.
  // When the geometry behind the surface is far away the water column is deep,
  // making the liquid appear more opaque and absorbing more color.
  // Disabled when the camera is inside the liquid — the UnderwaterFogEffect
  // post-process handles interior fogging and computing it here would apply
  // the fake depth fog to the outside world seen through the surface.
  float depthFog = 0.0;
  if (uWaterFogDensity > 0.0 && uCameraInside < 0.5) {
    float rawSceneDepth = texture(tDepth, behindUV).r;
    // No geometry behind the water surface (sky) — treat as shallow.
    if (rawSceneDepth < 1.0) {
      float sceneDepth   = linearizeDepth(rawSceneDepth);
      float waterDepth   = max(0.0, sceneDepth - surfaceDepth);
      depthFog = clamp(1.0 - exp(-uWaterFogDensity * waterDepth), 0.0, 0.85);
    }
  }

  // Effective alpha: shallow edges keep material alpha, deeper areas go more opaque.
  float effectiveAlpha = uAlpha + depthFog * (1.0 - uAlpha);

  vec3 litColor = texel * (d + dlight);
  // Darken color at depth to simulate light absorption.
  litColor = mix(litColor, litColor * 0.3, depthFog);

  vec3 surfaceColor = litColor + emissiveColor;
  float surfaceAlpha = effectiveAlpha;
  vec3 reflectionEmissive = vec3(0.0);
  vec4 planar = vec4(0.0);

  // The surroundings the surface mirrors, weighted by Fresnel so it shows at grazing angles and little looking down.
  // uReflection is one value per draw, like uRefraction. Without a probe or a mirrored picture of its plane there is
  // nothing to reflect and the surface must not darken toward black, hence the check.
  bool probe = hasEnvProbe();
  if (uReflection > 0.0 && (probe || uPlanarReflection > 0.0)) {
    vec3 faceNormal = normalize(vFaceNormal);
    vec3 viewDirection = normalize(vViewVec);
    // the face's plane spanned by two vectors that are not aligned to its texture, only the waves need a direction
    vec3 helper = abs(faceNormal.z) < 0.99 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
    vec3 waveTangent = normalize(cross(helper, faceNormal));
    vec3 waveBitangent = cross(faceNormal, waveTangent);
    vec2 slope = cos(warpPhase) * WAVE_NORMAL_TILT;
    vec3 waveNormal = normalize(faceNormal + waveTangent * slope.x + waveBitangent * slope.y);

    vec3 reflectedDirection = reflect(-viewDirection, waveNormal);
    // r_envprobe_strength scales the whole reflection, probe, picture and screen alike
    float fresnel = fresnelSchlickRoughness(max(dot(waveNormal, viewDirection), 0.0), uReflection, LIQUID_ROUGHNESS) * uEnvProbeStrength;
    vec3 reflection = sampleEnvProbe(envProbeBlend(vWorldPos), vWorldPos, waveNormal, viewDirection, LIQUID_ROUGHNESS);

    // the scene mirrored about the surface's plane, blurred at the liquid's roughness as the march blurs what it hits
    planar = samplePlanarReflection(vWorldPos, reflectedDirection, faceNormal, PLANAR_REFLECTION_LOOKUP_DISTANCE, LIQUID_ROUGHNESS, false);

    // what is on screen replaces the probe where the ray meets it, all in lit units (the branch around this is on
    // uniforms, so the march's derivatives see the whole quad); not under the picture, which shows the mirror image
    // the screen would only approximate: the march weighs the probe's share, none without a probe. The flat mirror ray
    // is traced and the waves move only where the picture is read, as far as they move the planar picture's lookup, so
    // the reflection wobbles alike on both sides of the distance where the picture fades to the march
    vec3 flatReflected = reflect(-viewDirection, faceNormal);
    vec3 waveOffset = (reflectedDirection - flatReflected) * PLANAR_REFLECTION_LOOKUP_DISTANCE;
    // at a grazing angle the flat ray is lifted just above the surface, as the other marches lift theirs
    vec4 screen = marchScreenReflection(vWorldPos, liftAboveFace(flatReflected, faceNormal), LIQUID_ROUGHNESS, faceNormal, fresnel * (1.0 - planar.a) * float(probe), waveOffset);
    reflection = mix(reflection, screen.rgb, screen.a);

    // the picture replaces that where it drew something; without a probe the surface reflects only there
    reflection = mix(reflection, planar.rgb, planar.a);
    fresnel *= mix(planar.a, 1.0, float(probe));

    // baked at gamma 1, shown at the display's
    reflection = pow(reflection, vec3(uGamma));

    // over what is behind: alpha' = 1 - (1 - alpha) * (1 - F), the color weighted so the blend or the refraction
    // composition below gives (surface * alpha * (1 - F) + reflection * F) over what is behind
    surfaceAlpha = 1.0 - (1.0 - effectiveAlpha) * (1.0 - fresnel);
    surfaceColor = (surfaceColor * effectiveAlpha * (1.0 - fresnel) + reflection * fresnel) / max(surfaceAlpha, 1e-4);
    reflectionEmissive = reflection * fresnel * uBloomSpecularScale;
  }

  // apply scene fog (mix RGB only, preserve alpha)
  vec3 finalRgb = mix(uFogColor, surfaceColor, vFog);
  fragColor = vec4(finalRgb, surfaceAlpha);

  emissiveColor += texel * dlight * uBloomDlightScale;
  vec3 bloomEmissive = pow(emissiveColor, vec3(uGamma)) + reflectionEmissive;
  bloomEmissive = mix(uFogColor, bloomEmissive, vFog);
  fragEmissive = vec4(bloomEmissive, surfaceAlpha);

  // A refracting surface already holds what is behind it, so it replaces the pixel instead of blending over it. The
  // emissive stays blended, unshifted.
  if (refracts) {
    fragColor = composeRefraction(tSceneColor, behindUV, fragColor.rgb, surfaceAlpha);
  }

  // r_planar_reflections_debug 1: the mirrored scene alone where the plane has a picture, black where it has nothing;
  // a liquid without a picture is drawn as it is, as an opaque mirror or a pane is (brush-shading.glsl)
  if (planarReflectionDebugView()) {
    fragColor = vec4(pow(planar.rgb * planar.a, vec3(uGamma)), 1.0);
    fragEmissive = vec4(0.0, 0.0, 0.0, 1.0);
  }
}

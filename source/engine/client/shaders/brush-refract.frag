#version 300 es
precision highp float;
precision highp sampler2D;
precision highp sampler2DArray;

layout(location = 0) out vec4 fragColor;
layout(location = 1) out vec4 fragEmissive;

#include "brush-shading.glsl"
#include "ssr.glsl"

// What `brush` does not have: with screen-space reflections the reflection of a surface with a specular map is what
// its ray meets on screen, the probe's where it misses. Without a probe there is no reflection at all.
vec3 refineReflection(vec3 probeReflection, vec3 worldPos, vec3 N, vec3 V, float roughness) {
  if (uSSR <= 0.0 || uProbeOrigin.w < 0.5) {
    return probeReflection;
  }

  vec4 hit = traceScreenSpaceReflection(worldPos, reflect(-V, N));
  // a rough surface does not show a sharp picture of the screen
  float sharpness = 1.0 - smoothstep(0.1, 0.4, roughness);
  // the hit is display color, the probe is in the units of the lit color, before gamma
  vec3 hitColor = pow(hit.rgb, vec3(1.0 / uGamma));

  return mix(probeReflection, hitColor, hit.a * sharpness);
}

// A translucent brush surface that refracts what is behind it (glass, a material with MF_REFRACT). It is shaded like
// `brush`, except that it receives no shadows: it lets the light through. The point lights still light it.
void main(void) {
  vec3 pointDlight = pointLightAttenuation(uPointLightPos0, uPointLightRadius0, uPointLightColor0)
                    + pointLightAttenuation(uPointLightPos1, uPointLightRadius1, uPointLightColor1)
                    + pointLightAttenuation(uPointLightPos2, uPointLightRadius2, uPointLightColor2);

  vec3 color;
  vec3 emissive;
  float alpha;
  shadeBrushSurface(1.0, pointDlight, color, emissive, alpha);

  // The normal map bends what is seen through the surface; a flat one (no map) bends nothing, like flat glass.
  vec2 distortion = texture(tNormal, vTexCoord.xy).xy * 2.0 - 1.0;
  vec2 screenUV = gl_FragCoord.xy / uScreenSize;
  vec2 behindUV = refractedScreenUV(tDepth, screenUV, distortion, linearizeDepth(gl_FragCoord.z));

  // the color replaces the pixel, the emissive is blended over the unshifted one behind, see refraction.glsl
  fragColor = composeRefraction(tSceneColor, behindUV, color, alpha);
  fragEmissive = vec4(emissive, alpha);
}

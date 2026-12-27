#version 300 es
precision highp float;
precision highp sampler2D;
precision highp sampler2DShadow;
precision highp samplerCubeShadow;
precision highp sampler2DArray;

layout(location = 0) out vec4 fragColor;
layout(location = 1) out vec4 fragEmissive;

uniform float uGamma;
uniform sampler2D tTexture;
uniform sampler2D tLuminance;
uniform float uAlpha;
uniform float uBloomEmissiveScale;

#include "entity-lighting.glsl"
#include "reflection-outputs.glsl"
#include "fog-fragment.glsl"

// Specular highlight for alias models — MDL models carry no per-texel
// specular map, so intensity/shininess are fixed, tuned for a subtle,
// non-metallic highlight rather than a per-material property. Ambient light
// is intentionally excluded since it is non-directional and produces no
// highlight.
const float kAliasSpecularRoughness = 0.417;
const float kAliasSpecularIntensity = 0.034;

void main(void){
  vec4 texel = texture(tTexture, vTexCoord);
  vec3 luminance = texture(tLuminance, vTexCoord).rgb;

  vec3 lighting;
  vec3 specular;
  vec4 reflection;
  computeEntityLighting(kAliasSpecularRoughness, kAliasSpecularIntensity, lighting, specular, reflection);

  fragColor = vec4(texel.rgb * mix(vec3(1.0), lighting, texel.a) + specular * texel.a, uAlpha);
  fragColor.rgb = pow(fragColor.rgb, vec3(uGamma));
  // apply fog
  vec3 finalRgb = mix(uFogColor, fragColor.rgb, vFog);
  fragColor = vec4(finalRgb, fragColor.a);
  vec3 emissiveColor = texel.rgb * clamp(luminance + vec3(uBloomEmissiveScale), 0.0, 1.0);
  emissiveColor = pow(emissiveColor, vec3(uGamma));
  emissiveColor = mix(uFogColor, emissiveColor, vFog);
  fragEmissive = vec4(emissiveColor, fragColor.a);
  fragColor.rgb = tracedReflectionDebugView(fragColor.rgb, gl_FragCoord.xy, 1.0 / gl_FragCoord.w, reflection.a * texel.a, uGamma);
  // the reflection is part of specular, which is scaled by the texel's alpha
  writeReflectionOutputs(reflection.rgb * texel.a, reflection.a * texel.a, normalize(vNormal), kAliasSpecularRoughness, vFog);
}

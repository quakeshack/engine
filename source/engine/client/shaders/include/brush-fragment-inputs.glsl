// The uniforms and inputs of the fragment stage of the brush programs (`brush`, `brush-refract`), the counterpart of
// brush-vertex.glsl. The shadow maps are not here: only `brush` samples them.
uniform float uGamma;
uniform float uInterpolation;
uniform float uAlpha;
uniform float uBloomEmissiveScale;
uniform float uBloomDlightScale;
uniform float uBloomSpecularScale;
// The material's GGX roughness and its reflectance at normal incidence (F0, above 0 = it reflects), see MaterialBinder.
uniform float uRoughness;
uniform float uReflectivity;
// The material's `mirrorDistort`: how far its normal map shifts the picture of its plane, see planar-reflection.glsl.
uniform float uReflectDistort;
// The material's probeLight (light from the probe's surroundings added), see MaterialBinder.
uniform float uProbeLight;
// The material's specularFactor: how much the highlights of lights contribute, 0 to 1.
uniform float uSpecularFactor;
// Whether tSpecular holds the material's reflection mask (counted by its luminance) instead of its specular map.
uniform bool uReflectMask;
// 0 in a probe bake (FrameUniforms): no highlight of static light, which would show from the probe's origin.
uniform float uStaticHighlight;

uniform sampler2D tTextureA;
uniform sampler2D tTextureB;
// The baked light (layers 0 to 2) and the deluxemap (3 to 5), see Lightmaps.ts.
uniform sampler2DArray tLightmap;
uniform sampler2D tDlight;
uniform sampler2D tLuminance;
uniform sampler2D tNormal;
uniform sampler2D tSpecular;

// The point lights that may cast shadows (see ShadowMap.selectPointLights()): their light is not in the baked
// dlight texture, each program adds it itself.
uniform vec3 uPointLightPos0;
uniform vec3 uPointLightPos1;
uniform vec3 uPointLightPos2;
uniform float uPointLightRadius0;
uniform float uPointLightRadius1;
uniform float uPointLightRadius2;
uniform vec3 uPointLightColor0;
uniform vec3 uPointLightColor1;
uniform vec3 uPointLightColor2;

uniform bool uPerformDotLighting;
uniform bool uHaveDeluxemap;

uniform vec3 uAmbientLight;
uniform vec3 uShadeLight;
uniform vec3 uDynamicShadeLight;

in vec4 vTexCoord;
#include "lightstyle-fragment.glsl"
in float vLightDot;
in float vDynamicLightDot;
#include "fog-fragment.glsl"
in vec3 vNormal;
in vec3 vLightVec;
in vec3 vDynamicLightVec;
in vec3 vTangent;
in vec3 vBitangent;
in vec3 vViewVec;
in vec4 vShadowCoord;
in vec3 vWorldPos;

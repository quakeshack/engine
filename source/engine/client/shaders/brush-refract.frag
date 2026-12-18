#version 300 es
precision highp float;
precision highp sampler2D;
precision highp sampler2DArray;

layout(location = 0) out vec4 fragColor;
layout(location = 1) out vec4 fragEmissive;

#include "brush-shading.glsl"
#include "refraction.glsl"
#include "ssr.glsl"

// How much of its refraction and its screen reflection the draw keeps at its distance (BrushModelRenderer.RefractionFade):
// 1 near, down to 0 at r_refraction_distance, beyond which `brush` draws the glass with its probe alone.
uniform float uRefractionFade;

// A translucent brush surface that refracts what is behind it (glass, a material with MF_REFRACT). It is shaded like
// `brush`, except that it receives no shadows: it lets the light through. The point lights still light it. It is drawn
// after the screen pass (ScreenSpaceReflections), so it reflects what is on screen by marching itself (ssr.glsl), over
// its probe or, with the `mirrorDistort` key, the picture of its plane (shadeBrushSurface).
void main(void) {
  vec3 pointDlight = pointLightAttenuation(uPointLightPos0, uPointLightRadius0, uPointLightColor0)
                    + pointLightAttenuation(uPointLightPos1, uPointLightRadius1, uPointLightColor1)
                    + pointLightAttenuation(uPointLightPos2, uPointLightRadius2, uPointLightColor2);

  vec3 color;
  vec3 emissive;
  float alpha;
  // glass is drawn after the opaque pass and keeps its reflection in its color only
  vec4 reflection;
  vec3 reflectionNormal;
  shadeBrushSurface(1.0, pointDlight, color, emissive, alpha, reflection, reflectionNormal);

  // What is on screen replaces the probe's picture where the reflected ray meets it, by the reflection's weight, in
  // the lit color as the screen pass swaps it in the opaque one (ssr-composite.frag), and in the emissive, which holds
  // the reflection for bloom. A bumped normal can mirror the view below the face: the ray is lifted just above it, or
  // it would start behind the face. Out of any branch: the march takes derivatives. The screen only ever refines the
  // probe: no march without one, and none under the plane's picture (shadeBrushSurface leaves only the probe's share to
  // swap, nothing then; the transparent pass did not make the screen's picture for a plane the picture covers). It
  // fades out with the refraction toward r_refraction_distance, so the switch to `brush` beyond it changes nothing.
  vec3 faceNormal = normalize(vNormal);
  vec3 reflected = reflect(-normalize(vViewVec), reflectionNormal);
  vec3 marchDirection = normalize(reflected + faceNormal * max(0.0, HORIZON_MARCH_LIFT - dot(reflected, faceNormal)));
  vec4 screen = marchScreenReflection(vWorldPos, marchDirection, uRoughness, faceNormal, reflection.a);
  vec3 swap = screen.a * uRefractionFade * (screen.rgb * reflection.a - reflection.rgb);

  color = brushDisplayColor(color + swap);
  emissive = brushDisplayColor(emissive + swap * uBloomSpecularScale);

  // The normal map bends what is seen through the surface; a flat one (no map) bends nothing, like flat glass.
  vec2 distortion = texture(tNormal, vTexCoord.xy).xy * 2.0 - 1.0;
  vec2 screenUV = gl_FragCoord.xy / uScreenSize;
  vec2 behindUV = refractedScreenUV(tDepth, screenUV, distortion, linearizeDepth(gl_FragCoord.z));

  // the color replaces the pixel, the emissive is blended over the unshifted one behind, see refraction.glsl
  fragColor = composeRefraction(tSceneColor, behindUV, color, alpha);
  fragEmissive = vec4(emissive, alpha);
}

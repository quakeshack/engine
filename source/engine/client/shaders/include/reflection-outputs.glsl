// The two outputs the sky and the opaque programs write beside color and emissive: what screen-space reflections read
// of the small view they are traced in (ScreenSpaceReflections.ts), the only target that has them. Every program drawn
// into it writes both, or what it leaves out is undefined where it drew; anywhere else they go nowhere. The color keeps
// its reflection: these say what it holds, so ssr-source.frag can swap it. Both are 8 bits a channel, as the color.
#include "surface-encoding.glsl"

layout(location = 2) out vec4 fragReflection;
layout(location = 3) out vec4 fragSurface;

/**
 * Writes the reflection a fragment's color holds, as far as the screen may swap it, and the surface it was taken from.
 * @param reflection What was added to the lit color for the reflection, before gamma and fog: already weighted;
 *   stored up to 1, as the color.
 * @param weight What the reflected light was weighted with (Fresnel, mask, strength, occlusion), 0 where nothing
 *   reflects or the screen is to leave it as it is (a planar reflection, shadeBrushSurface); the other values say
 *   nothing then.
 * @param normal The normal the reflection was taken along, world space, of unit length.
 * @param roughness The roughness the reflection was taken with.
 * @param fog The fog factor the color was mixed with (1 without fog).
 */
void writeReflectionOutputs(vec3 reflection, float weight, vec3 normal, float roughness, float fog) {
  fragReflection = vec4(reflection, weight);
  fragSurface = vec4(encodeSurfaceNormal(normal), roughness, fog);
}

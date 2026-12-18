// The light of a pixel of the opaque scene as reflections hold it: the display color with gamma and fog taken out, its
// glow added again.
#include "display-color.glsl"
#include "scene-readback.glsl"

/**
 * @param display The pixel's display color.
 * @param emissive The pixel's glow, in display color too.
 * @param fog The pixel's fog factor, 1 without fog.
 * @param emissiveScale How many times more the glow counts (r_envprobe_emissive).
 * @returns The light, in the units of a probe sample.
 */
vec3 sceneRadiance(vec3 display, vec3 emissive, float fog, float emissiveScale) {
  return withGlow(displayToLit(display, fog), displayToLit(emissive, fog), emissiveScale);
}

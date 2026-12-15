// The frame's camera in a fragment stage, and where a world point lands on the screen: what a lookup in a picture drawn
// with the frame's projection needs (ssr-trace.glsl, planar-reflection.glsl).
#include "depth.glsl"
#include "view-projection.glsl"

uniform vec3 uViewOrigin;
uniform mat3 uViewAngles;

/**
 * A view-space point on the screen.
 * @param viewPosition From worldToView, in front of the near plane.
 * @param size The size of the scene.
 * @returns x and y in pixels, z the window depth the depth buffer holds.
 */
vec3 viewToScreen(vec3 viewPosition, vec2 size) {
  vec4 clip = viewToClip(viewPosition, uPerspective);
  vec3 device = clip.xyz / clip.w;

  return vec3((device.xy * 0.5 + 0.5) * size, device.z * 0.5 + 0.5);
}

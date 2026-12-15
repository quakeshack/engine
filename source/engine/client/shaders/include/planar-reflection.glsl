// The picture of the scene mirrored about the plane of the surface being drawn (PlanarReflections.ts), the base of a
// liquid's or a mirror's reflection under the screen-space march: in lit units like a probe sample (gamma 1, no fog,
// glow added at r_envprobe_emissive), alpha 1 where the mirrored scene drew something. It is drawn with the frame's
// projection, so a point on the mirror is on the same pixel of it as of the screen.
#include "screen-projection.glsl"

uniform sampler2D tPlanarReflection;
// 1 while the plane of the draw has a picture this frame, 0 for the probe alone.
uniform float uPlanarReflection;
// r_planar_reflections_debug: 1 shows the picture alone.
uniform int uPlanarReflectionDebug;

// Where a wave or a normal map tilts the reflected ray, the picture is read where the tilted ray is this far from the
// surface, in units. The picture has no distances, so this stands in for how far away what it shows is: the tilt
// shifts a near reflection less than it would and a far one more.
const float PLANAR_REFLECTION_LOOKUP_DISTANCE = 64.0;

/**
 * What the mirrored scene shows along a reflected ray.
 * @param origin Where the ray leaves the surface, world space.
 * @param direction The reflected ray, unit length (off the wave's or the normal map's normal).
 * @param planeNormal The normal of the mirror's plane.
 * @param lookupDistance How far along the tilted ray the picture is read, PLANAR_REFLECTION_LOOKUP_DISTANCE for a
 * liquid's waves; 0 reads it at the fragment's own pixel, a flat mirror whatever the normal.
 * @returns The reflection in lit units, and in alpha how much of the base it is: 0 where the plane has no picture or
 * the picture has nothing there.
 */
vec4 samplePlanarReflection(vec3 origin, vec3 direction, vec3 planeNormal, float lookupDistance) {
  // the ray's mirror image goes on behind the surface; for a flat one it is the line of sight through the fragment
  vec3 mirrored = direction - 2.0 * dot(direction, planeNormal) * planeNormal;
  vec3 lookup = viewToScreen(worldToView(origin + mirrored * lookupDistance, uViewOrigin, uViewAngles), vec2(1.0));
  // the picture clamps at its edges, where the tilt would reach past it; explicit level: callers branch per fragment
  vec4 picture = textureLod(tPlanarReflection, lookup.xy, 0.0);

  return vec4(picture.rgb, picture.a * uPlanarReflection);
}

// The picture of the scene mirrored about the plane of the surface being drawn (PlanarReflections.ts), the base of a
// liquid's or a mirror's reflection under the screen-space march: in lit units like a probe sample (gamma 1, no fog,
// glow added at r_envprobe_emissive), alpha 1 where the mirrored scene drew something and RGB 0 where it drew nothing
// (premultiplied, so its mip levels average only what was drawn). It is drawn with the frame's projection, so a point
// on the mirror is on the same pixel of it as of the screen.
#include "screen-projection.glsl"
#include "reflection-cone.glsl"

uniform sampler2D tPlanarReflection;
// How much of the reflection the picture of the draw's plane is this frame: 1, less while it fades in or out after
// the plane gained or lost its picture, 0 for the probe alone.
uniform float uPlanarReflection;
// Where the picture fades to the probe, units from the eye: whole nearer than x, gone beyond y
// (r_planar_reflections_distance; far beyond any map while it is 0).
uniform vec2 uPlanarReflectionFade;
// r_planar_reflections_debug: 1 shows the picture alone.
uniform int uPlanarReflectionDebug;
// r_planar_reflections_blur: 1 reads the level of the surface's roughness, 0 always level 0 (the picture has no mips).
uniform float uPlanarReflectionBlur;

// Where a wave or a normal map tilts the reflected ray, the picture is read where the tilted ray is this far from the
// surface, in units. The picture has no distances, so this stands in for how far away what it shows is: the tilt
// shifts a near reflection less than it would and a far one more.
const float PLANAR_REFLECTION_LOOKUP_DISTANCE = 64.0;

/**
 * The level of the picture a reflection at a roughness reads: the screen march's cone (ssr.glsl), its ray taken to go
 * as far behind the mirror as the eye is in front of it, d. The picture has no distances, and with that guess they
 * cancel out: the cone's radius, roughness × REFLECTION_CONE_SPREAD × d, over the width of a texel at the reflected
 * point's depth 2d, 4d / (P[1][1] × height), is the same at every distance.
 * @param roughness Perceptual roughness of the surface: 0 reads level 0, a sharp mirror.
 * @returns The level, 0 or more; the sampler clamps it to the last one. Always 0 while r_planar_reflections_blur is 0.
 */
float planarReflectionLevel(float roughness) {
  float texels = roughness * REFLECTION_CONE_SPREAD * uPerspective[1][1] * float(textureSize(tPlanarReflection, 0).y) * 0.25;

  return log2(max(texels, 1.0)) * uPlanarReflectionBlur;
}

/**
 * What the mirrored scene shows along a reflected ray, blurred as the screen march blurs what it hits.
 * @param origin Where the ray leaves the surface, world space.
 * @param direction The reflected ray, unit length (off the wave's or the normal map's normal).
 * @param planeNormal The normal of the mirror's plane.
 * @param lookupDistance How far along the tilted ray the picture is read, PLANAR_REFLECTION_LOOKUP_DISTANCE for a
 * liquid's waves; 0 reads it at the fragment's own pixel, a flat mirror whatever the normal.
 * @param roughness Perceptual roughness of the surface, for the level of the picture (planarReflectionLevel).
 * @returns The reflection in lit units, and in alpha how much of the base it is: 0 where the plane has no picture or
 * the picture has nothing there, between 0 and 1 where a blurred level reaches past the edge of what was drawn, while
 * the picture fades in or out (uPlanarReflection) and over the distance it fades to the probe in. Where a tilted
 * lookup finds less than all of it, the fragment's own pixel fills in the rest.
 */
vec4 samplePlanarReflection(vec3 origin, vec3 direction, vec3 planeNormal, float lookupDistance, float roughness) {
  // the ray's mirror image goes on behind the surface; for a flat one it is the line of sight through the fragment
  vec3 mirrored = direction - 2.0 * dot(direction, planeNormal) * planeNormal;
  vec3 lookup = viewToScreen(worldToView(origin + mirrored * lookupDistance, uViewOrigin, uViewAngles), vec2(1.0));
  float level = planarReflectionLevel(roughness);
  // the picture clamps at its edges, where the tilt would reach past it; explicit level: callers branch per fragment
  vec4 picture = textureLod(tPlanarReflection, lookup.xy, level);

  // A tilt can carry the lookup above a waterline, where the mirrored view drew nothing: the probe showed through in
  // spots there. The picture at the fragment's own pixel shows through instead, premultiplied under the tilted one: the
  // fragment lies on the mirror, so the mirrored view drew something there. The branch skips a second read where the
  // tilted one is covered, which is everywhere but along the edges of what the mirrored view drew: neighboring
  // fragments take the same side.
  if (picture.a < 1.0 && lookupDistance > 0.0) {
    vec3 own = viewToScreen(worldToView(origin, uViewOrigin, uViewAngles), vec2(1.0));

    picture += (1.0 - picture.a) * textureLod(tPlanarReflection, own.xy, level);
  }

  // where a level averages drawn and undrawn texels, the color is the drawn ones' and alpha their share: the caller
  // mixes by alpha, so a color still scaled by it would darken that edge twice
  vec3 light = picture.rgb / max(picture.a, 1e-4);
  float near = 1.0 - smoothstep(uPlanarReflectionFade.x, uPlanarReflectionFade.y, distance(origin, uViewOrigin));

  return vec4(light, picture.a * uPlanarReflection * near);
}

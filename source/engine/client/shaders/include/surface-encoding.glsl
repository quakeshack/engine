// How the surface output of the opaque pass stores a normal in 8 bits (reflection-outputs.glsl writes it, the
// screen-space reflection passes read it): octahedral in Quake axes, as signed values around 128/255, so the normal of
// an untilted floor (the middle of the map) and of an upright wall are exact, and the average of two of them (an MSAA
// resolve at an edge) is a direction between them, away from the fold of downward normals.
#include "octahedral.glsl"

/**
 * A normal as the surface target stores it.
 * @param normal A unit normal, world space.
 * @returns The two stored channels.
 */
vec2 encodeSurfaceNormal(vec3 normal) {
  return ((octahedralEncode(normal) * 2.0 - 1.0) * 127.0 + 128.0) / 255.0;
}

/**
 * The normal the surface target stores, the inverse of encodeSurfaceNormal.
 * @param stored The two stored channels.
 * @returns A unit normal, world space.
 */
vec3 decodeSurfaceNormal(vec2 stored) {
  return octahedralDecode(((stored * 255.0 - 128.0) / 127.0) * 0.5 + 0.5);
}

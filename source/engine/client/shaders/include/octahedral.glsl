// Octahedral maps: a sphere of directions on a square, a probe of the atlas per layer (EnvProbeAtlas). In Quake axes,
// with the fold on -Z: the upper hemisphere fills the inner diamond, so floors, which reflect upward, never read near the
// fold; the lower one is folded out to the corners. A texel across the fold is not its neighbor on the sphere, so
// bilinear filtering is off by up to half a texel there (r_envprobe_debug 1 on a smooth ceiling shows it).

/**
 * Where a direction lies on the octahedral map.
 * @param direction Any direction, not necessarily of unit length (not zero).
 * @returns Texture coordinates, 0 to 1.
 */
vec2 octahedralEncode(vec3 direction) {
  vec3 onOctahedron = direction / (abs(direction.x) + abs(direction.y) + abs(direction.z));
  vec2 signs = vec2(onOctahedron.x >= 0.0 ? 1.0 : -1.0, onOctahedron.y >= 0.0 ? 1.0 : -1.0);
  vec2 folded = (1.0 - abs(onOctahedron.yx)) * signs;
  vec2 uv = mix(folded, onOctahedron.xy, step(0.0, onOctahedron.z));

  return uv * 0.5 + 0.5;
}

/**
 * The direction a point of the octahedral map stands for, the inverse of octahedralEncode.
 * @param uv Texture coordinates, 0 to 1.
 * @returns A unit direction.
 */
vec3 octahedralDecode(vec2 uv) {
  vec2 onSquare = uv * 2.0 - 1.0;
  vec3 direction = vec3(onSquare, 1.0 - abs(onSquare.x) - abs(onSquare.y));
  float below = max(-direction.z, 0.0);

  direction.xy += vec2(direction.x >= 0.0 ? -below : below, direction.y >= 0.0 ? -below : below);

  return normalize(direction);
}

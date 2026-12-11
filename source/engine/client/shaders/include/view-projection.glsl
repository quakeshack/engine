// The engine's camera convention, for a camera given as uniforms (the frame's or the reflection history's): the 3 × 3
// rotation takes an offset from the camera's origin into view space, where y is the depth along the view, and the
// projection takes (x, z, -y).

/**
 * A world position in a camera's view space.
 * @param position World position.
 * @param origin The camera's origin.
 * @param angles The camera's rotation.
 * @returns The view-space position, y the depth.
 */
vec3 worldToView(vec3 position, vec3 origin, mat3 angles) {
  return angles * (position - origin);
}

/**
 * A view-space position projected.
 * @param viewPosition From worldToView.
 * @param perspective The camera's projection.
 * @returns The clip-space position; w is the view depth.
 */
vec4 viewToClip(vec3 viewPosition, mat4 perspective) {
  return perspective * vec4(viewPosition.xz, -viewPosition.y, 1.0);
}

/**
 * The world position seen at a point of a camera's picture at a view depth, the inverse of worldToView and
 * viewToClip (the rotation is orthonormal, so its inverse is its transpose).
 * @param uv The point in the picture, 0 to 1.
 * @param depth The linear view depth there.
 * @param origin The camera's origin.
 * @param angles The camera's rotation.
 * @param perspective The camera's projection.
 */
vec3 viewDepthToWorld(vec2 uv, float depth, vec3 origin, mat3 angles, mat4 perspective) {
  vec2 ndc = uv * 2.0 - 1.0;
  vec3 viewPosition = vec3(
    (ndc.x + perspective[2][0]) * depth / perspective[0][0],
    depth,
    (ndc.y + perspective[2][1]) * depth / perspective[1][1]
  );

  return origin + transpose(angles) * viewPosition;
}

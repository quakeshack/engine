/** The direction of a texel of a cube face, the inverse of the selection table of the GL ES 3.0 specification. */
vec3 faceDirection(int face, vec2 uv) {
  float sc = uv.x * 2.0 - 1.0;
  float tc = uv.y * 2.0 - 1.0;

  switch (face) {
    case 0: return vec3(1.0, -tc, -sc);
    case 1: return vec3(-1.0, -tc, sc);
    case 2: return vec3(sc, 1.0, tc);
    case 3: return vec3(sc, -1.0, -tc);
    case 4: return vec3(sc, -tc, 1.0);
    default: return vec3(-sc, -tc, -1.0);
  }
}

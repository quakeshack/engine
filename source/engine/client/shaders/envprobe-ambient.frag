#version 300 es
precision highp float;
precision highp samplerCube;

in vec2 vTexCoord;

out vec4 fragColor;

// The scratch cube, whose box-filtered mip chain is read.
uniform samplerCube tSource;
// The mip level with 8 x 8 texels per face.
uniform float uSourceLod;

#include "cube-face.glsl"
#include "scene-readback.glsl"
#include "math-constants.glsl"

const int GRID = 8;

// The six fragments of the 6 x 1 target are the axes +X, -X, +Y, -Y, +Z, -Z. Each sums the picture over the whole sphere,
// weighted by the cosine to its axis (what a white surface facing the axis receives), and divides by pi.
void main(void) {
  int axisIndex = int(gl_FragCoord.x);
  vec3 axis = vec3(float(axisIndex == 0) - float(axisIndex == 1), float(axisIndex == 2) - float(axisIndex == 3), float(axisIndex == 4) - float(axisIndex == 5));
  vec3 sum = vec3(0.0);

  for (int face = 0; face < 6; face++) {
    for (int v = 0; v < GRID; v++) {
      for (int u = 0; u < GRID; u++) {
        vec2 uv = (vec2(float(u), float(v)) + 0.5) / float(GRID);
        vec2 c = uv * 2.0 - 1.0;
        // solid angle of a texel of a face of edge 2 seen from the center: area / distance^3
        float texelSolidAngle = pow(2.0 / float(GRID), 2.0) / pow(1.0 + dot(c, c), 1.5);
        vec3 direction = normalize(faceDirection(face, uv));

        sum += min(textureLod(tSource, direction, uSourceLod).rgb, vec3(HALF_FLOAT_MAX)) * max(dot(direction, axis), 0.0) * texelSolidAngle;
      }
    }
  }

  fragColor = vec4(sum / PI, 1.0);
}

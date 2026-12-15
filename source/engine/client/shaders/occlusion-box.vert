#version 300 es
precision highp float;

// A box of the world drawn for an occlusion query (PlanarOcclusion.ts): the unit cube stretched from its mins to its maxs.
#include "view-projection.glsl"

uniform vec3 uViewOrigin;
uniform mat3 uViewAngles;
uniform mat4 uPerspective;
uniform vec3 uBoxMins;
uniform vec3 uBoxMaxs;

in vec3 aPosition;

void main(void) {
  vec3 worldPosition = mix(uBoxMins, uBoxMaxs, aPosition);

  gl_Position = viewToClip(worldToView(worldPosition, uViewOrigin, uViewAngles), uPerspective);
}

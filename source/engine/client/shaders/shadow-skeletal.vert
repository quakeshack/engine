#version 300 es
precision highp float;
precision highp sampler2D;

uniform mat4 uLightSpaceMatrix;

in vec3 aPosition;
in vec4 aJoints;
in vec4 aJointWeights;

// Index of the first matrix of the caster's pose, one per instance.
in float aPose;

#include "skeletal-pose.glsl"

// Both kinds of shadow map: a point light has no caster bias either, see shadow-point.vert.
void main(void) {
  int pose = int(aPose);
  vec3 localPosition = vec4(aPosition, 1.0) * skinningMatrix(pose, aJoints, aJointWeights);
  vec3 worldPosition = vec4(localPosition, 1.0) * readPoseMatrix(pose);

  gl_Position = uLightSpaceMatrix * vec4(worldPosition, 1.0);
}

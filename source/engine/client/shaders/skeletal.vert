#version 300 es
precision highp float;
precision highp sampler2D;

in vec3 aPosition;
in vec2 aTexCoord;
in vec3 aNormal;
in vec4 aJoints;
in vec4 aJointWeights;

// Index of the first matrix of the entity's pose.
uniform int uPose;

#include "entity-vertex.glsl"
#include "skeletal-pose.glsl"

void main(void) {
  mat3x4 skinning = skinningMatrix(uPose, aJoints, aJointWeights);
  vec3 normal = vec4(aNormal, 0.0) * skinning;
  float normalLength = length(normal);

  // A joint with scale leaves the normal too long or too short. Blended normals that cancel out become +Z.
  normal = mix(vec3(0.0, 0.0, 1.0), normal / max(normalLength, 1e-6), step(1e-6, normalLength));

  emitEntityVertex(vec4(aPosition, 1.0) * skinning, normal, aTexCoord);
}

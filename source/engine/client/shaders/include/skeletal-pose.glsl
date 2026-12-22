// Skinning of the skeletal models in the vertex shader, with the poses SkeletalPoses writes. A pose is a run of 3×4
// matrices, a texel per row: the entity's own matrix (model space to world space), then one skinning matrix per joint.
// A mat3x4 holds the three rows as its columns, so a vec4 is multiplied from the left.

uniform sampler2D tPoses;

// MATRICES_PER_ROW in SkeletalPoses.ts, and its logarithm.
const int POSE_MATRICES_PER_ROW = 512;
const int POSE_ROW_SHIFT = 9;

/**
 * @param index Index of a matrix in the texture.
 * @returns The matrix.
 */
mat3x4 readPoseMatrix(int index) {
  ivec2 texel = ivec2((index & (POSE_MATRICES_PER_ROW - 1)) * 3, index >> POSE_ROW_SHIFT);

  return mat3x4(
    texelFetch(tPoses, texel, 0),
    texelFetch(tPoses, texel + ivec2(1, 0), 0),
    texelFetch(tPoses, texel + ivec2(2, 0), 0)
  );
}

/**
 * The skinning matrix of a vertex: those of its four joints, blended by their weights.
 * @param pose Index of the pose's first matrix.
 * @param joints The vertex's joints.
 * @param weights Their weights, which add up to 1.
 * @returns The matrix, bind pose to model space.
 */
mat3x4 skinningMatrix(int pose, vec4 joints, vec4 weights) {
  ivec4 matrices = ivec4(joints) + pose + 1;

  return readPoseMatrix(matrices.x) * weights.x
       + readPoseMatrix(matrices.y) * weights.y
       + readPoseMatrix(matrices.z) * weights.z
       + readPoseMatrix(matrices.w) * weights.w;
}

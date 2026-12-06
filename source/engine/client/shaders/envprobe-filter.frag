#version 300 es
precision highp float;
precision highp samplerCube;

in vec2 vTexCoord;

out vec4 fragColor;

uniform samplerCube tSource;
// The face of the probe that is drawn, in the order of TEXTURE_CUBE_MAP_POSITIVE_X.
uniform int uFace;
// Perceptual roughness of the level that is drawn, 0 for a plain copy.
uniform float uRoughness;
// Edge of the source in texels.
uniform float uSourceSize;

const int SAMPLE_COUNT = 32;
const float PI = 3.14159265;

#include "cube-face.glsl"

/** The i-th of n points of the Hammersley sequence on the unit square. */
vec2 hammersley(int i, int n) {
  uint bits = uint(i);

  bits = (bits << 16u) | (bits >> 16u);
  bits = ((bits & 0x55555555u) << 1u) | ((bits & 0xAAAAAAAAu) >> 1u);
  bits = ((bits & 0x33333333u) << 2u) | ((bits & 0xCCCCCCCCu) >> 2u);
  bits = ((bits & 0x0F0F0F0Fu) << 4u) | ((bits & 0xF0F0F0F0u) >> 4u);
  bits = ((bits & 0x00FF00FFu) << 8u) | ((bits & 0xFF00FF00u) >> 8u);

  return vec2(float(i) / float(n), float(bits) * 2.3283064365386963e-10);
}

// Prefilters the probe for one roughness: the GGX lobe around the direction of the texel, importance sampled, and each
// sample read from the mip level whose texels are as big as the part of the lobe the sample stands for, which keeps
// 32 samples free of noise. The alpha (the distance from the probe, see envprobe-compose) is filtered the same way, so
// each level holds the lobe's mean distance.
void main(void) {
  vec3 N = normalize(faceDirection(uFace, vTexCoord));

  if (uRoughness <= 0.0) {
    fragColor = textureLod(tSource, N, 0.0);
    return;
  }

  float a = uRoughness * uRoughness;
  float a2 = a * a;
  vec3 up = abs(N.z) < 0.999 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
  vec3 tangent = normalize(cross(up, N));
  vec3 bitangent = cross(N, tangent);
  float texelSolidAngle = 4.0 * PI / (6.0 * uSourceSize * uSourceSize);
  vec4 sum = vec4(0.0);
  float weight = 0.0;

  for (int i = 0; i < SAMPLE_COUNT; i++) {
    vec2 xi = hammersley(i, SAMPLE_COUNT);
    float cosTheta = sqrt((1.0 - xi.y) / (1.0 + (a2 - 1.0) * xi.y));
    float sinTheta = sqrt(max(1.0 - cosTheta * cosTheta, 0.0));
    float phi = 2.0 * PI * xi.x;
    vec3 H = tangent * (sinTheta * cos(phi)) + bitangent * (sinTheta * sin(phi)) + N * cosTheta;
    vec3 L = reflect(-N, H);
    float NdotL = dot(N, L);

    if (NdotL <= 0.0) {
      continue;
    }

    // with N = V the pdf of the sample is D / 4
    float d = cosTheta * cosTheta * (a2 - 1.0) + 1.0;
    float pdf = a2 / (PI * d * d) * 0.25;
    float sampleSolidAngle = 1.0 / (float(SAMPLE_COUNT) * pdf + 0.0001);
    float lod = max(0.5 * log2(sampleSolidAngle / texelSolidAngle) + 1.0, 0.0);

    sum += min(textureLod(tSource, L, lod), vec4(65000.0)) * NdotL;
    weight += NdotL;
  }

  fragColor = sum / max(weight, 0.0001);
}

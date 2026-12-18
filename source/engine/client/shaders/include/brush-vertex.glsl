// The vertex stage of the brush programs (`brush`, `brush-refract`), which draw the same surfaces.
uniform vec3 uOrigin;
uniform mat3 uAngles;
uniform vec3 uViewOrigin;
uniform mat3 uViewAngles;
uniform mat4 uPerspective;
uniform vec4 uLightVec;
uniform vec3 uDynamicLightVec;

uniform bool uPerformDotLighting;
uniform bool uHaveDeluxemap;

// Shadow mapping
uniform mat4 uLightSpaceMatrix;

in vec3 aPosition;
in vec3 aNormal;
in vec4 aTexCoord;
in vec4 aLightStyle;
in vec3 aTangent;
in vec3 aBitangent;

out vec4 vTexCoord;
out float vLightDot;
out float vDynamicLightDot;
out vec3 vNormal;
out vec3 vLightVec;
out vec3 vDynamicLightVec;
out vec3 vTangent;
out vec3 vBitangent;

out vec3 vViewVec;
out vec4 vShadowCoord;
out vec3 vWorldPos;
#include "fog-vertex.glsl"
#include "lightstyle-vertex.glsl"

/**
 * The vertex stage of a brush surface: position, shadow coordinates, lightstyles, light and view vectors, fog.
 */
void emitBrushVertex() {
  // Calculate world position once and reuse
  vec3 worldPos = uAngles * aPosition + uOrigin;
  vWorldPos = worldPos;

  // Calculate view position and set gl_Position
  vec3 position = uViewAngles * (worldPos - uViewOrigin);
  gl_Position = uPerspective * vec4(position.xz, -position.y, 1.0);

  // Shadow coordinates in light space
  vShadowCoord = uLightSpaceMatrix * vec4(worldPos, 1.0);

  // Pass through texture coordinates
  vTexCoord = aTexCoord;
  emitLightstyleBrightness(aLightStyle);

  // Calculate view-related vectors once (shared for both paths)
  vec3 worldToView = worldPos - uViewOrigin;
  // From the surface to the eye, not normalized: the vector is linear in the position, so it interpolates exactly and
  // the fragment normalizes it. Unit vectors interpolated across a large face weigh every corner alike, however far
  // it is: on a floor face 200 units across the view direction came out 2.26° off and bent every reflection.
  vViewVec = -worldToView;

  // Calculate distance once for both lighting and fog
  float distToView = length(worldToView);

  // Transform light vector
  // uLightVec is the point of the surface below the entity (LightSampler.LightPoint): from it to here points up
  vLightVec = normalize(worldPos - uLightVec.xyz);
  // uDynamicLightVec is the position of the strongest dynamic light: the direction points from here to it
  vDynamicLightVec = normalize(uDynamicLightVec - worldPos);

  // Lighting calculations - minimize branching impact
  // Always transform normals (cheaper than branching), fragment shader will use if needed
  vec3 transformedNormal = uAngles * aNormal;
  vNormal = normalize(transformedNormal);
  vTangent = normalize(uAngles * aTangent);
  vBitangent = normalize(uAngles * aBitangent);

  // Compute both lighting paths, select based on uniform
  // This avoids branching at the cost of a few extra ops (which is faster on GPU)
  // Clamp to [0, 1] like the alias shader — negative values would subtract from ambient and black out faces
  float staticLightDot = max(0.0, dot(transformedNormal, vLightVec));
  vDynamicLightDot = max(0.0, dot(transformedNormal, vDynamicLightVec));

  // Keep non-PBR brush lighting unmodified while allowing PBR surfaces to source
  // their static direction from the deluxemap in the fragment shader.
  vLightDot = mix(staticLightDot, 0.0, float(uPerformDotLighting));

  vFog = computeFog(distToView);
}

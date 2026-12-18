#version 300 es
precision highp float;
precision highp sampler2D;

#include "depth.glsl"
#include "scene-readback.glsl"

in vec2 vTexCoord;

out vec4 fragColor;

uniform sampler2D tColor;
uniform sampler2D tEmissive;
uniform sampler2D tDepth;
// r_envprobe_emissive: glowing surfaces count this many times more in the probe than in the lit scene.
uniform float uEmissiveScale;

// The distance a texel of the sky is given: infinitely far, as far as half floats go.
const float PROBE_DISTANCE_INFINITE = HALF_FLOAT_MAX;

// Joins the outputs of a probe face into the one image the probe keeps: what the surface looks like lit, plus its
// glow again, so a lamp reflects brighter than the wall next to it, and in alpha how far from the probe that surface is
// along the texel's ray (the faces are 90 degrees wide, so the ray through the texel is (xy * 2 - 1, 1) in face space and
// the view depth scales by its length), PROBE_DISTANCE_INFINITE where nothing was drawn or only the sky: the scene
// leaves a negative alpha there (R.RenderProbeScene). The sky's surfaces have a depth, which hides the world behind
// them, but the sky they show is infinitely far.
void main(void) {
  vec4 color = texture(tColor, vTexCoord);
  vec3 emissive = texture(tEmissive, vTexCoord).rgb;

  float depth = texture(tDepth, vTexCoord).r;
  vec2 ray = vTexCoord * 2.0 - 1.0;
  float distanceFromProbe = color.a < 0.0
    ? PROBE_DISTANCE_INFINITE
    : min(abs(linearizeDepth(depth)) * length(vec3(ray, 1.0)), PROBE_DISTANCE_INFINITE);

  fragColor = vec4(withGlow(color.rgb, emissive, uEmissiveScale), distanceFromProbe);
}

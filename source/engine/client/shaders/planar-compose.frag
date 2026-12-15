#version 300 es
precision highp float;
precision highp sampler2D;

in vec2 vTexCoord;

out vec4 fragColor;

uniform sampler2D tColor;
uniform sampler2D tEmissive;
uniform sampler2D tDepth;
// r_envprobe_emissive: glowing surfaces count this many times more in a reflection than in the lit scene.
uniform float uEmissiveScale;

// Joins the outputs of a mirrored view (PlanarReflections.ts) into the picture a liquid reflects, in the units a
// probe sample has (envprobe-compose.frag): what a surface looks like lit, plus its glow again. In alpha 1 where
// something was drawn and 0 where the depth stayed cleared (the void; the sky writes the depth of its surfaces), so
// the liquid takes its probe there. The color is premultiplied by it: the mip levels the blur reads average only what
// was drawn (planar-reflection.glsl).
void main(void) {
  vec3 color = texture(tColor, vTexCoord).rgb;
  vec3 emissive = texture(tEmissive, vTexCoord).rgb;
  float drawn = 1.0 - step(1.0, texture(tDepth, vTexCoord).r);

  fragColor = vec4(min(color + emissive * uEmissiveScale, vec3(65000.0)) * drawn, drawn);
}

#version 300 es
precision highp float;
precision highp sampler2D;

in vec2 vTexCoord;

out vec4 fragColor;

uniform sampler2D tColor;
uniform sampler2D tEmissive;
// r_envprobe_emissive: glowing surfaces count this many times more in the probe than in the lit scene.
uniform float uEmissiveScale;

// Joins the two outputs of a probe face into the one image the probe keeps: what the surface looks like lit, plus its
// glow again, so a lamp reflects brighter than the wall next to it.
void main(void) {
  vec4 color = texture(tColor, vTexCoord);
  vec3 emissive = texture(tEmissive, vTexCoord).rgb;

  fragColor = vec4(min(color.rgb + emissive * uEmissiveScale, vec3(65000.0)), 1.0);
}

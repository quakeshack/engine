#version 300 es
precision highp float;
precision highp sampler2D;

out vec4 fragColor;

uniform sampler2D tDiffuse;
uniform sampler2D tLuminance;
// What the lit programs add to the luminance layer: 1 for an entity with EF_FULLBRIGHT or EF_MUZZLEFLASH, else 0.
uniform float uLuminanceBias;

// Draws a texture the way the lit programs write it to their emissive output, into a 32 x 32 target, so that the
// average of the target is how much the texture glows. The target is 8 bits, which is plenty for an average.
void main(void) {
  vec2 uv = gl_FragCoord.xy / 32.0;

  fragColor = vec4(texture(tDiffuse, uv).rgb * clamp(texture(tLuminance, uv).rgb + vec3(uLuminanceBias), 0.0, 1.0), 1.0);
}

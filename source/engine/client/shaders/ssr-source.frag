#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

// Screen-space reflections, the picture of this frame that liquids and glass reflect (ScreenSpaceReflections.ts): the
// small view with the composite applied, at half its size, in the units of the probes (gamma and fog taken out, glow
// added again), mipmapped afterwards for the cone of a wavy or rough reflection (ssr.glsl). In alpha how far a texel can
// be trusted: the share of its four texels of the small view that something drew and that fog does not hide; the color
// is premultiplied by it, so the levels above average only what can be trusted.
//
// The four are averaged weighted by 1 / (1 + luminance) (Karis, "High Quality Temporal Supersampling", 2014): a
// plain average lets one glowing or highlighted pixel own the whole texel and every level above it, and the reflection
// of such a speck blinks as it comes and goes with each sub-pixel move of the camera.

out vec4 fragColor;

// The small view.
uniform sampler2D tColor;
uniform sampler2D tEmissive;
// The fog factor of each texel, in alpha; 0 where nothing was drawn, as if all of it were fog.
uniform sampler2D tSurface;
// What the screen's reflections change in it (ssr-composite.frag): what to add, and in alpha what to keep.
uniform sampler2D tComposite;
// r_envprobe_emissive: glowing surfaces count this many times more in a reflection than in the lit scene, as in a probe.
uniform float uEmissiveScale;
#include "scene-radiance.glsl"
#include "luminance.glsl"

void main(void) {
  ivec2 last = textureSize(tColor, 0) - 1;
  ivec2 corner = ivec2(gl_FragCoord.xy) * 2;
  vec3 sum = vec3(0.0);
  float weightSum = 0.0;
  float trustSum = 0.0;

  for (int i = 0; i < 4; i++) {
    // the last column and row of an odd size count twice
    ivec2 texel = min(corner + ivec2(i & 1, i >> 1), last);
    float fog = texelFetch(tSurface, texel, 0).a;
    vec4 change = texelFetch(tComposite, texel, 0);
    vec3 display = texelFetch(tColor, texel, 0).rgb * change.a + change.rgb;
    vec3 lit = sceneRadiance(display, texelFetch(tEmissive, texel, 0).rgb, fog, uEmissiveScale);
    float trust = smoothstep(DISPLAY_COLOR_MIN_FOG, 2.0 * DISPLAY_COLOR_MIN_FOG, fog);
    float weight = trust / (1.0 + dot(lit, LUMINANCE_WEIGHTS));

    sum += lit * weight;
    weightSum += weight;
    trustSum += trust;
  }

  float trust = trustSum * 0.25;

  fragColor = vec4(sum / max(weightSum, 1e-6) * trust, trust);
}

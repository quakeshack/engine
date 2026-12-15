#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

// Screen-space reflections, the picture of this frame that liquids and glass reflect (ScreenSpaceReflections.ts): the
// opaque scene after the screen pass, halved, in the units of the probes (gamma and fog taken out, glow added again),
// mipmapped afterwards for the cone of a wavy or rough reflection (ssr.glsl). In alpha how far a texel can be trusted:
// the share of its four pixels a ray can hit (not the view model, not the void) and that fog does not hide; the color
// is premultiplied by it, so the levels above average only what can be trusted.
//
// The four pixels are averaged weighted by 1 / (1 + luminance) (Karis, "Real Shading in Unreal Engine 4", 2013): a
// plain average lets one glowing or highlighted pixel own the whole texel and every level above it, and the reflection
// of such a speck blinks as it comes and goes with each sub-pixel move of the camera.

out vec4 fragColor;

// The scene's color, resolved after the opaque pass; without MSAA the screen pass has written its composite into it.
uniform sampler2D tColor;
// The screen pass's composite: the new color, alpha 1 where it changed a pixel. Read only under MSAA.
uniform sampler2D tComposite;
// 1 when tColor holds the composite already (the scene is not multisampled), 0 when tColor is the resolve before it.
uniform int uCompositeInColor;
uniform sampler2D tEmissive;
// The fog factor of each pixel, in alpha.
uniform sampler2D tSurface;
uniform sampler2D tDepth;
// r_envprobe_emissive: glowing surfaces count this many times more in a reflection than in the lit scene, as in a probe.
uniform float uEmissiveScale;
#include "display-color.glsl"
#include "luminance.glsl"

// The view model is drawn at gl.depthRange(0.0, 0.3); no ray hits it (the depth pyramid holds it as far).
const float VIEW_MODEL_DEPTH_FAR = 0.3;

void main(void) {
  ivec2 corner = ivec2(gl_FragCoord.xy) * 2;
  ivec2 last = textureSize(tColor, 0) - 1;
  vec3 sum = vec3(0.0);
  float weightSum = 0.0;
  float trustSum = 0.0;

  for (int i = 0; i < 4; i++) {
    ivec2 texel = min(corner + ivec2(i & 1, i >> 1), last);
    float depth = texelFetch(tDepth, texel, 0).r;
    float fog = texelFetch(tSurface, texel, 0).a;
    vec3 display = texelFetch(tColor, texel, 0).rgb;

    // one value per draw: the whole pass takes the same side
    if (uCompositeInColor == 0) {
      vec4 composite = texelFetch(tComposite, texel, 0);

      display = mix(display, composite.rgb, composite.a);
    }

    vec3 lit = min(displayToLit(display, fog) + displayToLit(texelFetch(tEmissive, texel, 0).rgb, fog) * uEmissiveScale, vec3(65000.0));
    // what nothing drew (the far plane) keeps an earlier frame's fog factor, and the view model is never hit
    float drawn = step(VIEW_MODEL_DEPTH_FAR, depth) * (1.0 - step(1.0, depth));
    float trust = drawn * smoothstep(DISPLAY_COLOR_MIN_FOG, 2.0 * DISPLAY_COLOR_MIN_FOG, fog);
    float weight = trust / (1.0 + dot(lit, LUMINANCE_WEIGHTS));

    sum += lit * weight;
    weightSum += weight;
    trustSum += trust;
  }

  float trust = trustSum * 0.25;

  fragColor = vec4(sum / max(weightSum, 1e-6) * trust, trust);
}

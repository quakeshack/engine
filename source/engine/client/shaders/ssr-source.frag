#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

// Screen-space reflections, the picture of this frame that liquids and glass reflect (ScreenSpaceReflections.ts): the
// opaque scene after the screen pass, at half its size or less (r_ssr_rows), in the units of the probes (gamma and fog taken out, glow added again),
// mipmapped afterwards for the cone of a wavy or rough reflection (ssr.glsl). In alpha how far a texel can be trusted:
// the share of its pixels a ray can hit (not the view model, not the void) and that fog does not hide; the color
// is premultiplied by it, so the levels above average only what can be trusted.
//
// Four reads spread over the block a texel covers, each filtered between its pixels: at half resolution they are the four
// pixels of the block, at a coarser one each stands for the pixels around it. A fixed number, because a loop whose length
// depends on the sizes took over four times as long for as many reads (Radeon 890M, 2026-12-27).
// They are averaged weighted by 1 / (1 + luminance) (Karis, "High Quality Temporal Supersampling", 2014): a
// plain average lets one glowing or highlighted pixel own the whole texel and every level above it, and the reflection
// of such a speck blinks as it comes and goes with each sub-pixel move of the camera.

out vec4 fragColor;

// The scene's color, resolved after the opaque pass; without MSAA the screen pass has written its composite into it.
uniform sampler2D tColor;
// The screen pass's composite: the new color times alpha, alpha 1 where it changed a pixel. Read only under MSAA.
uniform sampler2D tComposite;
// 1 when tColor holds the composite already (the scene is not multisampled), 0 when tColor is the resolve before it.
uniform int uCompositeInColor;
uniform sampler2D tEmissive;
// The fog factor of each pixel, in alpha.
uniform sampler2D tSurface;
uniform sampler2D tDepth;
// r_envprobe_emissive: glowing surfaces count this many times more in a reflection than in the lit scene, as in a probe.
uniform float uEmissiveScale;
// The size of the target, half the scene's or less.
uniform ivec2 uTargetSize;
#include "scene-radiance.glsl"
#include "luminance.glsl"

void main(void) {
  vec2 sceneSize = vec2(textureSize(tColor, 0));
  // the pixels a texel covers along each axis, 2 at half resolution
  vec2 blockSize = sceneSize / vec2(uTargetSize);
  vec3 sum = vec3(0.0);
  float weightSum = 0.0;
  float trustSum = 0.0;

  for (int i = 0; i < 4; i++) {
    vec2 pixel = (floor(gl_FragCoord.xy) + 0.25 + 0.5 * vec2(ivec2(i & 1, i >> 1))) * blockSize;
    vec2 uv = pixel / sceneSize;
    float depth = textureLod(tDepth, uv, 0.0).r;
    float fog = textureLod(tSurface, uv, 0.0).a;
    vec3 display = textureLod(tColor, uv, 0.0).rgb;

    // one value per draw: the whole pass takes the same side
    if (uCompositeInColor == 0) {
      vec4 composite = textureLod(tComposite, uv, 0.0);

      display = display * (1.0 - composite.a) + composite.rgb;
    }

    vec3 lit = sceneRadiance(display, textureLod(tEmissive, uv, 0.0).rgb, fog, uEmissiveScale);
    // what nothing drew (the far plane) keeps an earlier frame's fog factor, and the view model is never hit (the depth
    // pyramid holds it as far)
    float drawn = sceneDrawn(depth);
    float trust = drawn * smoothstep(DISPLAY_COLOR_MIN_FOG, 2.0 * DISPLAY_COLOR_MIN_FOG, fog);
    float weight = trust / (1.0 + dot(lit, LUMINANCE_WEIGHTS));

    sum += lit * weight;
    weightSum += weight;
    trustSum += trust;
  }

  float trust = trustSum * 0.25;

  fragColor = vec4(sum / max(weightSum, 1e-6) * trust, trust);
}

#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

// Screen-space reflections, the last step (ScreenSpaceReflections.ts): copies the composite into the scene's color
// where it changed a pixel. Into the multisampled scene as well: every sample of a pixel gets the resolved pixel's new
// color, which resolves to the same picture as compositing the resolved scene, and what is drawn after it keeps its
// own samples.

out vec4 fragColor;

// The composite: the new color, alpha 1 where it changed.
uniform sampler2D tComposite;

void main(void) {
  vec4 composite = texelFetch(tComposite, ivec2(gl_FragCoord.xy), 0);

  if (composite.a <= 0.0) {
    discard;
  }

  fragColor = vec4(composite.rgb, 1.0);
}

// What the passes that read a rendered scene back agree on: which depths hold the world, and how much light a
// half-float target keeps.

// The view model is drawn at gl.depthRange(0.0, 0.3) (R.ts): nothing a ray through the world meets.
const float VIEW_MODEL_DEPTH_FAR = 0.3;
// Light is clamped to this in a half-float target: its largest value is 65504, and more is infinite.
const float HALF_FLOAT_MAX = 65000.0;

/**
 * Whether the scene drew the world at a depth: not the view model, and not the far plane, where nothing was drawn (the
 * outputs are not cleared, the void keeps an earlier frame's).
 * @param depth Window depth.
 * @returns 1 for the world, 0 else.
 */
float sceneDrawn(float depth) {
  return step(VIEW_MODEL_DEPTH_FAR, depth) * (1.0 - step(1.0, depth));
}

/**
 * Lit light with the glow added again, as probes, planar pictures and screen reflections hold it: a lamp reflects
 * brighter than the wall next to it.
 * @param lit The lit color, without gamma and fog.
 * @param emissive The glow of the same pixel.
 * @param emissiveScale How many times more the glow counts (r_envprobe_emissive).
 * @returns The light, clamped to what a half-float target keeps.
 */
vec3 withGlow(vec3 lit, vec3 emissive, float emissiveScale) {
  return min(lit + emissive * emissiveScale, vec3(HALF_FLOAT_MAX));
}

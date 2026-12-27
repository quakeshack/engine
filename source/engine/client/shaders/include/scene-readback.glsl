// What the passes that read a rendered scene back agree on: how its glow is added again, and how much light a half-float
// target keeps.

// Light is clamped to this in a half-float target: its largest value is 65504, and more is infinite.
const float HALF_FLOAT_MAX = 65000.0;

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

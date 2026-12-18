// The scene's color as the opaque pass leaves it is display color: lit color with gamma applied, then fog mixed in.
// Passes that work on the light itself (what a reflection shows, what replaces it) take the gamma and the fog out and
// put them back. The fog factor is the one the pass wrote for the pixel (reflection-outputs.glsl, 1 without fog).

uniform float uGamma;
uniform vec3 uFogColor;

// Below this fog factor a pixel is all but fog: taking the fog out would multiply the rounding of 8 bits into noise.
const float DISPLAY_COLOR_MIN_FOG = 0.02;

/**
 * Lit color from display color.
 * @param color The display color.
 * @param fog The pixel's fog factor, 1 without fog.
 * @returns The lit color, before gamma and fog.
 */
vec3 displayToLit(vec3 color, float fog) {
  vec3 unfogged = (color - (1.0 - fog) * uFogColor) / max(fog, DISPLAY_COLOR_MIN_FOG);

  return pow(max(unfogged, vec3(0.0)), vec3(1.0 / uGamma));
}

/**
 * Display color from lit color, the inverse of displayToLit.
 * @param lit The lit color.
 * @param fog The pixel's fog factor, 1 without fog.
 * @returns The display color.
 */
vec3 litToDisplay(vec3 lit, float fog) {
  return mix(uFogColor, pow(max(lit, vec3(0.0)), vec3(uGamma)), fog);
}

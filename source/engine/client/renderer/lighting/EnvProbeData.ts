/**
 * Texels in a probe's row of the data texture: 0 the origin and the last mip level, 1 the box's minimum corner and the
 * light at the probe, 2 the box's maximum corner, 3 to 8 the six colors of the ambient cube. The box is both the
 * projection box and where the probe's influence is 1; the blend distance outside it is one value for every probe, a
 * uniform (`EnvProbes.bind`). `envprobe.glsl` reads them by these numbers, `EnvProbeAtlas.writeRow` writes them.
 */
export const PROBE_DATA_TEXELS = 9;

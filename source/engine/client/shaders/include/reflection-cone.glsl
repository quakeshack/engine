// How wide the cone of a rough reflection is: the radius it averages over, per unit of travel at roughness 1. The
// forward march reads the screen's picture at this cone (ssr.glsl), and the mirrored picture under it is read at the
// same one (planar-reflection.glsl), so both blur alike and there is no seam where the march fades.
const float REFLECTION_CONE_SPREAD = 0.5;

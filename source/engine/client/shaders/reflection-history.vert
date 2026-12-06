#version 300 es
precision highp float;

out vec2 vTexCoord;

// A triangle that covers the target, from the vertex index alone: the pass has no vertex buffer.
void main(void) {
  vec2 corner = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));

  vTexCoord = corner;
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}

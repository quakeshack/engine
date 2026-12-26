import { MeshModel } from '../../source/engine/common/model/MeshModel.ts';
import Vector from '../../source/shared/Vector.ts';

type Point = readonly [number, number, number];

/** Four corners, counterclockwise as seen from the side that is solid. */
export type Quad = readonly [Point, Point, Point, Point];

/**
 * Builds a mesh model out of quads, two triangles each.
 * @returns The model, with the bounds of its corners.
 */
export function createQuadMeshModel(name: string, quads: readonly Quad[]): MeshModel {
  const model = new MeshModel(name);
  const corners = quads.flat();

  model.vertices = new Float32Array(corners.flat());
  model.indices = new Uint16Array(quads.flatMap((_quad, index) => [0, 1, 2, 0, 2, 3].map((corner) => index * 4 + corner)));
  model.numVertices = corners.length;
  model.numTriangles = quads.length * 2;
  model.mins = new Vector(...[0, 1, 2].map((axis) => Math.min(...corners.map((corner) => corner[axis]))) as [number, number, number]);
  model.maxs = new Vector(...[0, 1, 2].map((axis) => Math.max(...corners.map((corner) => corner[axis]))) as [number, number, number]);

  return model;
}

/**
 * The six sides of a box, facing outwards.
 * @returns The quads, for `createQuadMeshModel`.
 */
export function boxQuads([x0, y0, z0]: Point, [x1, y1, z1]: Point): Quad[] {
  return [
    [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]],
    [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]],
    [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]],
    [[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]],
    [[x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]],
    [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]],
  ];
}

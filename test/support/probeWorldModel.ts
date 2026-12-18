import { content } from '../../source/shared/Defs.ts';
import Vector from '../../source/shared/Vector.ts';
import { Face } from '../../source/engine/common/model/BaseModel.ts';
import type { BrushModel } from '../../source/engine/common/model/BSP.ts';
import type { EnvProbeCollision } from '../../source/engine/client/renderer/lighting/BrushEnvProbeWorld.ts';
import { createTreeModel } from './bspTree.ts';

/** Collision of a world that is open everywhere. */
export const OPEN_COLLISION: EnvProbeCollision = {
  pointContents: () => content.CONTENT_EMPTY,
  traceStaticWorldLine: () => ({ fraction: 1 }),
};

/**
 * A world of rock (leaf 0) and one open leaf (leaf 1) in front of the plane x = 0, with a square face in the floor and the
 * given entity lump.
 * @param entities The entity lump.
 * @returns The world.
 */
export function createProbeWorldModel(entities: string): BrushModel {
  const model = createTreeModel(
    [{ normal: [1, 0, 0], dist: 0, type: 0 }],
    [{ planeNum: 0, children: [~1, ~0] }],
    [{ contents: content.CONTENT_SOLID }, { contents: content.CONTENT_EMPTY, cluster: 0, firstMarkSurface: 0, numMarkSurfaces: 1 }],
  );
  const face = new Face();

  face.firstedge = 0;
  face.numedges = 4;
  face.styles = [3, 255, 255, 255];
  face.normal = new Vector(0, 0, 1);

  Object.assign(model, {
    entities,
    mins: new Vector(0, 0, 0),
    maxs: new Vector(256, 256, 128),
    vertexes: [new Vector(0, 0, 0), new Vector(100, 0, 0), new Vector(100, 100, 0), new Vector(0, 100, 0)],
    // Edge 0 is never used: a surfedge of 0 would be ambiguous. Edge 3 is walked backwards to test the sign.
    edges: [[0, 0], [0, 1], [1, 2], [3, 2], [3, 0]],
    surfedges: [1, 2, -3, 4],
    faces: [face],
    marksurfaces: [0],
    worldspawnInfo: {},
    numclusters: 1,
    clusterPvsOffsets: [0],
  });
  model.leafTable.bounds.set([0, 0, 0, 256, 256, 128], 6);

  return model;
}

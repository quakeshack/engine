import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';

import { content } from '../../source/shared/Defs.ts';
import Vector from '../../source/shared/Vector.ts';
import { Face } from '../../source/engine/common/model/BaseModel.ts';
import type { BrushModel, WorldSurfaceBatch } from '../../source/engine/common/model/BSP.ts';
import { WorldRenderState } from '../../source/engine/common/model/WorldRenderState.ts';
import EnvProbes, { BrushEnvProbeWorld, type EnvProbeCollision } from '../../source/engine/client/renderer/lighting/EnvProbes.ts';
import rendererCvars from '../../source/engine/client/renderer/resources/RendererCvars.ts';
import { patchMembers } from '../support/clientState.ts';
import { createCvarStub } from '../support/cvarStub.ts';
import { createTreeModel } from '../support/bspTree.ts';

/** Collision of a world that is open everywhere. */
const OPEN_COLLISION: EnvProbeCollision = {
  pointContents: () => content.CONTENT_EMPTY,
  traceStaticWorldLine: () => ({ fraction: 1 }),
};

/**
 * A world of rock (leaf 0) and one open leaf (leaf 1) in front of the plane x = 0, with a square face in the floor and the
 * given entity lump.
 * @param entities The entity lump.
 * @returns The world.
 */
function createWorld(entities: string): BrushModel {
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

void describe('BrushEnvProbeWorld', () => {
  void test('reads the center of a face from the first corner of each of its edges, whichever way the edge is walked', () => {
    const world = new BrushEnvProbeWorld(createWorld(''), OPEN_COLLISION);
    const [face] = [...world.leafFaces(1)];

    assert.deepEqual([...face.center], [50, 50, 0]);
    assert.deepEqual([...face.styles], [3, 255, 255, 255]);
  });
});

void describe('EnvProbes', () => {
  let restores: Array<() => void> = [];

  beforeEach(() => {
    restores = [
      patchMembers(rendererCvars, {
        envProbe: createCvarStub(1),
        envProbeMax: createCvarStub(8),
        envProbeSpacing: createCvarStub(128),
      }),
    ];
  });

  afterEach(() => {
    EnvProbes.Clear();

    for (const restore of restores.reverse()) {
      restore();
    }
  });

  void test('uses only the env_cubemap entities when a map has some, with their styles and the leaf they are in', () => {
    const lump = '{ "classname" "worldspawn" } { "classname" "env_cubemap" "origin" "64 64 64" }';

    EnvProbes.NewMap(createWorld(lump), OPEN_COLLISION);

    assert.equal(EnvProbes.probes.length, 1);

    const [probe] = EnvProbes.probes;

    assert.ok(probe.fromEntity);
    assert.equal(probe.leaf, 1);
    assert.deepEqual([...probe.origin], [64, 64, 64]);
    assert.ok((probe.styleMask[0] & (1 << 3)) !== 0, 'style 3 of the face is missing from the mask');
    assert.equal(probe.baked, false);
    assert.equal(EnvProbes.probeOfLeaf(1), 0);
    assert.equal(EnvProbes.probeOfLeaf(0), -1, 'the rock took a probe');
  });

  void test('places probes by itself when the map has none, and the worldspawn spacing wins over the cvar', () => {
    EnvProbes.NewMap(createWorld('{ "classname" "worldspawn" }'), OPEN_COLLISION);
    const fine = EnvProbes.probes.length;

    EnvProbes.NewMap(createWorld('{ "classname" "worldspawn" }'), OPEN_COLLISION);
    assert.equal(EnvProbes.probes.length, fine, 'the same map got other probes');

    const wide = createWorld('{ "classname" "worldspawn" }');

    wide.worldspawnInfo._qs_envprobe_spacing = '1024';
    EnvProbes.NewMap(wide, OPEN_COLLISION);

    assert.ok(EnvProbes.probes.length < fine, `${EnvProbes.probes.length} probes at 1024, ${fine} at 128`);
    assert.ok(EnvProbes.probes.every((probe) => !probe.fromEntity));
  });

  void test('places nothing with r_envprobe 0', () => {
    restores.push(patchMembers(rendererCvars, { envProbe: createCvarStub(0) }));

    EnvProbes.NewMap(createWorld('{ "classname" "env_cubemap" "origin" "64 64 64" }'), OPEN_COLLISION);

    assert.equal(EnvProbes.probes.length, 0);
    assert.equal(EnvProbes.probeOfLeaf(0), -1);
  });

  void test('takes the probe of the lowest leaf for a batch that two leafs list', () => {
    const world = createWorld('{ "classname" "env_cubemap" "origin" "64 64 64" }');
    const batch = { texture: 0 } as unknown as WorldSurfaceBatch;

    WorldRenderState.of(world).transparentBatches[1].push(batch);
    EnvProbes.NewMap(world, OPEN_COLLISION);

    assert.equal(EnvProbes.probeOfBatch(batch), 0);
    assert.equal(EnvProbes.probeOfBatch({ texture: 9 } as unknown as WorldSurfaceBatch), -1);
  });

  void test('forgets everything on Clear', () => {
    EnvProbes.NewMap(createWorld('{ "classname" "env_cubemap" "origin" "64 64 64" }'), OPEN_COLLISION);
    EnvProbes.Clear();

    assert.equal(EnvProbes.probes.length, 0);
    assert.equal(EnvProbes.probeOfLeaf(0), -1);
  });
});

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, mock, test } from 'node:test';

import { content } from '../../source/shared/Defs.ts';
import Vector from '../../source/shared/Vector.ts';
import { Face } from '../../source/engine/common/model/BaseModel.ts';
import type { ClientEdict } from '../../source/engine/client/ClientEntities.ts';
import type { BrushModel, WorldSurfaceBatch } from '../../source/engine/common/model/BSP.ts';
import { WorldRenderState } from '../../source/engine/common/model/WorldRenderState.ts';
import EnvProbes, { BrushEnvProbeWorld, type EnvProbeCollision } from '../../source/engine/client/renderer/lighting/EnvProbes.ts';
import GL, { type GLCubeTexture, type GLProgramInfo } from '../../source/engine/client/GL.ts';
import { eventBus } from '../../source/engine/common/EventBus.ts';
import { GlintSources } from '../../source/engine/client/renderer/lighting/GlintSources.ts';
import EnvProbeBaker from '../../source/engine/client/renderer/lighting/EnvProbeBaker.ts';
import DefaultTextures from '../../source/engine/client/renderer/resources/DefaultTextures.ts';
import { publishGlReady } from '../support/glEvents.ts';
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

void describe('EnvProbes.bind', () => {
  const previousContext = GL.gl;
  let calls: string[] = [];
  let restores: Array<() => void> = [];
  let floatTargets = true;

  /**
   * @param name What the cube is called in the calls.
   * @returns A stand-in for a cube texture.
   */
  function fakeCube(name: string): GLCubeTexture {
    return { bind: (unit: number) => { calls.push(`bind ${name} ${unit}`); }, free: () => {} } as unknown as GLCubeTexture;
  }

  const program = {
    tEnvProbe: 15,
    tEnvProbeB: 16,
    uProbeOrigin: 'origin',
    uProbeOriginB: 'originB',
    uProbeBoxMinsB: 'minsB',
    uProbeBoxMaxsB: 'maxsB',
    uProbeMaxLodB: 'lodB',
    uProbeLight: 'light',
    uProbeLightB: 'lightB',
    uEnvProbeBlend: 'blend',
    uEnvProbeOcclusion: 'occlusion',
    uEnvProbeAmbient: 'ambientScale',
    uEnvProbeParallax: 'parallax',
    'uProbeAmbient[0]': 'ambient',
    'uProbeAmbientB[0]': 'ambientB',
    uProbeBoxMins: 'mins',
    uProbeBoxMaxs: 'maxs',
    uProbeMaxLod: 'lod',
    uEnvProbeStrength: 'strength',
    uEnvProbeDebug: 'debug',
  } as unknown as GLProgramInfo;

  /**
   * @param index Index the probe will have.
   * @param baked Whether it has a cube map.
   */
  function addProbe(index: number, baked: boolean): void {
    EnvProbes.probes.push({
      origin: new Vector(10 * index, 0, 0),
      leaf: 1,
      boxMins: new Vector(-1, -2, -3),
      boxMaxs: new Vector(4, 5, 6),
      styleMask: new Uint32Array(2),
      fromEntity: true,
      texture: baked ? fakeCube(`probe${index}`) : null,
      maxLod: 4,
      light: 0.5 + index,
      baked,
      ambient: new Float32Array(18).fill(index + 1),
    });
  }

  beforeEach(() => {
    calls = [];
    floatTargets = true;
    GL.gl = {
      uniform1f: (location: string, value: number) => { calls.push(`${location} ${value}`); },
      uniform1i: (location: string, value: number) => { calls.push(`${location} ${value}`); },
      uniform3fv: (location: string, value: Float32Array) => { calls.push(`${location} ${[...value]}`); },
      uniform4f: (location: string, ...value: number[]) => { calls.push(`${location} ${value}`); },
      getExtension: () => (floatTargets ? {} : null),
    } as unknown as WebGL2RenderingContext;
    publishGlReady();
    restores = [
      patchMembers(DefaultTextures, { blackCube: fakeCube('black') }),
      patchMembers(rendererCvars, { envProbe: createCvarStub(1), envProbeStrength: createCvarStub(0.5), envProbeDebug: createCvarStub(0), envProbeBlend: createCvarStub(0.15), envProbeOcclusion: createCvarStub(1), envProbeAmbient: createCvarStub(1), envProbeParallax: createCvarStub(1) }),
    ];
    EnvProbes.Clear();
    addProbe(0, true);
    addProbe(1, true);
    addProbe(2, false);
  });

  afterEach(() => {
    EnvProbes.Clear();

    for (const restore of restores.reverse()) {
      restore();
    }

    eventBus.publish('gl.shutdown');
    GL.gl = previousContext;
  });

  void test('gives a baked probe its cube map, origin with its index plus one, box and mip range', () => {
    EnvProbes.bind(program, 1);

    assert.deepEqual(calls, [
      'bind probe1 15',
      'bind black 16',
      'origin 10,0,0,2',
      'mins -1,-2,-3',
      'maxs 4,5,6',
      'lod 4',
      'light 1.5',
      'strength 0.5',
      'debug 0',
      'blend 0.15',
      'occlusion 1',
      'ambientScale 1',
      'parallax 1',
      `ambient ${new Array(18).fill(2)}`,
      'originB 0,0,0,0',
      `ambientB ${new Array(18).fill(0)}`,
    ]);
  });

  void test('gives a pair both cube maps on their units and both origins, boxes, mip ranges and lights', () => {
    EnvProbes.bind(program, 0, 1);

    assert.ok(calls.includes('bind probe0 15'));
    assert.ok(calls.includes('bind probe1 16'));
    assert.ok(calls.includes('origin 0,0,0,1'));
    assert.ok(calls.includes('originB 10,0,0,2'));
    assert.ok(calls.includes('lodB 4'));
    assert.ok(calls.includes('light 0.5'));
    assert.ok(calls.includes('lightB 1.5'));
  });

  void test('uploads the ambient cube of each probe, 18 floats, and zeros for no secondary', () => {
    EnvProbes.bind(program, 0, 1);

    assert.ok(calls.includes(`ambient ${new Array(18).fill(1)}`));
    assert.ok(calls.includes(`ambientB ${new Array(18).fill(2)}`));

    // the trap: a probe whose cube is not measured yet (zeros) must overwrite the cube of the probe before it
    EnvProbes.probes[2].texture = fakeCube('probe2');
    EnvProbes.probes[2].ambient.fill(0);
    calls.length = 0;
    EnvProbes.bind(program, 2);

    assert.ok(calls.includes(`ambient ${new Array(18).fill(0)}`));
    assert.ok(calls.includes(`ambientB ${new Array(18).fill(0)}`));
  });

  void test('shows a measurement that lands later after resetBinds, and clamps r_envprobe_ambient to 0..1', () => {
    restores.push(patchMembers(rendererCvars, { envProbeAmbient: createCvarStub(3) }));
    EnvProbes.probes[0].ambient.fill(0);
    EnvProbes.bind(program, 0);
    EnvProbes.probes[0].ambient[0] = 0.75;
    EnvProbes.resetBinds();
    calls.length = 0;
    EnvProbes.bind(program, 0);

    assert.ok(calls.includes('ambientScale 1'));
    assert.ok(calls.some((call) => call.startsWith('ambient 0.75,0,')));
  });

  void test('turns parallax correction on with the cvar and HDR probes, off with the cvar at 0 and for LDR probes', () => {
    EnvProbes.bind(program, 0);
    assert.ok(calls.includes('parallax 1'));

    restores.push(patchMembers(rendererCvars, { envProbeParallax: createCvarStub(0) }));
    EnvProbes.resetBinds();
    calls.length = 0;
    EnvProbes.bind(program, 0);
    assert.ok(calls.includes('parallax 0'));
  });

  void test('has no parallax correction for LDR probes, whose alpha holds no distance', () => {
    floatTargets = false;
    publishGlReady();
    EnvProbes.bind(program, 0);

    assert.ok(calls.includes('parallax 0'));
  });

  void test('writes nothing for a repeated bind, parallax included', () => {
    EnvProbes.bind(program, 0);
    calls.length = 0;
    EnvProbes.bind(program, 0);

    assert.ok(!calls.some((call) => call.startsWith('parallax')));
  });

  void test('clamps the blend band to 0..0.5 and the occlusion to 0..1', () => {
    restores.push(patchMembers(rendererCvars, { envProbeBlend: createCvarStub(7), envProbeOcclusion: createCvarStub(-2) }));
    EnvProbes.bind(program, 0, 1);

    assert.ok(calls.includes('blend 0.5'));
    assert.ok(calls.includes('occlusion 0'));
  });

  void test('treats a secondary that is not baked, or a missing one, as off, and keeps the primary', () => {
    for (const secondary of [-1, 2, 9]) {
      calls.length = 0;
      EnvProbes.resetBinds();
      EnvProbes.bind(program, 0, secondary);

      assert.ok(calls.includes('bind probe0 15'), `secondary ${secondary}`);
      assert.ok(calls.includes('bind black 16'), `secondary ${secondary}`);
      assert.ok(calls.includes('originB 0,0,0,0'), `secondary ${secondary}`);
    }
  });

  void test('gives no secondary without a usable primary', () => {
    EnvProbes.bind(program, 2, 1);

    assert.ok(calls.includes('bind black 15'));
    assert.ok(calls.includes('bind black 16'));
    assert.ok(!calls.includes('bind probe1 16'));
  });

  void test('writes the uniforms again when only the secondary changes', () => {
    EnvProbes.bind(program, 0, 1);
    calls.length = 0;

    EnvProbes.bind(program, 0, 1);
    assert.ok(!calls.some((call) => call.startsWith('originB')), 'a repeat writes nothing');

    EnvProbes.bind(program, 0, -1);
    assert.ok(calls.includes('originB 0,0,0,0'));
  });

  void test('gives the black cube and a probe that is off to a draw without a probe, and one that is not baked yet', () => {
    for (const index of [-1, 2, 7]) {
      calls.length = 0;
      EnvProbes.resetBinds();
      EnvProbes.bind(program, index);

      assert.deepEqual(calls, ['bind black 15', 'bind black 16', 'origin 0,0,0,0', 'originB 0,0,0,0', 'strength 0', 'debug 0'], `probe ${index}`);
    }
  });

  void test('gives no probe while a probe is baked, so that no probe reflects another', () => {
    restores.push(patchMembers(EnvProbeBaker, { baking: true }));

    EnvProbes.bind(program, 0);

    assert.equal(calls[0], 'bind black 15');
    assert.ok(calls.includes('origin 0,0,0,0'));

    // a kept bake of the secondary can be the cube being rendered into
    calls.length = 0;
    EnvProbes.resetBinds();
    EnvProbes.bind(program, 0, 1);
    assert.ok(calls.includes('bind black 16'));
    assert.ok(!calls.includes('bind probe1 16'));
  });

  void test('gives no probe with r_envprobe 0', () => {
    restores.push(patchMembers(rendererCvars, { envProbe: createCvarStub(0) }));

    EnvProbes.bind(program, 0);

    assert.equal(calls[0], 'bind black 15');
  });

  void test('writes the uniforms once for a repeat, the cube every time, and again after resetBinds or another probe', () => {
    EnvProbes.bind(program, 0);
    calls.length = 0;

    EnvProbes.bind(program, 0);
    assert.deepEqual(calls, ['bind probe0 15', 'bind black 16'], 'the cubes are bound again, the uniforms stay');

    calls.length = 0;
    EnvProbes.bind(program, 1);
    assert.equal(calls.filter((call) => call.startsWith('origin ')).length, 1);

    calls.length = 0;
    EnvProbes.resetBinds();
    EnvProbes.bind(program, 1);
    assert.equal(calls.filter((call) => call.startsWith('origin ')).length, 1);
  });
});

void describe('EnvProbes.bindEntity', () => {
  const previousContext = GL.gl;
  let calls: string[] = [];
  let restores: Array<() => void> = [];

  const program = {
    tEnvProbe: 15,
    tEnvProbeB: 16,
    uProbeOrigin: 'origin',
    uProbeOriginB: 'originB',
    uProbeBoxMinsB: 'minsB',
    uProbeBoxMaxsB: 'maxsB',
    uProbeMaxLodB: 'lodB',
    uProbeLight: 'light',
    uProbeLightB: 'lightB',
    uEnvProbeBlend: 'blend',
    uEnvProbeOcclusion: 'occlusion',
    uProbeBoxMins: 'mins',
    uProbeBoxMaxs: 'maxs',
    uProbeMaxLod: 'lod',
    uEnvProbeStrength: 'strength',
    uEnvProbeDebug: 'debug',
    uEnvProbeParallax: 'parallax',
    uEnvProbeEntities: 'entities',
    uGlintCount: 'glintCount',
    'uGlintPosition[0]': 'glintPosition',
    'uGlintRadiance[0]': 'glintRadiance',
  } as unknown as GLProgramInfo;

  /**
   * @param x Position along the plane normal of the test world: in front of the plane is the open leaf, behind it rock.
   * @returns An entity standing there.
   */
  function entityAt(x: number): ClientEdict {
    return { lerp: { origin: new Vector(x, 64, 64) }, model: null } as unknown as ClientEdict;
  }

  beforeEach(() => {
    calls = [];
    GL.gl = {
      uniform1f: (location: string, value: number) => { calls.push(`${location} ${value}`); },
      uniform1i: (location: string, value: number) => { calls.push(`${location} ${value}`); },
      uniform3fv: () => {},
      uniform4fv: (location: string, value: Float32Array) => { calls.push(`${location} ${value.length} ${value[0]} ${value[4]}`); },
      uniform4f: (location: string, ...value: number[]) => { calls.push(`${location} ${value}`); },
      getExtension: () => ({}),
    } as unknown as WebGL2RenderingContext;
    publishGlReady();

    const cube = { bind: (unit: number) => { calls.push(`bind probe ${unit}`); }, free: () => {} } as unknown as GLCubeTexture;
    const black = { bind: (unit: number) => { calls.push(`bind black ${unit}`); } } as unknown as GLCubeTexture;

    restores = [
      patchMembers(DefaultTextures, { blackCube: black }),
      patchMembers(rendererCvars, {
        envProbe: createCvarStub(1),
        envProbeMax: createCvarStub(8),
        envProbeSpacing: createCvarStub(128),
        envProbeStrength: createCvarStub(1),
        envProbeDebug: createCvarStub(0),
        envProbeEntities: createCvarStub(0.25),
        envProbeBlend: createCvarStub(0.15),
        envProbeOcclusion: createCvarStub(1),
        envProbeAmbient: createCvarStub(1),
        envProbeParallax: createCvarStub(1),
        envProbeGlints: createCvarStub(2),
      }),
    ];
    EnvProbes.NewMap(createWorld('{ "classname" "worldspawn" } { "classname" "env_cubemap" "origin" "64 64 64" }'), OPEN_COLLISION);
    EnvProbes.probes[0].texture = cube;
  });

  afterEach(() => {
    EnvProbes.Clear();

    for (const restore of restores.reverse()) {
      restore();
    }

    eventBus.publish('gl.shutdown');
    GL.gl = previousContext;
  });

  void test('gives an entity the probe of the leaf it stands in and the r_envprobe_entities scale', () => {
    EnvProbes.bindEntity(program, entityAt(32));

    assert.equal(calls[0], 'bind probe 15');
    assert.ok(calls.includes('origin 64,64,64,1'));
    assert.ok(calls.includes('entities 0.25'));
  });

  void test('gives an entity in a leaf without a probe no reflection, but still the scale', () => {
    EnvProbes.bindEntity(program, entityAt(-32));

    assert.equal(calls[0], 'bind black 15');
    assert.ok(calls.includes('origin 0,0,0,0'), 'the shader falls back to the highlight of the static light');
    assert.ok(calls.includes('entities 0.25'));
  });

  void test('writes the scale on every call, also when the probe uniforms are skipped as a repeat', () => {
    EnvProbes.bindEntity(program, entityAt(32));
    calls.length = 0;
    EnvProbes.bindEntity(program, entityAt(40));

    assert.deepEqual(calls, ['bind probe 15', 'bind black 16', 'glintCount 0', 'entities 0.25']);
  });

  /**
   * Replaces the selection with two glints of known radiance, as if two sources were seen.
   * @returns The arguments `Select` was called with.
   */
  function stubSelect(count: number): { points: number[][]; asked: number } {
    const recorded = { points: [] as number[][], asked: 0 };

    const stub = mock.method(GlintSources, 'Select', (_sources: unknown, _lists: unknown, point: Vector, _styles: unknown, out: { positions: Float32Array; radiance: Float32Array }) => {
      recorded.asked++;
      recorded.points.push([...point]);
      out.positions.set([10, 0, 0, 5, 20, 0, 0, 5]);
      out.radiance.set([1, 0, 0, 0, 3, 0, 0, 0]);

      return count;
    });

    restores.push(() => { stub.mock.restore(); });

    return recorded;
  }

  void test('uploads the glints of the entity with the radiance scaled by r_envprobe_glints', () => {
    stubSelect(2);
    EnvProbes.bindEntity(program, entityAt(32));

    assert.ok(calls.includes('glintPosition 32 10 20'), 'positions are not scaled');
    assert.ok(calls.includes('glintRadiance 32 2 6'), 'radiance of both glints is multiplied by 2');
    assert.ok(calls.includes('glintCount 2'));
  });

  void test('hands Select the lighting point and the lighting point of each draw', () => {
    const recorded = stubSelect(0);

    EnvProbes.bindEntity(program, entityAt(32));
    EnvProbes.bindEntity(program, entityAt(40));

    assert.deepEqual(recorded.points, [[32, 64, 64], [40, 64, 64]]);
  });

  void test('writes count 0 and no arrays for an entity without a probe, with glints off, with probes off and while baking', () => {
    const recorded = stubSelect(2);
    const cases: Array<[string, () => void, () => void]> = [
      ['no probe', () => {}, () => {}],
      ['glints 0', () => { rendererCvars.envProbeGlints = createCvarStub(0); }, () => {}],
      ['probes off', () => { rendererCvars.envProbe = createCvarStub(0); }, () => {}],
    ];

    for (const [name, arrange] of cases) {
      calls.length = 0;
      EnvProbes.resetBinds();
      arrange();
      EnvProbes.bindEntity(program, entityAt(name === 'no probe' ? -32 : 32));
      assert.ok(calls.includes('glintCount 0'), name);
      assert.ok(!calls.some((call) => call.startsWith('glintPosition')), name);
      rendererCvars.envProbe = createCvarStub(1);
      rendererCvars.envProbeGlints = createCvarStub(2);
    }

    assert.equal(recorded.asked, 0, 'Select is not even asked');

    const baking = mock.getter(EnvProbeBaker, 'baking', () => true);

    calls.length = 0;
    EnvProbes.bindEntity(program, entityAt(32));
    baking.mock.restore();
    assert.ok(calls.includes('glintCount 0'), 'a bake draw never inherits the count of the last draw');
  });

  void test('a later draw with fewer glints writes the smaller count', () => {
    stubSelect(2);
    EnvProbes.bindEntity(program, entityAt(32));
    mock.restoreAll();
    stubSelect(1);
    calls.length = 0;
    EnvProbes.bindEntity(program, entityAt(40));

    assert.ok(calls.includes('glintCount 1'));
  });
});

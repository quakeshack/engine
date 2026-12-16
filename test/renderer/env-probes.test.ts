import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, mock, test } from 'node:test';

import { content } from '../../source/shared/Defs.ts';
import Vector from '../../source/shared/Vector.ts';
import { Face } from '../../source/engine/common/model/BaseModel.ts';
import type { ClientEdict } from '../../source/engine/client/ClientEntities.ts';
import type { BrushModel, WorldSurfaceBatch } from '../../source/engine/common/model/BSP.ts';
import { WorldRenderState } from '../../source/engine/common/model/WorldRenderState.ts';
import EnvProbes, { BrushEnvProbeWorld, type EnvProbeCollision } from '../../source/engine/client/renderer/lighting/EnvProbes.ts';
import GL, { type GLProgramInfo, type GLRenderTexture, type GLTextureArray } from '../../source/engine/client/GL.ts';
import { eventBus } from '../../source/engine/common/EventBus.ts';
import { GlintSources } from '../../source/engine/client/renderer/lighting/GlintSources.ts';
import EnvProbeBaker from '../../source/engine/client/renderer/lighting/EnvProbeBaker.ts';
import { MAX_PROBE_LAYERS } from '../../source/engine/client/renderer/lighting/EnvProbeAtlas.ts';
import { PROBE_LIST_SIZE } from '../../source/engine/client/renderer/lighting/EnvProbePlacement.ts';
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
        envProbeBlendDistance: createCvarStub(48),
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
    assert.equal(probe.blendDistance, 48);
    assert.equal(EnvProbes.probeOfLeaf(1), 0);
    assert.deepEqual([...EnvProbes.probesOfLeaf(1)], [0, -1, -1, -1, -1, -1, -1, -1]);
    assert.equal(EnvProbes.probeOfLeaf(0), -1, 'the rock took a probe');
    assert.deepEqual([...EnvProbes.probesOfLeaf(0)], [-1, -1, -1, -1, -1, -1, -1, -1], 'the rock lists a probe');
  });

  void test('takes no more env_cubemap entities than the atlas has layers', () => {
    const lump = `{ "classname" "worldspawn" } ${'{ "classname" "env_cubemap" "origin" "64 64 64" } '.repeat(MAX_PROBE_LAYERS + 4)}`;

    EnvProbes.NewMap(createWorld(lump), OPEN_COLLISION);

    assert.equal(EnvProbes.probes.length, MAX_PROBE_LAYERS);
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

  void test('gives a batch the probes of its leaf and the fallback of the lowest leaf that lists it', () => {
    const world = createWorld('{ "classname" "env_cubemap" "origin" "64 64 64" }');
    const batch = { texture: 0 } as unknown as WorldSurfaceBatch;

    WorldRenderState.of(world).transparentBatches[1].push(batch);
    EnvProbes.NewMap(world, OPEN_COLLISION);

    assert.equal(EnvProbes.probeOfBatch(batch), 0);
    assert.deepEqual([...EnvProbes.probesOfBatch(batch)], [0, -1, -1, -1, -1, -1, -1, -1]);
    assert.equal(EnvProbes.probeOfBatch({ texture: 9 } as unknown as WorldSurfaceBatch), -1);
  });

  void test('gives a surface in several leafs their probes and the fallback of the lowest that has one', () => {
    // a brush entity's plane lists the rock beside it as well (leaf 0 here, no probes): that leaf's none must not be
    // the plane's fallback
    const out = new Int16Array(PROBE_LIST_SIZE);

    EnvProbes.NewMap(createWorld('{ "classname" "env_cubemap" "origin" "64 64 64" }'), OPEN_COLLISION);

    assert.equal(EnvProbes.probesOfLeafs([0, 1], out), 0);
    assert.deepEqual([...out], [0, -1, -1, -1, -1, -1, -1, -1]);
    assert.equal(EnvProbes.probesOfLeafs([0], out), -1);
    assert.deepEqual([...out], [-1, -1, -1, -1, -1, -1, -1, -1]);
  });

  void test('forgets everything on Clear', () => {
    EnvProbes.NewMap(createWorld('{ "classname" "env_cubemap" "origin" "64 64 64" }'), OPEN_COLLISION);
    EnvProbes.Clear();

    assert.equal(EnvProbes.probes.length, 0);
    assert.equal(EnvProbes.probeOfLeaf(1), -1);
    assert.deepEqual([...EnvProbes.probesOfLeaf(1)], [-1, -1, -1, -1, -1, -1, -1, -1]);
    assert.equal(EnvProbes.probesOfLeafs([1], new Int16Array(PROBE_LIST_SIZE)), -1);
  });
});

void describe('EnvProbes.bind', () => {
  const previousContext = GL.gl;
  let calls: string[] = [];
  let restores: Array<() => void> = [];
  let floatTargets = true;

  /**
   * @param name What the texture is called in the calls.
   * @returns A stand-in for the atlas or its data texture.
   */
  function fakeTexture(name: string): GLTextureArray & GLRenderTexture {
    return { bind: (unit: number) => { calls.push(`bind ${name} ${unit}`); }, free: () => {} } as unknown as GLTextureArray & GLRenderTexture;
  }

  const program = {
    tEnvProbes: 15,
    tEnvProbeData: 16,
    'uProbeList[0]': 'list',
    uProbeFallback: 'fallback',
    uEnvProbeOcclusion: 'occlusion',
    uEnvProbeAmbient: 'ambientScale',
    uEnvProbeParallax: 'parallax',
    uEnvProbeStrength: 'strength',
    uEnvProbeDebug: 'debug',
  } as unknown as GLProgramInfo;

  /** A list of no probes. */
  const NONE = 'list -1,-1,-1,-1,-1,-1,-1,-1';

  /**
   * @param index Index the probe will have.
   * @param baked Whether it has a bake.
   */
  function addProbe(index: number, baked: boolean): void {
    EnvProbes.probes.push({
      origin: new Vector(10 * index, 0, 0),
      leaf: 1,
      boxMins: new Vector(-1, -2, -3),
      boxMaxs: new Vector(4, 5, 6),
      blendDistance: 64,
      styleMask: new Uint32Array(2),
      fromEntity: true,
      bake: baked ? { texture: null, ambient: new Float32Array(18) } : null,
      maxLod: 4,
      light: 0.5 + index,
      baked,
      ambient: new Float32Array(18).fill(index + 1),
    });
  }

  /** @returns The lists and fallbacks the calls wrote, in order. */
  function probesWritten(): string[] {
    return calls.filter((call) => call.startsWith('list ') || call.startsWith('fallback '));
  }

  beforeEach(() => {
    calls = [];
    floatTargets = true;
    GL.gl = {
      uniform1f: (location: string, value: number) => { calls.push(`${location} ${value}`); },
      uniform1i: (location: string, value: number) => { calls.push(`${location} ${value}`); },
      uniform4iv: (location: string, value: Int32Array) => { calls.push(`${location} ${[...value]}`); },
      getExtension: () => (floatTargets ? {} : null),
    } as unknown as WebGL2RenderingContext;
    publishGlReady();
    restores = [
      patchMembers(DefaultTextures, { blackProbeArray: fakeTexture('black'), emptyProbeData: fakeTexture('empty') }),
      patchMembers(rendererCvars, { envProbe: createCvarStub(1), envProbeStrength: createCvarStub(0.5), envProbeDebug: createCvarStub(0), envProbeOcclusion: createCvarStub(1), envProbeAmbient: createCvarStub(1), envProbeParallax: createCvarStub(1) }),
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

  void test('names the baked probes of the list and the fallback by index and writes the switches of the frame', () => {
    EnvProbes.bind(program, [1, 0], 0);

    assert.deepEqual(calls, [
      'bind black 15',
      'bind empty 16',
      'list 1,0,-1,-1,-1,-1,-1,-1',
      'fallback 0',
      'strength 0.5',
      'debug 0',
      'occlusion 1',
      'ambientScale 1',
      'parallax 1',
    ]);
  });

  void test('turns parallax correction on with the cvar and HDR probes, off with the cvar at 0', () => {
    EnvProbes.bind(program, [0], 0);
    assert.ok(calls.includes('parallax 1'));

    restores.push(patchMembers(rendererCvars, { envProbeParallax: createCvarStub(0) }));
    EnvProbes.resetBinds();
    calls.length = 0;
    EnvProbes.bind(program, [0], 0);
    assert.ok(calls.includes('parallax 0'));
  });

  void test('has no parallax correction for LDR probes, whose alpha holds no distance', () => {
    floatTargets = false;
    publishGlReady();
    EnvProbes.bind(program, [0], 0);

    assert.ok(calls.includes('parallax 0'));
  });

  void test('clamps the occlusion and r_envprobe_ambient to 0..1', () => {
    restores.push(patchMembers(rendererCvars, { envProbeOcclusion: createCvarStub(-2), envProbeAmbient: createCvarStub(3) }));
    EnvProbes.bind(program, [0, 1], 0);

    assert.ok(calls.includes('occlusion 0'));
    assert.ok(calls.includes('ambientScale 1'));
  });

  // a probe that is not baked yet has an empty layer: weighing it would darken the surface
  void test('takes a probe that is not baked or does not exist out of the list and the fallback, the others stay in their slots', () => {
    EnvProbes.bind(program, [2, 0, 9, 1], 2);

    assert.deepEqual(probesWritten(), ['list -1,0,-1,1,-1,-1,-1,-1', 'fallback -1']);
    assert.ok(calls.includes('strength 0.5'), 'the list still has probes');
  });

  void test('reflects with a fallback alone, and with a list alone', () => {
    EnvProbes.bind(program, [], 1);
    assert.deepEqual(probesWritten(), [NONE, 'fallback 1']);
    assert.ok(calls.includes('strength 0.5'));

    calls.length = 0;
    EnvProbes.bind(program, [1], -1);
    assert.ok(calls.includes('strength 0.5'));
  });

  // R9c: the strength was 0 without a probe, which scaled away the planar picture of a pane that had no probe; the
  // shaders tell from the list that there is none (hasEnvProbe), and reflect no probe and no screen then
  void test('keeps the strength for a draw without a usable probe and turns its debug view off', () => {
    for (const [list, fallback] of [[[], -1], [[2, 7], 2], [[-1], 7]] as const) {
      calls.length = 0;
      EnvProbes.resetBinds();
      EnvProbes.bind(program, list, fallback);

      assert.deepEqual(calls, ['bind black 15', 'bind empty 16', NONE, 'fallback -1', 'strength 0.5', 'debug 0'], `${list} ${fallback}`);
    }
  });

  void test('gives no probe while a probe is baked, so that no probe reflects another', () => {
    restores.push(patchMembers(EnvProbeBaker, { baking: true }));

    EnvProbes.bind(program, [0, 1], 0);

    assert.deepEqual(probesWritten(), [NONE, 'fallback -1']);
  });

  void test('gives no probe with r_envprobe 0', () => {
    restores.push(patchMembers(rendererCvars, { envProbe: createCvarStub(0) }));

    EnvProbes.bind(program, [0], 0);

    assert.deepEqual(probesWritten(), [NONE, 'fallback -1']);
  });

  void test('binds the textures on every call but writes the uniforms only when the list or the fallback change, or after resetBinds', () => {
    EnvProbes.bind(program, [0, 1], 0);
    calls.length = 0;

    EnvProbes.bind(program, [0, 1], 0);
    assert.deepEqual(calls, ['bind black 15', 'bind empty 16'], 'another program may have used the units since');

    calls.length = 0;
    EnvProbes.bind(program, [0, 1], 1);
    assert.deepEqual(probesWritten(), ['list 0,1,-1,-1,-1,-1,-1,-1', 'fallback 1'], 'only the fallback changed');

    calls.length = 0;
    EnvProbes.bind(program, [0], 1);
    assert.deepEqual(probesWritten(), ['list 0,-1,-1,-1,-1,-1,-1,-1', 'fallback 1'], 'only the list changed');

    calls.length = 0;
    EnvProbes.resetBinds();
    EnvProbes.bind(program, [0], 1);
    assert.deepEqual(probesWritten(), ['list 0,-1,-1,-1,-1,-1,-1,-1', 'fallback 1']);
  });

  void test('keeps what each program was given apart', () => {
    const other = { ...program } as GLProgramInfo;

    EnvProbes.bind(program, [0], 0);
    EnvProbes.bind(other, [1], 1);
    calls.length = 0;
    EnvProbes.bind(program, [0], 0);

    assert.deepEqual(probesWritten(), []);
  });
});

void describe('EnvProbes.bindEntity', () => {
  const previousContext = GL.gl;
  let calls: string[] = [];
  let restores: Array<() => void> = [];

  const program = {
    tEnvProbes: 15,
    tEnvProbeData: 16,
    'uProbeList[0]': 'list',
    uProbeFallback: 'fallback',
    uEnvProbeOcclusion: 'occlusion',
    uEnvProbeStrength: 'strength',
    uEnvProbeDebug: 'debug',
    uEnvProbeParallax: 'parallax',
    uEnvProbeEntities: 'entities',
    uEntityProbeWeights: 'weights',
    uGlintCount: 'glintCount',
    'uGlintPosition[0]': 'glintPosition',
    'uGlintRadiance[0]': 'glintRadiance',
  } as unknown as GLProgramInfo;

  /** The world of `createWorld`, where rock (x below 0) blocks the line of sight, as the client's collision does. */
  const ROCK_COLLISION: EnvProbeCollision = {
    pointContents: (point) => (point[0] < 0 ? content.CONTENT_SOLID : content.CONTENT_EMPTY),
    traceStaticWorldLine: (start, end) => ({ fraction: start[0] < 0 || end[0] < 0 ? 0 : 1 }),
  };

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
      uniform4iv: (location: string, value: Int32Array) => { calls.push(`${location} ${[...value]}`); },
      getExtension: () => ({}),
    } as unknown as WebGL2RenderingContext;
    publishGlReady();

    const black = { bind: (unit: number) => { calls.push(`bind black ${unit}`); } } as unknown as GLTextureArray & GLRenderTexture;

    restores = [
      patchMembers(DefaultTextures, { blackProbeArray: black, emptyProbeData: black }),
      patchMembers(rendererCvars, {
        envProbe: createCvarStub(1),
        envProbeMax: createCvarStub(8),
        envProbeSpacing: createCvarStub(128),
        envProbeStrength: createCvarStub(1),
        envProbeDebug: createCvarStub(0),
        envProbeEntities: createCvarStub(0.25),
        envProbeBlendDistance: createCvarStub(64),
        envProbeOcclusion: createCvarStub(1),
        envProbeAmbient: createCvarStub(1),
        envProbeParallax: createCvarStub(1),
        envProbeGlints: createCvarStub(2),
      }),
    ];
    EnvProbes.NewMap(createWorld('{ "classname" "worldspawn" } { "classname" "env_cubemap" "origin" "64 64 64" }'), ROCK_COLLISION);
    EnvProbes.probes[0].bake = { texture: null, ambient: new Float32Array(18) };
  });

  afterEach(() => {
    EnvProbes.Clear();

    for (const restore of restores.reverse()) {
      restore();
    }

    eventBus.publish('gl.shutdown');
    GL.gl = previousContext;
  });

  void test('gives an entity the probe that sees it with all the weight, and the r_envprobe_entities scale', () => {
    EnvProbes.bindEntity(program, entityAt(32));

    assert.ok(calls.includes('list 0,-1,-1,-1,-1,-1,-1,-1'));
    assert.ok(calls.includes('weights 4 1 undefined'));
    assert.ok(calls.includes('fallback -1'), 'a probe that sees the entity leaves nothing to the fallback');
    assert.ok(calls.includes('entities 0.25'));
  });

  void test('gives an entity no probe sees, in a leaf without a fallback, no reflection, but still the scale', () => {
    EnvProbes.bindEntity(program, entityAt(-32));

    assert.ok(calls.includes('list -1,-1,-1,-1,-1,-1,-1,-1') && calls.includes('fallback -1'), 'the shader falls back to the highlight of the static light');
    assert.ok(calls.includes('weights 4 0 undefined'));
    assert.ok(calls.includes('entities 0.25'));
  });

  void test('writes the scale on every call, also when the probe uniforms are skipped as a repeat', () => {
    EnvProbes.bindEntity(program, entityAt(32));
    calls.length = 0;
    EnvProbes.bindEntity(program, entityAt(40));

    assert.deepEqual(calls, ['bind black 15', 'bind black 16', 'weights 4 1 undefined', 'glintCount 0', 'entities 0.25']);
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

  void describe('leafOfBrushEntity', () => {
    /**
     * @param origin Where the entity is: 0 0 0 for a door or a wall that has not moved.
     * @returns A brush entity whose model lies in front of the plane, x 16 to 48, in world coordinates.
     */
    function brushEntityAt(origin: Vector): [BrushModel, ClientEdict] {
      const model = { mins: new Vector(16, 48, 48), maxs: new Vector(48, 80, 80) } as unknown as BrushModel;

      return [model, { worldOrigin: origin } as unknown as ClientEdict];
    }

    void test('takes the leaf where the geometry is, not the rock at the origin of an unmoved entity', () => {
      // the bug: every func_wall of hw_doom (its glass) took the leaf at 0 0 0, which is rock there: no probe at all
      const [model, entity] = brushEntityAt(new Vector(0, 0, 0));

      EnvProbes.bindLeaf(program, EnvProbes.leafOfBrushEntity(model, entity));

      assert.ok(calls.includes('list 0,-1,-1,-1,-1,-1,-1,-1'));
      assert.ok(calls.includes('fallback 0'));
    });

    void test('follows the entity when it moves: its bounds move with its origin', () => {
      const [model, entity] = brushEntityAt(new Vector(-64, 0, 0));

      EnvProbes.bindLeaf(program, EnvProbes.leafOfBrushEntity(model, entity));

      assert.ok(calls.includes('list -1,-1,-1,-1,-1,-1,-1,-1') && calls.includes('fallback -1'), 'moved into the rock, x -48 to -16');
    });
  });
});

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, mock, test } from 'node:test';

import { content, effect, moveType } from '../../source/shared/Defs.ts';
import Vector from '../../source/shared/Vector.ts';
import { AliasModel } from '../../source/engine/common/model/AliasModel.ts';
import { Face } from '../../source/engine/common/model/BaseModel.ts';
import type { BrushModel } from '../../source/engine/common/model/BSP.ts';
import { ClientEdict } from '../../source/engine/client/ClientEntities.ts';
import { clientRuntimeState, clientStaticState } from '../../source/engine/client/ClientState.ts';
import type { GLTexture } from '../../source/engine/client/GL.ts';
import EmissionMeter from '../../source/engine/client/renderer/lighting/EmissionMeter.ts';
import EnvProbeBaker from '../../source/engine/client/renderer/lighting/EnvProbeBaker.ts';
import Glints from '../../source/engine/client/renderer/lighting/Glints.ts';
import type { GlintWorld } from '../../source/engine/client/renderer/lighting/GlintSources.ts';
import { QuakeMaterial } from '../../source/engine/client/renderer/models/Materials.ts';
import { patchMembers } from '../support/clientState.ts';
import { assertNear } from '../support/assertions.ts';
import { createTreeModel } from '../support/bspTree.ts';

const WORLD: GlintWorld = { leafOfPoint: () => 1, isRevealed: () => true, traceFraction: () => 1 };

/** @returns A texture stand-in: the meter is stubbed, nothing reads it. */
function createTexture(): GLTexture {
  return {} as GLTexture;
}

/**
 * @param material The material of the face.
 * @param entities The entity lump.
 * @returns A world with one 100 × 100 face in the floor, walked with the edge signs of a real map.
 */
function createWorld(material: QuakeMaterial, entities = ''): BrushModel {
  const model = createTreeModel(
    [{ normal: [1, 0, 0], dist: 0, type: 0 }],
    [{ planeNum: 0, children: [~1, ~0] }],
    [{ contents: content.CONTENT_SOLID }, { contents: content.CONTENT_EMPTY, cluster: 0 }],
  );
  const face = new Face();

  face.firstedge = 0;
  face.numedges = 4;
  face.normal = new Vector(0, 0, 1);

  Object.assign(model, {
    entities,
    vertexes: [new Vector(0, 0, 0), new Vector(100, 0, 0), new Vector(100, 100, 0), new Vector(0, 100, 0)],
    edges: [[0, 0], [0, 1], [1, 2], [3, 2], [3, 0]],
    surfedges: [1, 2, -3, 4],
    faces: [face],
    textures: [material],
    numfaces: 1,
    firstface: 0,
  });

  return model;
}

/**
 * @param effects Effects byte of the entity.
 * @param luminance Luminance layer of its skin.
 * @returns A static alias entity at 10 20 30.
 */
function createTorch(effects: effect, luminance: GLTexture | null): ClientEdict {
  const model = new AliasModel('progs/flame.mdl');

  model.skins = [{ group: false, texturenum: createTexture(), luminanceTexture: luminance }];
  model.mins = new Vector(-4, -4, -4);
  model.maxs = new Vector(4, 4, 12);

  const entity = new ClientEdict(1);

  entity.model = model;
  entity.updatecount = 1;
  entity.alpha = 1;
  entity.effects = effects;
  entity.movetype = moveType.MOVETYPE_NONE;
  entity.origin = new Vector(10, 20, 30);

  return entity;
}

void describe('Glints', () => {
  const measured: { bias: number }[] = [];
  let coverage = 1;
  let restores: Array<() => void> = [];

  beforeEach(() => {
    measured.length = 0;
    coverage = 1;
    restores = [
      patchMembers(clientStaticState, { signon: 4 }),
      patchMembers(clientRuntimeState.clientEntities, { static_entities: [] }),
    ];
    mock.method(EmissionMeter, 'Measure', (_diffuse: GLTexture, _luminance: GLTexture, bias: number) => {
      measured.push({ bias });

      return { emission: [0.5, 0.25, 0.1] as const, coverage };
    });
  });

  afterEach(() => {
    mock.restoreAll();
    Glints.Clear();

    for (const restore of restores.reverse()) {
      restore();
    }
  });

  void test('a glowing face gets the area and center of its vertices, however its edges are walked', () => {
    const material = new QuakeMaterial('lamp', 64, 64);

    material.luminanceTexture = createTexture();
    material.texture = createTexture();
    Glints.NewMap(createWorld(material), WORLD, [{ origin: new Vector(50, 50, 50), leaf: 1 }]);

    assert.equal(Glints.sources.length, 1);

    const [source] = Glints.sources;

    assertNear(source.radius, Math.sqrt(100 * 100 / Math.PI), 1e-3);
    assert.deepEqual([...source.center], [50, 50, 0]);
    assert.deepEqual([...Glints.listOf(0)!], [0]);
  });

  void test('a face where a quarter of the texels glow is a source of a quarter of the area', () => {
    const material = new QuakeMaterial('lamp', 64, 64);

    material.luminanceTexture = createTexture();
    material.texture = createTexture();
    coverage = 0.25;
    Glints.NewMap(createWorld(material), WORLD, [{ origin: new Vector(50, 50, 50), leaf: 1 }]);

    assertNear(Glints.sources[0].radius, Math.sqrt(0.25 * 100 * 100 / Math.PI), 1e-3);
  });

  void test('a model source shrinks with its coverage, down to 2 units', () => {
    const material = new QuakeMaterial('wall', 64, 64);

    material.texture = createTexture();
    Glints.NewMap(createWorld(material), WORLD, [{ origin: new Vector(0, 0, 0), leaf: 1 }]);
    // the flame's smallest extent is 8: radius 4 × √0.5625 = 3, and 4 × √0.01 = 0.4 stops at 2
    coverage = 0.5625;
    clientRuntimeState.clientEntities.static_entities.push(createTorch(effect.EF_FULLBRIGHT, null));
    Glints.Update();
    assertNear(Glints.sources[0].radius, 3);

    coverage = 0.01;
    clientRuntimeState.clientEntities.static_entities.push(createTorch(effect.EF_FULLBRIGHT, null));
    Glints.Update();
    assertNear(Glints.sources[1].radius, 2);
  });

  void test('a face of a material that does not glow makes no source, and measures nothing', () => {
    const material = new QuakeMaterial('wall', 64, 64);

    material.texture = createTexture();
    Glints.NewMap(createWorld(material), WORLD, [{ origin: new Vector(50, 50, 50), leaf: 1 }]);

    assert.equal(Glints.sources.length, 0);
    assert.equal(measured.length, 0);
  });

  void test('a torch flame (EF_FULLBRIGHT, no luminance layer) is a model source measured with bias 1', () => {
    const material = new QuakeMaterial('wall', 64, 64);

    material.texture = createTexture();
    Glints.NewMap(createWorld(material), WORLD, [{ origin: new Vector(0, 0, 0), leaf: 1 }]);
    clientRuntimeState.clientEntities.static_entities.push(createTorch(effect.EF_FULLBRIGHT, null));
    Glints.Update();

    assert.deepEqual(measured, [{ bias: 1 }]);
    assert.equal(Glints.sources.length, 1);
    assert.equal(Glints.sources[0].kind, 'model');
    assert.deepEqual([...Glints.sources[0].center], [10, 20, 34]);
    assert.equal(Glints.sources[0].radius, 4);
  });

  void test('a decoration with a luminance layer and no flag is measured with bias 0, one with neither is no source', () => {
    const material = new QuakeMaterial('wall', 64, 64);

    material.texture = createTexture();
    Glints.NewMap(createWorld(material), WORLD, [{ origin: new Vector(0, 0, 0), leaf: 1 }]);
    clientRuntimeState.clientEntities.static_entities.push(createTorch(0, createTexture()), createTorch(0, null));
    Glints.Update();

    assert.deepEqual(measured, [{ bias: 0 }]);
    assert.equal(Glints.sources.length, 1);
  });

  void test('nothing is built before signon 4, and an unchanged count builds nothing twice', () => {
    const material = new QuakeMaterial('wall', 64, 64);

    material.texture = createTexture();
    Glints.NewMap(createWorld(material), WORLD, [{ origin: new Vector(0, 0, 0), leaf: 1 }]);
    clientRuntimeState.clientEntities.static_entities.push(createTorch(effect.EF_FULLBRIGHT, null));

    clientStaticState.signon = 3;
    Glints.Update();
    assert.equal(measured.length, 0);

    clientStaticState.signon = 4;
    Glints.Update();
    Glints.Update();
    assert.equal(measured.length, 1);
  });

  void test('an entity the bake would not draw is no source', () => {
    const entity = createTorch(effect.EF_FULLBRIGHT | effect.EF_NODRAW, null);

    assert.equal(EnvProbeBaker.IsStaticDecoration(entity), false);
    entity.effects = effect.EF_FULLBRIGHT;
    assert.equal(EnvProbeBaker.IsStaticDecoration(entity), true);
    entity.movetype = moveType.MOVETYPE_STEP;
    assert.equal(EnvProbeBaker.IsStaticDecoration(entity), false);
  });
});

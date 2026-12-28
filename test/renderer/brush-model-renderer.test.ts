import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, mock, test } from 'node:test';

import Vector from '../../source/shared/Vector.ts';
import { BrushModelRenderer, type EntityGlassPlane, brushBloomDlightScale, brushBloomSpecularScale } from '../../source/engine/client/renderer/models/BrushModelRenderer.ts';
import { SimpleSkyBox } from '../../source/engine/client/renderer/scene/Sky.ts';
import { createRenderedWorld } from '../support/bspTree.ts';
import { WorldRenderState } from '../../source/engine/common/model/WorldRenderState.ts';
import { BrushModel, type WorldSurfaceBatch } from '../../source/engine/common/model/BSP.ts';
import { BaseMaterial, MaterialFlags } from '../../source/engine/client/renderer/models/Materials.ts';
import PostProcess from '../../source/engine/client/renderer/postprocess/PostProcess.ts';
import ScreenSpaceReflections from '../../source/engine/client/renderer/postprocess/ScreenSpaceReflections.ts';
import rendererCvars from '../../source/engine/client/renderer/resources/RendererCvars.ts';
import { clientRuntimeState } from '../../source/engine/client/ClientState.ts';
import { patchMembers } from '../support/clientState.ts';
import GL from '../../source/engine/client/GL.ts';
import Camera from '../../source/engine/client/renderer/scene/Camera.ts';
import { installGlContext } from '../support/glEvents.ts';
import { createRecordingContext, createNamingProgram } from '../support/recordingContext.ts';
import type { ClientEdict } from '../../source/engine/client/ClientEntities.ts';
import { Plane, type Face } from '../../source/engine/common/model/BaseModel.ts';
import type R from '../../source/engine/client/R.ts';
import type { GLTexture } from '../../source/engine/client/GL.ts';
import MaterialBinder from '../../source/engine/client/renderer/models/MaterialBinder.ts';
import type { GLProgramInfo } from '../../source/engine/client/GL.ts';
import { installEngineMocks } from '../support/withEngineMocks.ts';
import Visibility from '../../source/engine/client/renderer/scene/Visibility.ts';
import EnvProbes from '../../source/engine/client/renderer/lighting/EnvProbes.ts';
import EnvProbeBaker from '../../source/engine/client/renderer/lighting/EnvProbeBaker.ts';
import LightStyles from '../../source/engine/client/renderer/lighting/LightStyles.ts';
import ShadowMap from '../../source/engine/client/renderer/lighting/ShadowMap.ts';
import DefaultTextures from '../../source/engine/client/renderer/resources/DefaultTextures.ts';
import PlanarReflections from '../../source/engine/client/renderer/scene/PlanarReflections.ts';
import type { PlanarSurface } from '../../source/engine/client/renderer/scene/PlanarSelection.ts';
import { assertNear } from '../support/assertions.ts';
import { content } from '../../source/shared/Defs.ts';
import { createBrushEntity } from '../support/brushEntity.ts';

/**
 * Builds a brush face triangle lying flat, 64 units on a side, as the display-list builder reads it.
 * @param texture Index of its texture in the model.
 * @param plane The horizontal BSP plane it lies on (faces at one height share one, as a BSP's plane list does), or only
 * its height for a face the test leaves without a plane.
 * @param planeBack Whether it faces down, the back side of the plane (the underside of a liquid).
 * @returns The face.
 */
function createFlatFace(texture: number, plane: Plane | number, planeBack: boolean = false): Face {
  const onPlane = plane instanceof Plane ? { plane, planeBack } : {};
  const z = plane instanceof Plane ? plane.dist : plane;

  return {
    texture,
    styles: [],
    lightofs: -1,
    ...onPlane,
    normal: new Vector(0, 0, planeBack ? -1 : 1),
    verts: [[0, 0, z, 0, 0, 0, 0], [64, 0, z, 1, 0, 0, 0], [64, 64, z, 1, 1, 0, 0]],
  } as unknown as Face;
}

void describe('brush bloom terms in the emissive output', () => {
  let restoreContext: () => void = () => undefined;
  let recording = createRecordingContext();
  let restores: Array<() => void> = [];

  beforeEach(() => {
    const texture = { bind: () => undefined };

    recording = createRecordingContext();
    restoreContext = installGlContext(recording.gl);
    restores = [
      patchMembers(rendererCvars, { bloom: { value: 1 }, bloomDlightStrength: { value: 0.33 }, bloomSpecularStrength: { value: 0.5 }, fullbright: { value: 1 }, flashblend: { value: 1 }, interpolation: { value: 0 }, planarReflectionsDebug: { value: 0 } }),
      patchMembers(PostProcess, { active: false }),
      patchMembers(GL, { BindVAO: () => undefined, UseProgram: () => createNamingProgram('identifier') }),
      patchMembers(DefaultTextures, { fullbright_texture: texture, null_texture: texture, emptyReflectionArray: texture }),
      patchMembers(LightStyles, { lightstyle_texture_a: texture, lightstyle_texture_b: texture }),
      patchMembers(ShadowMap, { getActiveTopDownTexture: () => null, getActiveTopDownBlockerTexture: () => null, getActivePointTextures: () => [] }),
    ];
  });

  afterEach(() => {
    mock.restoreAll();

    for (const restore of restores.reverse()) {
      restore();
    }
    restoreContext();
  });

  /** @returns The values a world turbulent pass wrote to the two bloom scales. */
  function bloomScalesOfAWorldDraw(): string[] {
    new BrushModelRenderer().beginWorldTurbulentPass(new BrushModel('maps/test.bsp'));

    return recording.calls('uniform1f').filter((call) => call.includes('uBloomDlightScale') || call.includes('uBloomSpecularScale'));
  }

  void test('with bloom on, outside a bake, a draw writes the cvar values', () => {
    assert.equal(brushBloomDlightScale(), 0.33);
    assert.equal(brushBloomSpecularScale(), 0.5);
    assert.deepEqual(bloomScalesOfAWorldDraw().map((call) => Number.parseFloat(call.split(',')[1])), [0.33, 0.5]);
  });

  void test('inside a bake a draw writes 0, so the bake does not boost highlights as glow', () => {
    mock.getter(EnvProbeBaker, 'baking', () => true);

    assert.equal(brushBloomDlightScale(), 0);
    assert.equal(brushBloomSpecularScale(), 0);
    assert.deepEqual(bloomScalesOfAWorldDraw().map((call) => Number.parseFloat(call.split(',')[1])), [0, 0]);
  });

  void test('in the small view of the screen-space reflections a draw writes 0, whatever the bloom, so its glow is glow alone', () => {
    // the march adds the emissive back at r_envprobe_emissive: with bloom on, highlights reflected about twice as bright
    mock.getter(ScreenSpaceReflections, 'rendering', () => true);

    assert.deepEqual(bloomScalesOfAWorldDraw().map((call) => Number.parseFloat(call.split(',')[1])), [0, 0]);
  });

  void test('with bloom off a draw writes 0, so screen-space reflections do not boost reflections as glow', () => {
    // the bug: the last frame's picture SSR marched (since replaced) added these terms back at r_envprobe_emissive, so
    // a floor that reflected itself grew twice as bright each frame and turned white at grazing angles; this frame's
    // passes add them back too
    restores.push(patchMembers(rendererCvars, { bloom: { value: 0 } }));

    assert.equal(brushBloomDlightScale(), 0);
    assert.equal(brushBloomSpecularScale(), 0);
    assert.deepEqual(bloomScalesOfAWorldDraw().map((call) => Number.parseFloat(call.split(',')[1])), [0, 0]);
  });
});

void describe('BrushModelRenderer.resolveEntityLightingState', () => {
  void test('treats inline submodels as sharing the world deluxemap atlas', () => {
    const worldModel = ({ deluxemap: new Uint8Array(3) } as unknown as BrushModel);
    const lightingState = BrushModelRenderer.resolveEntityLightingState(
      ({ deluxemap: null, submodel: true } as unknown as BrushModel),
      ({} as unknown as ClientEdict),
      () => [new Vector(), new Vector(), new Vector(), new Vector(), new Vector()],
      worldModel,
    );

    assert.equal(lightingState.hasDeluxemap, true);
  });

  void test('uses sampled static and dynamic lighting for inline brush entities', () => {
    const model = ({ deluxemap: new Uint8Array(3), lightdata: null, lightdata_rgb: null } as unknown as BrushModel);
    const entity = (({ id: 7 } as unknown as unknown) as unknown as ClientEdict);
    const ambientlight = new Vector(0.25, 0.5, 0.75);
    const shadelight = new Vector(0.75, 0.5, 0.25);
    const lightPosition = new Vector(100, 200, 300);
    const dynamicShadeLight = new Vector(0.1, 0.2, 0.3);
    const dynamicLightPosition = new Vector(-10, -20, 40);

    const lightingState = BrushModelRenderer.resolveEntityLightingState(
      model,
      entity,
      (passedEntity) => {
        assert.equal(passedEntity, entity);
        return [ambientlight, shadelight, lightPosition, dynamicShadeLight, dynamicLightPosition];
      },
    );

    assert.equal(lightingState.ambientlight, ambientlight);
    assert.equal(lightingState.shadelight, shadelight);
    assert.equal(lightingState.lightPosition, lightPosition);
    assert.equal(lightingState.dynamicShadeLight, dynamicShadeLight);
    assert.equal(lightingState.dynamicLightPosition, dynamicLightPosition);
    assert.equal(lightingState.hasDeluxemap, true);
  });

  void test('keeps inline submodels on the world lightmap intensity contract', () => {
    const ambientlight = new Vector(0.25, 0.5, 0.75);
    const shadelight = new Vector(0.75, 0.5, 0.25);
    const lightPosition = new Vector(100, 200, 300);
    const dynamicShadeLight = new Vector(0.1, 0.2, 0.3);
    const dynamicLightPosition = new Vector(-10, -20, 40);

    const lightingState = BrushModelRenderer.resolveEntityLightingState(
      ({ deluxemap: null, lightdata: new Uint8Array(3), lightdata_rgb: null, submodel: true } as unknown as BrushModel),
      ({} as unknown as ClientEdict),
      () => [ambientlight, shadelight, lightPosition, dynamicShadeLight, dynamicLightPosition],
    );

    assert.deepEqual(Array.from(lightingState.ambientlight), [1, 1, 1]);
    assert.deepEqual(Array.from(lightingState.shadelight), [0, 0, 0]);
    assert.equal(lightingState.lightPosition, lightPosition);
    assert.equal(lightingState.dynamicShadeLight, dynamicShadeLight);
    assert.equal(lightingState.dynamicLightPosition, dynamicLightPosition);
  });

  void test('keeps sampled ambient and shade lighting for standalone brush bsp entities', () => {
    const ambientlight = new Vector(0.25, 0.5, 0.75);
    const shadelight = new Vector(0.75, 0.5, 0.25);
    const lightPosition = new Vector(100, 200, 300);
    const dynamicShadeLight = new Vector(0.1, 0.2, 0.3);
    const dynamicLightPosition = new Vector(-10, -20, 40);

    const lightingState = BrushModelRenderer.resolveEntityLightingState(
      ({ deluxemap: null, lightdata: new Uint8Array(3), lightdata_rgb: null, submodel: false } as unknown as BrushModel),
      ({} as unknown as ClientEdict),
      () => [ambientlight, shadelight, lightPosition, dynamicShadeLight, dynamicLightPosition],
    );

    assert.equal(lightingState.ambientlight, ambientlight);
    assert.equal(lightingState.shadelight, shadelight);
    assert.equal(lightingState.lightPosition, lightPosition);
    assert.equal(lightingState.dynamicShadeLight, dynamicShadeLight);
    assert.equal(lightingState.dynamicLightPosition, dynamicLightPosition);
  });

  void test('falls back to non-deluxemap lighting when the model has no deluxe data', () => {
    const lightingState = BrushModelRenderer.resolveEntityLightingState(
      ({ deluxemap: null, lightdata: null, lightdata_rgb: null, submodel: false } as unknown as BrushModel),
      ({} as unknown as ClientEdict),
      () => [new Vector(), new Vector(), new Vector(), new Vector(), new Vector()],
    );

    assert.equal(lightingState.hasDeluxemap, false);
  });
});

void describe('BrushModelRenderer.sampleTurbulentFallbackLight', () => {
  void test('lifts dim no-lightmap turbulent samples toward nearby visible light', () => {
    const face = ({
      normal: new Vector(0, 0, 1),
      texinfo: 0,
      verts: [
        [0, 0, 0],
        [16, 0, 0],
        [16, 16, 0],
      ],
    } as unknown as Face);
    const model = (({
      texinfo: [{ vecs: [[1, 0, 0, 0], [0, 1, 0, 0]] }],
    } as unknown as unknown) as unknown as BrushModel);

    const fallbackLight = BrushModelRenderer.sampleTurbulentFallbackLight(
      model,
      face,
      new Vector(0, 0, 0),
      (position) => {
        const hasNearbyVisibleLight = Math.abs(position[0]) >= 7.5 || Math.abs(position[1]) >= 7.5;

        if (hasNearbyVisibleLight) {
          return [new Vector(32, 24, 16), new Vector()];
        }

        return [new Vector(16, 12, 8), new Vector()];
      },
    );

    assert(fallbackLight[0] > 32 * 0.0078125);
    assert(fallbackLight[0] <= 32 * 0.0078125 * 1.3 + 0.0001);
    assert.equal(fallbackLight[1] > 24 * 0.0078125, true);
    assert.equal(fallbackLight[2] > 16 * 0.0078125, true);
  });

  void test('recovers real floor light through deep probes when a large water body has no shallow escape', () => {
    const face = ({
      normal: new Vector(0, 0, 1),
      texinfo: 0,
      verts: [
        [0, 0, 0],
        [16, 0, 0],
        [16, 16, 0],
      ],
    } as unknown as Face);
    const model = (({
      texinfo: [{ vecs: [[1, 0, 0, 0], [0, 1, 0, 0]] }],
    } as unknown as unknown) as unknown as BrushModel);

    // Simulate a large, deep lake: every shallow/lateral probe (within ~2 units of the surface,
    // or anywhere on the surface plane) is still over water and finds nothing. Only the deep
    // (48 unit) probes clear the liquid volume and reach the real lit floor beneath it.
    const fallbackLight = BrushModelRenderer.sampleTurbulentFallbackLight(
      model,
      face,
      new Vector(0, 0, 0),
      (position) => {
        if (position[2] <= -20) {
          return [new Vector(40, 30, 20), new Vector()];
        }

        return [new Vector(), new Vector()];
      },
    );

    assert(fallbackLight[0] > 0.0, 'deep probe recovers real light instead of staying black');
    assert(Math.abs(fallbackLight[0] - 40 * 0.0078125 * 1.3) < 0.01);
    assert(Math.abs(fallbackLight[1] - 30 * 0.0078125 * 1.3) < 0.01);
    assert(Math.abs(fallbackLight[2] - 20 * 0.0078125 * 1.3) < 0.01);
  });

});

void describe('BrushModelRenderer._buildTurbulentFallbackLightMap', () => {
  void test('averages light at shared vertex positions across adjacent turbulent faces', () => {
    const renderer = new BrushModelRenderer();

    const sharedPos = [16, 0, 0, 0, 0, 0, 0];
    const face1 = (({
      texture: 0,
      styles: [],
      lightofs: -1,
      verts: [[0, 0, 0, 0, 0, 0, 0], sharedPos],
    } as unknown as unknown) as unknown as Face);
    const face2 = (({
      texture: 0,
      styles: [],
      lightofs: -1,
      verts: [sharedPos, [32, 0, 0, 0, 0, 0, 0]],
    } as unknown as unknown) as unknown as Face);
    const model = (({
      submodel: false,
      textures: [{ flags: 4 }], // MF_TURBULENT = 4
      * iterateFaces() { yield face1; yield face2; },
    } as unknown as unknown) as unknown as BrushModel);

    // face1 is dim, face2 is bright, both comfortably above the ambient floor derived from their
    // own mean (mean 0.7 * TURBULENT_FALLBACK_FLOOR_FRACTION 0.55 = 0.385) so the floor does not
    // interfere with this averaging-only assertion.
    renderer['_getTurbulentFallbackLight'] = (_m, face) =>
      face === face1 ? [0.5, 0.5, 0.5] : [0.9, 0.9, 0.9];

    const lightMap = renderer['_buildTurbulentFallbackLightMap'](model, new Map());

    // TURBULENT_FALLBACK_POS_QUANT = 16
    const keyShared = `${Math.round(16 * 16)}|0|0`;
    const keyLeft = '0|0|0';
    const keyRight = `${Math.round(32 * 16)}|0|0`;

    const sharedLight = lightMap.get(keyShared);
    assert(sharedLight !== undefined, 'shared vertex must appear in the map');
    assert(Math.abs(sharedLight[0] - 0.7) < 0.000001, 'shared vertex averages both faces');

    const leftLight = lightMap.get(keyLeft);
    assert(leftLight !== undefined, 'exclusive face1 vertex must appear in the map');
    assert(Math.abs(leftLight[0] - 0.5) < 0.000001, 'exclusive face1 vertex keeps face1 light');

    const rightLight = lightMap.get(keyRight);
    assert(rightLight !== undefined, 'exclusive face2 vertex must appear in the map');
    assert(Math.abs(rightLight[0] - 0.9) < 0.000001, 'exclusive face2 vertex keeps face2 light');
  });

  void test('lifts vertices with no valid samples to a fraction of the model average', () => {
    const renderer = new BrushModelRenderer();

    const sharedPos = [16, 0, 0, 0, 0, 0, 0];
    const face1 = (({
      texture: 0,
      styles: [],
      lightofs: -1,
      verts: [[0, 0, 0, 0, 0, 0, 0], sharedPos],
    } as unknown as unknown) as unknown as Face);
    const face2 = (({
      texture: 0,
      styles: [],
      lightofs: -1,
      verts: [sharedPos, [32, 0, 0, 0, 0, 0, 0]],
    } as unknown as unknown) as unknown as Face);
    const model = (({
      submodel: false,
      textures: [{ flags: 4 }], // MF_TURBULENT = 4
      * iterateFaces() { yield face1; yield face2; },
    } as unknown as unknown) as unknown as BrushModel);

    // face1 found nothing nearby (e.g. mid-lake, every probe re-hit more turbulent geometry);
    // face2 found real light. Only face2's samples feed the model average (mean 0.8), so the
    // floor is 0.8 * TURBULENT_FALLBACK_FLOOR_FRACTION 0.55 = 0.44.
    renderer['_getTurbulentFallbackLight'] = (_m, face) =>
      face === face1 ? [0.0, 0.0, 0.0] : [0.8, 0.8, 0.8];

    const lightMap = renderer['_buildTurbulentFallbackLightMap'](model, new Map());

    const keyShared = `${Math.round(16 * 16)}|0|0`;
    const keyLeft = '0|0|0';
    const keyRight = `${Math.round(32 * 16)}|0|0`;

    const leftLight = lightMap.get(keyLeft);
    assert(leftLight !== undefined, 'exclusive face1 vertex must appear in the map');
    assert(Math.abs(leftLight[0] - 0.44) < 0.000001, 'vertex with no valid samples is lifted to the floor instead of staying black');

    const sharedLight = lightMap.get(keyShared);
    assert(sharedLight !== undefined, 'shared vertex must appear in the map');
    assert(Math.abs(sharedLight[0] - 0.44) < 0.000001, 'shared vertex raw average (0.4) is still below the floor and gets lifted');

    const rightLight = lightMap.get(keyRight);
    assert(rightLight !== undefined, 'exclusive face2 vertex must appear in the map');
    assert(Math.abs(rightLight[0] - 0.8) < 0.000001, 'vertex already above the floor is left untouched');
  });

  void test('falls back to a fixed default floor when a model has no valid samples anywhere', () => {
    const renderer = new BrushModelRenderer();

    const face1 = (({
      texture: 0,
      styles: [],
      lightofs: -1,
      verts: [[0, 0, 0, 0, 0, 0, 0]],
    } as unknown as unknown) as unknown as Face);
    const model = (({
      submodel: false,
      textures: [{ flags: 4 }], // MF_TURBULENT = 4
      * iterateFaces() { yield face1; },
    } as unknown as unknown) as unknown as BrushModel);

    // No probe anywhere in the model finds real light (e.g. a fully unlit map/submodel).
    renderer['_getTurbulentFallbackLight'] = () => [0.0, 0.0, 0.0];

    const lightMap = renderer['_buildTurbulentFallbackLightMap'](model, new Map());

    const keyLeft = '0|0|0';
    const leftLight = lightMap.get(keyLeft);
    assert(leftLight !== undefined, 'vertex must appear in the map');
    // TURBULENT_FALLBACK_DEFAULT_FLOOR
    assert(Math.abs(leftLight[0] - 0.4) < 0.000001, 'falls back to the fixed default floor, not black');
  });
});

void describe('BrushModelRenderer.getWorldTurbulentChains', () => {
  void test('sorts world turbulents by tight batch bounds instead of oversized leaf bounds', () => {
    const restoreEngineMocks = installEngineMocks({
      R: {
        visframecount: 7,
        CullBox() {
          return false;
        },
      } as unknown as typeof R,
    });

    try {
      const renderer = new BrushModelRenderer();
      const chain = {
        texture: 0,
        firstVertex: 12,
        vertexCount: 6,
        mins: new Vector(96, -8, -8),
        maxs: new Vector(128, 8, 8),
        plane: null,
        leafs: [0],
      };
      const model = createRenderedWorld([{ visframe: 7, waterchain: 0, cmds: [[0, 12, 6]], bounds: [-1024, -1024, -1024, 1024, 1024, 1024] }]);
      WorldRenderState.of(model).turbulentChains[0] = [chain];

      const items = renderer.getWorldTurbulentChains(model, new Vector(0, 0, 0));

      assert.equal(items.length, 1);
      assert.equal(items[0].batch, chain);
      assert.equal(items[0].dist, 96);
    } finally {
      restoreEngineMocks();
    }
  });
});

void describe('BrushModelRenderer._buildSurfaceDisplayList', () => {
  /**
   * @returns a minimal quad-face brush model fixture
   */
  function createQuadModel(): BrushModel {
    return (({
      texinfo: [{ vecs: [[1, 0, 0, 0], [0, 1, 0, 0]], texture: 0 }],
      textures: [{ width: 64, height: 64 }],
      vertexes: [new Vector(0, 0, 0), new Vector(1, 0, 0), new Vector(1, 1, 0), new Vector(0, 1, 0)],
      edges: [null, [0, 1], [1, 2], [2, 3], [3, 0]],
      surfedges: [1, 2, 3, 4],
    } as unknown as unknown) as unknown as BrushModel);
  }

  /**
   * @param vertexNormals
   * @param vertexTangents
   * @param vertexBitangents
   * @returns a quad face carrying per-vertex FACENORMALS-style data
   */
  function createQuadFace(vertexNormals: Vector[] | null, vertexTangents: Vector[] | null, vertexBitangents: Vector[] | null): Face {
    return ({
      firstedge: 0,
      numedges: 4,
      texinfo: 0,
      sky: false,
      texturemins: [0, 0],
      light_s: 0,
      light_t: 0,
      lmshift: null,
      vertexNormals,
      vertexTangents,
      vertexBitangents,
    } as unknown as Face);
  }

  void test('carries precomputed per-vertex normal/tangent/bitangent onto each triangulated vertex', () => {
    const renderer = new BrushModelRenderer();
    const model = createQuadModel();
    const vertexNormals = [new Vector(1, 0, 0), new Vector(0, 1, 0), new Vector(0, 0, 1), new Vector(-1, 0, 0)];
    const vertexTangents = [new Vector(0, 1, 0), new Vector(0, 0, 1), new Vector(1, 0, 0), new Vector(0, -1, 0)];
    const vertexBitangents = [new Vector(0, 0, 1), new Vector(1, 0, 0), new Vector(0, 1, 0), new Vector(0, 0, -1)];
    const face = createQuadFace(vertexNormals, vertexTangents, vertexBitangents);

    renderer._buildSurfaceDisplayList(model, face);

    // Quad (4 edges) triangulates into 6 fan vertices: [v0, v1, v2, v0, v2, v3].
    assert.equal(face.verts!.length, 6);
    const edgeIndexPerTriangulatedVertex = [0, 1, 2, 0, 2, 3];

    for (let k = 0; k < face.verts!.length; k++) {
      const vert = face.verts![k];
      const edgeIndex = edgeIndexPerTriangulatedVertex[k];
      assert.deepEqual(vert.slice(7, 10), [...vertexNormals[edgeIndex]]);
      assert.deepEqual(vert.slice(10, 13), [...vertexTangents[edgeIndex]]);
      assert.deepEqual(vert.slice(13, 16), [...vertexBitangents[edgeIndex]]);
    }

    // The two triangulated occurrences of the shared vertex (index 2) reuse the same array.
    assert.equal(face.verts![2], face.verts![4]);
  });

  void test('leaves normal/tangent/bitangent slots unset when the face has no FACENORMALS data', () => {
    const renderer = new BrushModelRenderer();
    const model = createQuadModel();
    const face = createQuadFace(null, null, null);

    renderer._buildSurfaceDisplayList(model, face);

    for (const vert of face.verts!) {
      assert.equal(vert.length, 7);
    }
  });
});

void describe('SimpleSkyBox.shutdown', () => {
  void test('does not free shared sky face textures', () => {
    const skybox = new SimpleSkyBox(({ cmds: null, skychain: 0 } as unknown as BrushModel));
    const frees: string[] = [];
    const wraps: string[] = [];
    const makeTexture = (name: string) => ({
      wrapClamped() {
        wraps.push(name);
      },
      free() {
        frees.push(name);
      },
    } as unknown as GLTexture);

    skybox.setSkyTextures(
      makeTexture('front'),
      makeTexture('back'),
      makeTexture('left'),
      makeTexture('right'),
      makeTexture('up'),
      makeTexture('down'),
    );

    assert.deepEqual(wraps, ['front', 'back', 'left', 'right', 'up', 'down']);

    skybox.shutdown();

    assert.deepEqual(frees, []);
  });
});

void describe('BrushModelRenderer.ResolveLiquidRefraction', () => {
  void test('is off for a map that does not ask for it', () => {
    assert.equal(BrushModelRenderer.ResolveLiquidRefraction(undefined, 1.0), 0.0);
  });

  void test('takes the strength of the map, scaled by the player', () => {
    assert.equal(BrushModelRenderer.ResolveLiquidRefraction('1', 1.0), 1.0);
    assert.equal(BrushModelRenderer.ResolveLiquidRefraction('0.5', 2.0), 1.0);
  });

  void test('is off when the player turned it off, whatever the map asks for', () => {
    assert.equal(BrushModelRenderer.ResolveLiquidRefraction('1', 0.0), 0.0);
  });

  void test('is off for a value that is not a positive number', () => {
    assert.equal(BrushModelRenderer.ResolveLiquidRefraction('0', 1.0), 0.0);
    assert.equal(BrushModelRenderer.ResolveLiquidRefraction('-1', 1.0), 0.0);
    assert.equal(BrushModelRenderer.ResolveLiquidRefraction('yes', 1.0), 0.0);
  });
});

void describe('BrushModelRenderer.ResolveLiquidReflection and LiquidReflectance', () => {
  const material = (reflectivity: number | null): BaseMaterial => ({ reflectivity }) as BaseMaterial;

  void test('is off for a map that does not ask for it, or a value that is not a positive number', () => {
    assert.equal(BrushModelRenderer.ResolveLiquidReflection(undefined), 0.0);
    assert.equal(BrushModelRenderer.ResolveLiquidReflection('0'), 0.0);
    assert.equal(BrushModelRenderer.ResolveLiquidReflection('-1'), 0.0);
    assert.equal(BrushModelRenderer.ResolveLiquidReflection('water'), 0.0);
  });

  void test('takes the strength of the map', () => {
    assert.equal(BrushModelRenderer.ResolveLiquidReflection('2'), 2.0);
  });

  void test('the map strength scales the F0 of water', () => {
    assert.equal(BrushModelRenderer.LiquidReflectance(material(null), 1.0, true), 0.02);
    assert.equal(BrushModelRenderer.LiquidReflectance(material(null), 2.0, true), 0.04);
    assert.equal(BrushModelRenderer.LiquidReflectance(material(null), 0.0, true), 0.0);
  });

  void test('a material reflectivity replaces the map, 0 turns it off even for a map that asks', () => {
    assert.equal(BrushModelRenderer.LiquidReflectance(material(0.3), 0.0, true), 0.3);
    assert.equal(BrushModelRenderer.LiquidReflectance(material(0.3), 1.0, true), 0.3);
    assert.equal(BrushModelRenderer.LiquidReflectance(material(0.0), 1.0, true), 0.0);
  });

  void test('nothing reflects when probes are off', () => {
    assert.equal(BrushModelRenderer.LiquidReflectance(material(0.3), 1.0, false), 0.0);
  });
});

void describe('BrushModelRenderer liquids of brush entities', () => {
  const worldspawn = createBrushEntity(null);
  let restores: Array<() => void> = [];

  beforeEach(() => {
    restores = [
      patchMembers(rendererCvars, { refraction: { value: 1 }, refractionDistance: { value: 1024 }, drawturbulents: { value: 1 } }),
      patchMembers(clientRuntimeState, { clientEntities: { getEntity: () => worldspawn } }),
      patchMembers(PostProcess, { active: true }),
      patchMembers(Camera, { CullBox: () => false }),
    ];
  });

  afterEach(() => {
    for (const restore of restores.reverse()) {
      restore();
    }
  });

  /**
   * Builds a world whose worldspawn may ask for refraction.
   * @param waterrefraction The `_qs_waterrefraction` value, `undefined` for none.
   * @returns The world model.
   */
  function createWorld(waterrefraction: string | undefined): BrushModel {
    const world = new BrushModel('maps/test.bsp');

    world.worldspawnInfo._qs_waterrefraction = waterrefraction;

    return world;
  }

  /**
   * Builds an inline brush model with one chain per material.
   * @param flags The flags of each chain's material.
   * @returns The model.
   */
  function createEntityModel(...flags: MaterialFlags[]): BrushModel {
    const model = new BrushModel('*1');

    model.submodel = true;
    for (let i = 0; i < flags.length; i++) {
      const material = new BaseMaterial(`texture${i}`, 64, 64);
      material.flags = flags[i];
      model.textures.push(material);
      model.chains.push([i, 0, 6]);
    }

    return model;
  }

  /**
   * Builds the part of a brush entity the renderer reads.
   * @param model The model it draws.
   * @param alpha How opaque it is.
   * @returns The entity.
   */
  function createEntity(model: BrushModel, alpha: number): ClientEdict {
    return createBrushEntity(model, { alpha });
  }

  void test('an opaque entity with water is drawn in the transparent pass, nothing else draws its liquids', () => {
    const renderer = new BrushModelRenderer();
    const model = createEntityModel(MaterialFlags.MF_NONE, MaterialFlags.MF_TURBULENT);

    assert(renderer.rendersTransparentPass(model, createEntity(model, 1.0)));
  });

  void test('an opaque entity without liquids or glass stays out of the transparent pass', () => {
    const renderer = new BrushModelRenderer();
    const model = createEntityModel(MaterialFlags.MF_NONE);

    assert(!renderer.rendersTransparentPass(model, createEntity(model, 1.0)));
  });

  void test('translucent water of an entity refracts when the map asks for it', () => {
    const renderer = new BrushModelRenderer();
    const model = createEntityModel(MaterialFlags.MF_TURBULENT);

    renderer.prepareRefraction(createWorld('1'));

    assert(renderer.refractionOfEntity(model, createEntity(model, 0.5)));
  });

  void test('opaque water does not refract, it shows nothing behind it', () => {
    const renderer = new BrushModelRenderer();
    const model = createEntityModel(MaterialFlags.MF_TURBULENT);

    renderer.prepareRefraction(createWorld('1'));

    assert(!renderer.refractionOfEntity(model, createEntity(model, 1.0)));
  });

  void test('a translucent entity without liquids does not refract', () => {
    const renderer = new BrushModelRenderer();
    const model = createEntityModel(MaterialFlags.MF_TRANSPARENT);

    renderer.prepareRefraction(createWorld('1'));

    assert(!renderer.refractionOfEntity(model, createEntity(model, 0.5)));
  });

  void test('nothing refracts on a map that does not ask for it', () => {
    const renderer = new BrushModelRenderer();
    const model = createEntityModel(MaterialFlags.MF_TURBULENT);

    renderer.prepareRefraction(createWorld(undefined));

    assert(!renderer.refractionOfEntity(model, createEntity(model, 0.5)));
  });

  void test('nothing refracts without the scene capture, there is no copy of the scene to sample', () => {
    const renderer = new BrushModelRenderer();
    const model = createEntityModel(MaterialFlags.MF_TURBULENT);

    PostProcess.active = false;
    renderer.prepareRefraction(createWorld('1'));

    assert(!renderer.refractionOfEntity(model, createEntity(model, 0.5)));
  });

  /**
   * Builds a world with one water chain, made translucent by the map or not.
   * @param wateralpha The `_wateralpha` value, `undefined` for opaque water.
   * @returns The world and its water chain.
   */
  function createWaterWorld(wateralpha: string | undefined): { world: BrushModel; chain: WorldSurfaceBatch } {
    const world = createWorld('1');
    const water = new BaseMaterial('*water1', 64, 64);

    water.flags = MaterialFlags.MF_TURBULENT;
    world.textures.push(water);
    world.worldspawnInfo._wateralpha = wateralpha;

    return { world, chain: { texture: 0, firstVertex: 0, vertexCount: 6, mins: new Vector(), maxs: new Vector(), plane: null, leafs: [] } };
  }

  void test('world water the map makes translucent refracts', () => {
    const renderer = new BrushModelRenderer();
    const { world, chain } = createWaterWorld('0.5');
    const restore = patchMembers(clientRuntimeState, { worldmodel: world });

    try {
      renderer.prepareRefraction(world);

      assert(renderer.refractionOfWorldTurbulentChain(world, chain));
    } finally {
      restore();
    }
  });

  void test('opaque world water does not refract', () => {
    const renderer = new BrushModelRenderer();
    const { world, chain } = createWaterWorld(undefined);
    const restore = patchMembers(clientRuntimeState, { worldmodel: world });

    try {
      renderer.prepareRefraction(world);

      assert(!renderer.refractionOfWorldTurbulentChain(world, chain));
    } finally {
      restore();
    }
  });

  void test('an entity marches the screen with a liquid that reflects, not with plain glass or water', () => {
    // every brush entity asked for the picture of the forward march, a door without glass too: 1.9 ms at 1080p
    const renderer = new BrushModelRenderer();
    const pane = createEntityModel(MaterialFlags.MF_TRANSPARENT);
    const water = createEntityModel(MaterialFlags.MF_TURBULENT);
    const world = createWorld(undefined);

    restores.push(patchMembers(clientRuntimeState, { worldmodel: world }), patchMembers(rendererCvars, { envProbe: { value: 1 } }));
    renderer.prepareRefraction(world);

    assert(!renderer.entityMarchesScreen(pane, createEntity(pane, 1.0)));
    assert(!renderer.entityMarchesScreen(water, createEntity(water, 1.0)));

    world.worldspawnInfo._qs_waterreflection = '1';

    assert(renderer.entityMarchesScreen(water, createEntity(water, 1.0)));
  });

  // R9a: over a planar reflection the march replaced the mirror image with streaks, and its picture cost 1 to 2 ms
  void test('the glass of an entity\'s plane does not march where that plane has a planar reflection, the plane where the entity puts it', () => {
    const renderer = new BrushModelRenderer();
    const glass = createEntityModel(MaterialFlags.MF_NONE, MaterialFlags.MF_TRANSPARENT | MaterialFlags.MF_REFRACT);
    const world = createWorld(undefined);
    const origin = new Vector(100, 0, 0);
    const pane = createBrushEntity(glass, { origin });
    let pictured = 108;

    // the glass chain lies on x = 8 in the model, x = 108 where the entity is, and reflects the picture of its plane
    (glass.textures[1] as BaseMaterial).mirrorDistort = 1;
    glass.chains[1].push(0);
    glass.chainPlanes.push(new Plane(new Vector(1, 0, 0), 8));
    glass.chainPlaneBounds.push({ mins: new Vector(8, 0, 0), maxs: new Vector(8, 64, 64) });
    restores.push(
      patchMembers(clientRuntimeState, { worldmodel: world }),
      patchMembers(rendererCvars, { envProbe: { value: 1 } }),
      patchMembers(PlanarReflections, { pictureCovers: (plane: Plane) => plane.normal[0] === 1 && plane.dist === pictured }),
    );
    renderer.prepareRefraction(world);

    const plane = createGlassPlane(pane, glass);

    assert(!renderer.entityGlassPlaneMarchesScreen(plane, 100));

    pictured = 8;

    assert(renderer.entityGlassPlaneMarchesScreen(plane, 100));
  });

  void test('glass without the mirrorDistort key marches over a plane that has a picture: the picture is not its reflection', () => {
    // refracting glass is on a plane only to be drawn per plane; a coplanar mirror's picture must not stop its march
    const renderer = new BrushModelRenderer();
    const glass = createEntityModel(MaterialFlags.MF_TRANSPARENT | MaterialFlags.MF_REFRACT);
    const world = createWorld(undefined);
    const origin = new Vector();
    const pane = createBrushEntity(glass, { origin });

    glass.chains[0].push(0);
    glass.chainPlanes.push(new Plane(new Vector(1, 0, 0), 8));
    restores.push(
      patchMembers(clientRuntimeState, { worldmodel: world }),
      patchMembers(rendererCvars, { envProbe: { value: 1 } }),
      patchMembers(PlanarReflections, { pictureCovers: () => true }),
    );
    renderer.prepareRefraction(world);

    assert(renderer.entityGlassPlaneMarchesScreen(createGlassPlane(pane, glass), 100));
  });

  void test('nothing refracts after the pass, a draw outside it must not sample its copies', () => {
    const renderer = new BrushModelRenderer();
    const model = createEntityModel(MaterialFlags.MF_TURBULENT);

    renderer.prepareRefraction(createWorld('1'));
    renderer.prepareRefraction(null);

    assert(!renderer.refractionOfEntity(model, createEntity(model, 0.5)));
  });
});

void describe('BrushModelRenderer world liquids listed by several leafs', () => {
  let restoreContext: () => void = () => undefined;
  let recording = createRecordingContext();

  beforeEach(() => {
    recording = createRecordingContext();
    restoreContext = installGlContext(recording.gl);
  });

  afterEach(() => {
    restoreContext();
  });

  /**
   * Builds a horizontal BSP plane, normal up.
   * @param z Its height.
   * @returns The plane.
   */
  function createHorizontalPlane(z: number): Plane {
    return new Plane(new Vector(0, 0, 1), z);
  }

  /**
   * Builds a world of liquid faces and builds its display lists.
   * @param faces The faces, all of one liquid texture.
   * @param leafFaces The faces each leaf lists, by index.
   * @returns The world, after its display lists were built.
   */
  function buildWorldOf(faces: Face[], leafFaces: number[][]): BrushModel {
    const water = new BaseMaterial('*water1', 64, 64);
    water.flags = MaterialFlags.MF_TURBULENT;

    let firstMarkSurface = 0;
    const leafs = leafFaces.map((listed) => {
      const leaf = { firstMarkSurface, numMarkSurfaces: listed.length };

      firstMarkSurface += listed.length;
      return leaf;
    });
    const model = createRenderedWorld(leafs, {
      textures: [water],
      faces,
      marksurfaces: leafFaces.flat(),
      firstface: 0,
      numfaces: faces.length,
    });
    const renderer = new BrushModelRenderer();

    renderer['_getTurbulentFallbackLight'] = () => [0.5, 0.5, 0.5];
    renderer['_buildWorldModelDisplayLists'](model);

    return model;
  }

  /**
   * Builds a world of three leafs: the surface face is listed by leaf 0 (air) and leaf 1 (water), as Quake lists a
   * face in every leaf it borders, and the bottom face only by leaf 2.
   * @returns The world, after its display lists were built.
   */
  function buildWorld(): BrushModel {
    return buildWorldOf([createFlatFace(0, createHorizontalPlane(0)), createFlatFace(0, createHorizontalPlane(-64))], [[0], [0], [1]]);
  }

  void test('every liquid vertex carries the face normal in the bitangent slot, after the dlight coordinates', () => {
    buildWorld();

    const data = recording.invocations('bufferData').map((call) => call[1]).find((value) => value instanceof Float32Array) as Float32Array;
    const strideFloats = 20;

    assert.equal(data.length, 6 * strideFloats);

    for (let vertex = 0; vertex < 6; vertex++) {
      const base = vertex * strideFloats;

      // tangent slot: dlight coordinates and the lightmap flag, bitangent slot: the face normal
      assert.deepEqual([...data.subarray(base + 14, base + 17)], [0, 0, 0]);
      assert.deepEqual([...data.subarray(base + 17, base + 20)], [0, 0, 1]);
    }
  });

  void test('a face listed by two leafs is packed once, and both leafs refer to the same batch', () => {
    const state = WorldRenderState.of(buildWorld());

    assert.equal(state.turbulentChains[0].length, 1);
    assert.equal(state.turbulentChains[0][0], state.turbulentChains[1][0]);
    assert.equal(state.turbulentChains[0][0].vertexCount, 3);
    assert.notEqual(state.turbulentChains[2][0], state.turbulentChains[0][0]);
    // the bottom face follows the surface face in the buffer, it was not packed a second time in between
    assert.equal(state.turbulentChains[2][0].firstVertex, 3);
  });

  void test('a batch is drawn once when several of the leafs that list it are visible', () => {
    const model = buildWorld();
    const state = WorldRenderState.of(model);
    const restore = patchMembers(Camera, { CullBox: () => false });

    try {
      state.visibleLeafs.push(0, 1, 2);

      const items = new BrushModelRenderer().getWorldTurbulentChains(model, new Vector(0, 0, 0));

      assert.equal(items.length, 2);
      assert.notEqual(items[0].batch, items[1].batch);
    } finally {
      restore();
    }
  });

  void test('liquids at two heights are two planes, one height in two rooms is one plane', () => {
    // a planar reflection is rendered per plane: two pools at one height share one render, as the BSP gives their
    // faces one plane, and a pool below them needs its own
    const level = createHorizontalPlane(0);
    const state = WorldRenderState.of(buildWorldOf([
      createFlatFace(0, level),
      createFlatFace(0, level),
      createFlatFace(0, createHorizontalPlane(-32)),
    ], [[0], [1], [2]]));
    const [first, second, lower] = [state.turbulentChains[0][0], state.turbulentChains[1][0], state.turbulentChains[2][0]];

    assert.notEqual(first, second);
    assert.equal(first.plane, second.plane);
    assert.notEqual(lower.plane, first.plane);
    assert.deepEqual([[...first.plane!.normal], first.plane!.dist], [[0, 0, 1], 0]);
    assert.deepEqual([[...lower.plane!.normal], lower.plane!.dist], [[0, 0, 1], -32]);
  });

  void test('the top and the underside of a liquid are two batches on planes facing apart', () => {
    // both faces lie on one BSP plane and are listed by the same leafs; a reflection of the air is wrong under water
    const level = createHorizontalPlane(16);
    const state = WorldRenderState.of(buildWorldOf([createFlatFace(0, level), createFlatFace(0, level, true)], [[0, 1], [0, 1]]));
    const [top, underside] = state.turbulentChains[0];

    assert.equal(state.turbulentChains[0].length, 2);
    assert.deepEqual([[...top.plane!.normal], top.plane!.dist, top.vertexCount], [[0, 0, 1], 16, 3]);
    // + 0 folds the -0 of a negated 0 into 0
    assert.deepEqual([[...underside.plane!.normal].map((value) => value + 0), underside.plane!.dist, underside.vertexCount], [[0, 0, -1], -16, 3]);
    // the BSP's own plane is shared with collision and must not be turned around
    assert.deepEqual([[...level.normal], level.dist], [[0, 0, 1], 16]);
  });

  void test('a face on a leaf boundary is drawn when only the other leaf is visible', () => {
    const model = buildWorld();
    const state = WorldRenderState.of(model);
    const restore = patchMembers(Camera, { CullBox: () => false });

    try {
      state.visibleLeafs.push(1);

      const items = new BrushModelRenderer().getWorldTurbulentChains(model, new Vector(0, 0, 0));

      assert.equal(items.length, 1);
      assert.equal(items[0].batch, state.turbulentChains[0][0]);
    } finally {
      restore();
    }
  });
});

void describe('BrushModelRenderer translucent world surfaces', () => {
  let restoreContext: () => void = () => undefined;
  let restores: Array<() => void> = [];

  beforeEach(() => {
    const recording = createRecordingContext();
    restoreContext = installGlContext(recording.gl);
    restores = [
      patchMembers(rendererCvars, { refraction: { value: 1 } }),
      patchMembers(PostProcess, { active: true }),
      patchMembers(Camera, { CullBox: () => false }),
    ];
  });

  afterEach(() => {
    for (const restore of restores.reverse()) {
      restore();
    }
    restoreContext();
  });

  /**
   * Builds a material.
   * @param name Its name.
   * @param flags Its flags.
   * @returns The material.
   */
  function createMaterial(name: string, flags: MaterialFlags): BaseMaterial {
    const material = new BaseMaterial(name, 64, 64);
    material.flags = flags;
    return material;
  }

  /**
   * Builds a world of two leafs with a floor in leaf 0, a fence and a window listed by both leafs (they sit on the
   * boundary), and builds its display lists.
   * @returns The world.
   */
  function buildWorld(): BrushModel {
    const model = createRenderedWorld([
      { firstMarkSurface: 0, numMarkSurfaces: 3 },
      { firstMarkSurface: 3, numMarkSurfaces: 2 },
    ], {
      textures: [
        createMaterial('floor', MaterialFlags.MF_NONE),
        createMaterial('{fence', MaterialFlags.MF_TRANSPARENT),
        createMaterial('window', MaterialFlags.MF_TRANSPARENT | MaterialFlags.MF_REFRACT),
      ],
      faces: [createFlatFace(0, 0), createFlatFace(1, 32), createFlatFace(2, 64)],
      marksurfaces: [0, 1, 2, 1, 2],
      firstface: 0,
      numfaces: 3,
    });

    new BrushModelRenderer()['_buildWorldModelDisplayLists'](model);

    return model;
  }

  void test('translucent surfaces are not among the chains the opaque and shadow passes draw', () => {
    const state = WorldRenderState.of(buildWorld());

    assert.deepEqual(state.cmds[0].map((chain) => chain[0]), [0]);
    assert.equal(state.skychains[0], 1);
    assert.deepEqual(state.cmds[1], []);
  });

  void test('a translucent face listed by two leafs is one batch both leafs refer to', () => {
    const state = WorldRenderState.of(buildWorld());

    assert.equal(state.transparentBatches[0].length, 2);
    assert.equal(state.transparentBatches[0][0], state.transparentBatches[1][0]);
    assert.equal(state.transparentBatches[0][1], state.transparentBatches[1][1]);
  });

  void test('a translucent batch is drawn once when both leafs are visible', () => {
    const model = buildWorld();

    WorldRenderState.of(model).visibleLeafs.push(0, 1);

    const items = new BrushModelRenderer().getWorldTransparentBatches(model, new Vector(0, 0, 0));

    assert.deepEqual(items.map((item) => item.batch.texture).sort(), [1, 2]);
  });

  void test('a window refracts while refraction is on, a fence never does', () => {
    const model = buildWorld();
    const renderer = new BrushModelRenderer();
    const [fence, window] = WorldRenderState.of(model).transparentBatches[0];

    renderer.prepareRefraction(model);

    assert(!renderer.refractionOfWorldBatch(model, fence));
    assert(renderer.refractionOfWorldBatch(model, window));
  });

  void test('a window does not refract when the player turned refraction off', () => {
    const model = buildWorld();
    const renderer = new BrushModelRenderer();
    const window = WorldRenderState.of(model).transparentBatches[0][1];

    restores.push(patchMembers(rendererCvars, { refraction: { value: 0 } }));
    renderer.prepareRefraction(model);

    assert(!renderer.refractionOfWorldBatch(model, window));
  });
});

void describe('BrushModelRenderer glass of brush entities', () => {
  let restores: Array<() => void> = [];

  beforeEach(() => {
    restores = [
      patchMembers(rendererCvars, { refraction: { value: 1 }, drawturbulents: { value: 1 } }),
      patchMembers(PostProcess, { active: true }),
    ];
  });

  afterEach(() => {
    for (const restore of restores.reverse()) {
      restore();
    }
  });

  /**
   * Builds an inline brush model with one chain of a material, on a plane as the display lists put refracting glass.
   * @param flags The material's flags.
   * @returns The model.
   */
  function createModel(flags: MaterialFlags): BrushModel {
    const model = new BrushModel('*1');
    const material = new BaseMaterial('window', 64, 64);

    material.flags = flags;
    model.submodel = true;
    model.textures.push(material);
    model.chains.push([0, 0, 6, 0]);
    model.chainPlanes.push(new Plane(new Vector(1, 0, 0), 8));

    return model;
  }

  /**
   * @returns The entity's glass plane, with an entity as translucent as given.
   */
  function glassOf(model: BrushModel, alpha: number): EntityGlassPlane {
    return createGlassPlane(createBrushEntity(model, { alpha }), model);
  }

  /**
   * Prepares a renderer for a pass on a map that does not ask its liquids to refract: glass refracts anyway.
   * @returns The renderer.
   */
  function createRenderer(): BrushModelRenderer {
    const renderer = new BrushModelRenderer();

    renderer.prepareRefraction(new BrushModel('maps/test.bsp'));

    return renderer;
  }

  void test('translucent glass of an opaque entity refracts', () => {
    const model = createModel(MaterialFlags.MF_TRANSPARENT | MaterialFlags.MF_REFRACT);

    assert(createRenderer().refractionOfEntityGlassPlane(glassOf(model, 1.0)) > 0);
  });

  void test('an opaque refracting material refracts only when the entity is translucent', () => {
    const model = createModel(MaterialFlags.MF_REFRACT);
    const renderer = createRenderer();

    assert.equal(renderer.refractionOfEntityGlassPlane(glassOf(model, 1.0)), 0);
    assert(renderer.refractionOfEntityGlassPlane(glassOf(model, 0.5)) > 0);
  });
});

void describe('BrushModelRenderer.getEntityScreenBounds', () => {
  const out = { x0: -1, y0: -1, x1: -1, y1: -1 };
  let boxes: Vector[][] = [];
  let restore = (): void => {};

  beforeEach(() => {
    boxes = [];
    restore = patchMembers(Camera, {
      ScreenBounds(mins: Vector, maxs: Vector, rect: typeof out) {
        boxes.push([mins.copy(), maxs.copy()]);
        Object.assign(rect, { x0: 0.25, y0: 0.25, x1: 0.75, y1: 0.75 });
      },
    });
  });

  afterEach(() => {
    restore();
  });

  /**
   * Builds an inline window that stands 100 units down +x at rest.
   * @returns The model.
   */
  function createWindow(): BrushModel {
    const model = new BrushModel('*1');

    model.submodel = true;
    model.mins = new Vector(100, -32, -32);
    model.maxs = new Vector(108, 32, 32);

    return model;
  }

  /**
   * Builds the part of an entity the method reads.
   * @param origin Where the server last said it is.
   * @param drawnAt Where it is drawn right now, between two server frames.
   * @param angles How it is turned.
   * @returns The entity.
   */
  function createEntity(origin: Vector, drawnAt: Vector, angles = new Vector()): ClientEdict {
    return { origin, worldOrigin: origin, lerp: { origin: drawnAt, angles } } as unknown as ClientEdict;
  }

  // The draw uses lerp.origin. A pane on a moving door is between two server positions, and a copy made for where the
  // server said it is would miss the pane by the width of the difference: a seam of last frame's pixels along it.
  void test('uses where a moving pane is drawn, not where the server said it is', () => {
    new BrushModelRenderer().getEntityScreenBounds(createWindow(), createEntity(new Vector(0, 0, 0), new Vector(0, 40, 0)), out);

    assert.deepEqual([...boxes[0][0]], [100, 8, -32]);
    assert.deepEqual([...boxes[0][1]], [108, 72, 32]);
  });

  void test('covers the whole view for a turned inline model, its bounds are those of its vertices at rest', () => {
    new BrushModelRenderer().getEntityScreenBounds(createWindow(), createEntity(new Vector(), new Vector(), new Vector(0, 45, 0)), out);

    assert.equal(boxes.length, 0);
    assert.deepEqual(out, { x0: 0, y0: 0, x1: 1, y1: 1 });
  });

  void test('keeps the bounds of a turned model that is bounded by its radius, that holds at any angle', () => {
    const model = new BrushModel('maps/b_batt0.bsp');

    model.radius = 16;
    new BrushModelRenderer().getEntityScreenBounds(model, createEntity(new Vector(), new Vector(), new Vector(0, 45, 0)), out);

    assert.deepEqual([...boxes[0][0]], [-16, -16, -16]);
    assert.deepEqual([...boxes[0][1]], [16, 16, 16]);
  });
});

const CHAIN: WorldSurfaceBatch = { texture: 0, firstVertex: 0, vertexCount: 6, mins: new Vector(), maxs: new Vector(), plane: null, leafs: [] };

/**
 * Builds a world with one chain of a material.
 * @param material The material of the chain.
 * @returns The world.
 */
function createWaterWorld(material: BaseMaterial): BrushModel {
  const world = new BrushModel('maps/test.bsp');

  world.textures.push(material);

  return world;
}

void describe('BrushModelRenderer refraction asked for by a material', () => {
  let restoreContext: () => void = () => undefined;
  const worldspawn = createBrushEntity(null);
  const program = { uAlpha: 'uAlpha', uWaterFogDensity: 'uWaterFogDensity', uRefraction: 'uRefraction', uReflection: 'uReflection' } as unknown as GLProgramInfo;
  let recording = createRecordingContext();
  let restores: Array<() => void> = [];

  /**
   * Starts a pass on a world whose worldspawn may ask its liquids to refract.
   * @param waterrefraction The `_qs_waterrefraction` value, `undefined` for none.
   * @param scale The player's `r_refraction`.
   * @returns The renderer, in the pass.
   */
  function beginPass(waterrefraction: string | undefined, scale = 1.0): BrushModelRenderer {
    const world = new BrushModel('maps/test.bsp');
    const renderer = new BrushModelRenderer();

    world.worldspawnInfo._qs_waterrefraction = waterrefraction;
    restores.push(patchMembers(rendererCvars, { refraction: { value: scale }, drawturbulents: { value: 1 }, refractionDistance: { value: 1024 }, envProbe: { value: 1 } }));
    renderer.prepareRefraction(world);

    return renderer;
  }

  /**
   * Builds a material.
   * @param flags Its flags.
   * @param alpha How opaque it is.
   * @param refraction Its own refraction strength.
   * @returns The material.
   */
  function createMaterial(flags: MaterialFlags, alpha: number | null, refraction: number | null): BaseMaterial {
    const material = new BaseMaterial('*water1', 64, 64);

    material.flags = flags;
    material.alpha = alpha;
    material.refraction = refraction;

    return material;
  }

  /**
   * Draws a liquid of the world and reads the refraction strength the shader got.
   * @returns The strength, `null` when none was set.
   */
  function drawStrength(renderer: BrushModelRenderer, material: BaseMaterial): number | null {
    MaterialBinder.Emit(material, worldspawn);
    recording.log.length = 0;
    renderer._setTurbulentDrawUniforms(program, material, renderer._getTurbulentMaterialAlpha(material, worldspawn));

    const calls = recording.calls('uniform1f').filter((call) => call.includes('uRefraction'));

    return calls.length === 0 ? null : Number.parseFloat(calls[0].split(',')[1]);
  }

  beforeEach(() => {
    recording = createRecordingContext();
    restoreContext = installGlContext(recording.gl);
    restores = [
      patchMembers(clientRuntimeState, { clientEntities: { getEntity: () => worldspawn }, worldmodel: null, time: 0 }),
      patchMembers(PostProcess, { active: true }),
    ];
  });

  afterEach(() => {
    for (const restore of restores.reverse()) {
      restore();
    }
    restoreContext();
  });

  /**
   * Draws a liquid of a map and reads the reflectance the shader got.
   * @param waterreflection The map's `_qs_waterreflection`, `undefined` for none.
   * @param reflectivity The material's own reflectivity.
   * @param probes The `r_envprobe` value.
   * @returns F0, `null` when none was set.
   */
  function drawReflectance(waterreflection: string | undefined, reflectivity: number | null, probes = 1): number | null {
    const world = new BrushModel('maps/test.bsp');
    const material = createMaterial(MaterialFlags.MF_TURBULENT, 1.0, null);

    world.worldspawnInfo._qs_waterreflection = waterreflection;
    material.reflectivity = reflectivity;
    restores.push(patchMembers(clientRuntimeState, { worldmodel: world }));
    restores.push(patchMembers(rendererCvars, { envProbe: { value: probes } }));
    MaterialBinder.Emit(material, worldspawn);
    recording.log.length = 0;
    new BrushModelRenderer()._setTurbulentDrawUniforms(program, material, 1.0);

    const calls = recording.calls('uniform1f').filter((call) => call.includes('uReflection'));

    return calls.length === 0 ? null : Number.parseFloat(calls[0].split(',')[1]);
  }

  void test('a liquid reflects only where the map or its material asks, and not with probes off', () => {
    assert.equal(drawReflectance(undefined, null), 0.0);
    assert.equal(drawReflectance('1', null), 0.02);
    assert.equal(drawReflectance(undefined, 0.1), 0.1);
    assert.equal(drawReflectance('1', 0.0), 0.0);
    assert.equal(drawReflectance('1', 0.1, 0), 0.0);
  });

  void test('a liquid takes the strength of the map, scaled by the player', () => {
    const renderer = beginPass('2', 0.5);

    assert.equal(drawStrength(renderer, createMaterial(MaterialFlags.MF_TURBULENT, 0.5, null)), 1.0);
  });

  void test('a liquid with a strength of its own ignores the map, and the player still scales it', () => {
    const renderer = beginPass('2', 0.5);

    assert.equal(drawStrength(renderer, createMaterial(MaterialFlags.MF_TURBULENT, 0.5, 0.6)), 0.3);
  });

  void test('a liquid with a strength of 0 does not refract on a map that asks for it', () => {
    const renderer = beginPass('2');
    const material = createMaterial(MaterialFlags.MF_TURBULENT, 0.5, 0);

    assert.equal(drawStrength(renderer, material), 0.0);
    assert(!renderer.refractionOfWorldTurbulentChain(createWaterWorld(material), CHAIN));
  });

  void test('MF_REFRACT makes a liquid refract on a map that does not ask, at strength 1', () => {
    const renderer = beginPass(undefined);
    const material = createMaterial(MaterialFlags.MF_TURBULENT | MaterialFlags.MF_REFRACT, 0.5, null);

    assert.equal(drawStrength(renderer, material), 1.0);
    assert(renderer.refractionOfWorldTurbulentChain(createWaterWorld(material), CHAIN));
  });

  void test('a liquid that is not marked does not refract on a map that does not ask', () => {
    const renderer = beginPass(undefined);
    const material = createMaterial(MaterialFlags.MF_TURBULENT, 0.5, null);

    assert.equal(drawStrength(renderer, material), 0.0);
    assert(!renderer.refractionOfWorldTurbulentChain(createWaterWorld(material), CHAIN));
  });

  void test('an opaque liquid does not refract whatever it asks for', () => {
    const renderer = beginPass('1');
    const material = createMaterial(MaterialFlags.MF_TURBULENT | MaterialFlags.MF_REFRACT, null, 2.0);

    assert.equal(drawStrength(renderer, material), 0.0);
    assert(!renderer.refractionOfWorldTurbulentChain(createWaterWorld(material), CHAIN));
  });

  void test('the alpha of the material makes a liquid translucent without a key on the map', () => {
    const renderer = beginPass('1');

    assert(renderer.refractionOfWorldTurbulentChain(createWaterWorld(createMaterial(MaterialFlags.MF_TURBULENT, 0.4, null)), CHAIN));
  });

  void test('a refraction strength alone makes glass refract, the flag is not needed', () => {
    const renderer = beginPass(undefined);
    const model = new BrushModel('*1');
    const glass = createMaterial(MaterialFlags.MF_TRANSPARENT, 0.5, 0.5);

    model.submodel = true;
    model.textures.push(glass);
    model.chains.push([0, 0, 6, 0]);
    model.chainPlanes.push(new Plane(new Vector(1, 0, 0), 8));

    const pane = createGlassPlane(createBrushEntity(model), model);

    assert(renderer.refractionOfEntityGlassPlane(pane) > 0);

    glass.refraction = 0;

    assert.equal(renderer.refractionOfEntityGlassPlane(pane), 0);
  });

  void test('a glass plane answers with its strongest glass, which decides how far its copy has to reach', () => {
    const renderer = beginPass(undefined);
    const model = new BrushModel('*1');

    model.submodel = true;
    model.textures.push(createMaterial(MaterialFlags.MF_TRANSPARENT, 1.0, 0.5), createMaterial(MaterialFlags.MF_TRANSPARENT, 1.0, 2.0));
    model.chains.push([0, 0, 6, 0], [1, 6, 6, 0]);
    model.chainPlanes.push(new Plane(new Vector(1, 0, 0), 8));

    assert.equal(renderer.refractionOfEntityGlassPlane(createGlassPlane(createBrushEntity(model), model)), 2.0);
  });

  void test('an entity answers with its strongest liquid that is drawn translucent', () => {
    const renderer = beginPass(undefined);
    const model = new BrushModel('*1');

    model.submodel = true;
    model.textures.push(
      createMaterial(MaterialFlags.MF_TURBULENT, 1.0, 2.0),
      createMaterial(MaterialFlags.MF_TURBULENT, 0.5, 0.5),
      createMaterial(MaterialFlags.MF_TURBULENT, 0.5, 1.5),
    );
    model.chains.push([0, 0, 6], [1, 6, 6], [2, 12, 6]);

    assert.equal(renderer.refractionOfEntity(model, createBrushEntity(model)), 1.5);
  });

  // every liquid of a map is asked every frame: resolving the alpha of one that cannot refract is wasted on all of them
  void test('does not resolve the alpha of a liquid that does not refract', () => {
    const renderer = beginPass(undefined);
    const material = createMaterial(MaterialFlags.MF_TURBULENT, 0.5, null);
    let resolved = 0;

    restores.push(patchMembers(MaterialBinder, { Emit: () => { resolved++; } }));

    assert.equal(renderer.refractionOfWorldTurbulentChain(createWaterWorld(material), CHAIN), 0.0);
    assert.equal(resolved, 0);
  });

  void test('a map has to capture the scene for a material that asks for refraction, flag or strength', () => {
    const world = new BrushModel('maps/test.bsp');

    assert(!BrushModelRenderer.HasRefractingMaterials(world));

    world.textures.push(createMaterial(MaterialFlags.MF_TRANSPARENT, null, 0.5));

    assert(BrushModelRenderer.HasRefractingMaterials(world));
  });

  void test('a material whose refraction is 0 refracts nothing and asks for no capture', () => {
    // the qsmat loader flags `refraction: 0` MF_REFRACT; the draw counts it as not refracting, so must this
    const world = new BrushModel('maps/test.bsp');

    world.textures.push(createMaterial(MaterialFlags.MF_TRANSPARENT | MaterialFlags.MF_REFRACT, null, 0.0));

    assert(!BrushModelRenderer.HasRefractingMaterials(world));
  });

  // r_refraction_distance is 1024 in beginPass(): full strength up to 768, none from 1024
  void test('a liquid fades out toward r_refraction_distance instead of snapping to blended', () => {
    const renderer = beginPass('1');
    const material = createMaterial(MaterialFlags.MF_TURBULENT, 0.5, null);

    renderer.setRefractionDistance(700);
    assert.equal(drawStrength(renderer, material), 1.0);

    renderer.setRefractionDistance(896);
    assert.equal(drawStrength(renderer, material), 0.5);
  });

  void test('glass beyond r_refraction_distance is blended, so no copy of the scene is made for it', () => {
    const renderer = beginPass(undefined);
    const world = new BrushModel('maps/test.bsp');
    const batch: WorldSurfaceBatch = { texture: 0, firstVertex: 0, vertexCount: 6, mins: new Vector(), maxs: new Vector(), plane: null, leafs: [] };

    world.textures.push(createMaterial(MaterialFlags.MF_TRANSPARENT | MaterialFlags.MF_REFRACT, null, null));

    renderer.setRefractionDistance(100);
    assert(renderer.refractionOfWorldBatch(world, batch));

    renderer.setRefractionDistance(1024);
    assert(!renderer.refractionOfWorldBatch(world, batch));
  });

  void test('an r_refraction_distance of 0 refracts at any distance', () => {
    const renderer = beginPass('1');

    restores.push(patchMembers(rendererCvars, { refractionDistance: { value: 0 } }));
    renderer.setRefractionDistance(100000);

    assert.equal(drawStrength(renderer, createMaterial(MaterialFlags.MF_TURBULENT, 0.5, null)), 1.0);
  });

  void test('a new pass starts at full strength, whatever the distance of the last item before it', () => {
    const renderer = beginPass('1');

    const world = new BrushModel('maps/test.bsp');

    world.worldspawnInfo._qs_waterrefraction = '1';
    renderer.setRefractionDistance(5000);
    renderer.prepareRefraction(world);

    assert.equal(drawStrength(renderer, createMaterial(MaterialFlags.MF_TURBULENT, 0.5, null)), 1.0);
  });
});

void describe('BrushModelRenderer._setTurbulentSurfaceState', () => {
  let restoreContext: () => void = () => undefined;
  let invalidated = 0;
  let restore: () => void = () => {};

  beforeEach(() => {
    invalidated = 0;
    restoreContext = installGlContext(createRecordingContext().gl);
    restore = patchMembers(PostProcess, { invalidateSceneDepthCopy: () => {
      invalidated++;
    } });
  });

  afterEach(() => {
    restore();
    restoreContext();
  });

  // the transparent pass shares one depth copy, and an opaque liquid is the only thing in it that writes depth
  void test('an opaque liquid writes depth, so the next pass that samples it gets a new copy', () => {
    new BrushModelRenderer()._setTurbulentSurfaceState(1.0);

    assert.equal(invalidated, 1);
  });

  void test('a translucent liquid writes no depth and keeps the copy shared', () => {
    new BrushModelRenderer()._setTurbulentSurfaceState(0.5);

    assert.equal(invalidated, 0);
  });
});

void describe('BrushModelRenderer planes of mirrors and glass with the mirrorDistort key', () => {
  let restoreContext: () => void = () => undefined;
  let recording = createRecordingContext();

  beforeEach(() => {
    recording = createRecordingContext();
    restoreContext = installGlContext(recording.gl);
  });

  afterEach(() => {
    restoreContext();
  });

  /**
   * Builds a material.
   * @param name Its name.
   * @param flags Its flags.
   * @param mirrorDistort Its `mirrorDistort` key, `null` for none.
   * @returns The material.
   */
  function createMaterial(name: string, flags: MaterialFlags, mirrorDistort: number | null): BaseMaterial {
    const material = new BaseMaterial(name, 64, 64);

    material.flags = flags;
    material.mirrorDistort = mirrorDistort;
    material.reflectivity = 0.5;

    return material;
  }

  /**
   * The equation of a plane, for comparing.
   * @returns The normal and the distance, -0 folded into 0.
   */
  function equationOf(plane: Plane): number[] {
    return [...plane.normal, plane.dist].map((value) => value + 0);
  }

  void test('a mirror of the world gets a chain per plane naming its plane, other opaque surfaces one chain without', () => {
    // one chain for both planes would show one plane's picture on the other
    const floor = new Plane(new Vector(0, 0, 1), 0);
    const shelf = new Plane(new Vector(0, 0, 1), 32);
    const textures = [createMaterial('mirror', MaterialFlags.MF_NONE, 0), createMaterial('wall', MaterialFlags.MF_NONE, null)];
    const faces = [createFlatFace(0, floor), createFlatFace(1, floor), createFlatFace(0, shelf), createFlatFace(1, shelf)];
    const model = createRenderedWorld([{ firstMarkSurface: 0, numMarkSurfaces: 4 }], { textures, faces, marksurfaces: [0, 1, 2, 3], firstface: 0, numfaces: 4 });

    new BrushModelRenderer()['_buildWorldModelDisplayLists'](model);

    const state = WorldRenderState.of(model);
    const mirrors = state.cmds[0].filter((chain) => chain[0] === 0);
    const walls = state.cmds[0].filter((chain) => chain[0] === 1);

    assert.deepEqual(walls.map((chain) => chain.length), [3]);
    assert.deepEqual(mirrors.map((chain) => [chain[2], equationOf(model.chainPlanes[chain[3]])]), [[3, [0, 0, 1, 0]], [3, [0, 0, 1, 32]]]);
    // the batches the planes in view are found by: the same planes and vertices, and the leaf
    assert.deepEqual(state.mirrorBatches[0].map((batch) => [batch.plane, batch.firstVertex, batch.leafs]), mirrors.map((chain) => [model.chainPlanes[chain[3]], chain[1], [0]]));
    assert.equal(state.skychains[0], 3);
  });

  void test('glass of the world with the key is batched per plane and side, glass without it keeps no plane', () => {
    const pane = new Plane(new Vector(0, 0, 1), 16);
    const textures = [createMaterial('glass', MaterialFlags.MF_TRANSPARENT, 1), createMaterial('fence', MaterialFlags.MF_TRANSPARENT, null)];
    const faces = [createFlatFace(0, pane), createFlatFace(0, pane, true), createFlatFace(1, pane), createFlatFace(1, pane, true)];
    const model = createRenderedWorld([{ firstMarkSurface: 0, numMarkSurfaces: 4 }], { textures, faces, marksurfaces: [0, 1, 2, 3], firstface: 0, numfaces: 4 });

    new BrushModelRenderer()['_buildWorldModelDisplayLists'](model);

    const batches = WorldRenderState.of(model).transparentBatches[0];

    assert.deepEqual(batches.filter((batch) => batch.texture === 0).map((batch) => equationOf(batch.plane!)), [[0, 0, 1, 16], [0, 0, -1, -16]]);
    assert.deepEqual(batches.filter((batch) => batch.texture === 1).map((batch) => [batch.plane, batch.vertexCount]), [[null, 6]]);
  });

  void test('a brush entity splits its glass with the key and its liquids by plane, and the rest not', () => {
    const pane = new Plane(new Vector(0, 0, 1), 16);
    const textures = [
      createMaterial('glass', MaterialFlags.MF_TRANSPARENT, 0.5),
      createMaterial('frame', MaterialFlags.MF_NONE, null),
      createMaterial('*water', MaterialFlags.MF_TURBULENT, null),
    ];
    const faces = [createFlatFace(0, pane), createFlatFace(0, pane, true), createFlatFace(1, pane), createFlatFace(1, pane, true), createFlatFace(2, pane), createFlatFace(2, pane, true)];
    const model = new BrushModel('*1');
    const renderer = new BrushModelRenderer();

    Object.assign(model, { submodel: true, textures, faces, firstface: 0, numfaces: faces.length });
    renderer['_getTurbulentFallbackLight'] = () => [0.5, 0.5, 0.5];
    renderer['_buildBrushModelDisplayLists'](model);

    const planesOf = (texture: number): (number[] | null)[] => model.chains
      .filter((chain) => chain[0] === texture)
      .map((chain) => (chain.length > 3 ? equationOf(model.chainPlanes[chain[3]]) : null));

    assert.deepEqual(planesOf(0), [[0, 0, 1, 16], [0, 0, -1, -16]]);
    assert.deepEqual(planesOf(1), [null]);
    assert.deepEqual(planesOf(2), [[0, 0, 1, 16], [0, 0, -1, -16]]);
    // the glass and the liquid on one side of one plane name one object
    assert.equal(model.chainPlanes.length, 2);
  });
});

// whether the screen-space reflections have anything to be drawn for: asked every frame, before their passes run
void describe('BrushModelRenderer.takesScreenReflection', () => {
  const worldspawn = createBrushEntity(null);
  let restores: Array<() => void> = [];

  /** The boxes with a corner beyond this x are out of the view. */
  let viewEndsAt = Infinity;

  beforeEach(() => {
    viewEndsAt = Infinity;
    Camera.refdef.vieworg.setTo(0, 0, 0);
    restores = [
      installGlContext(createRecordingContext().gl),
      patchMembers(rendererCvars, { drawturbulents: { value: 1 }, drawentities: { value: 1 }, envProbe: { value: 1 }, refraction: { value: 1 }, refractionDistance: { value: 1024 } }),
      patchMembers(Camera, { CullBox: (mins: Vector) => mins[0] >= viewEndsAt }),
    ];
  });

  afterEach(() => {
    for (const restore of restores.reverse()) {
      restore();
    }
  });

  /**
   * Builds a material.
   * @param flags Its flags.
   * @param reflectivity Its `reflectivity`, `null` for none.
   * @returns The material.
   */
  function createMaterial(flags: MaterialFlags, reflectivity: number | null): BaseMaterial {
    const material = new BaseMaterial('surface', 64, 64);

    material.flags = flags;
    material.reflectivity = reflectivity;

    return material;
  }

  /**
   * Builds a map with a surface in leaf 1, and nothing in leaf 2.
   * @param material The material of the surface.
   * @param visibleLeafs The leafs in view.
   * @param waterReflection The map's `_qs_waterreflection`.
   * @returns The map, its display lists built and the leafs marked.
   */
  function createWorld(material: BaseMaterial, visibleLeafs: number[] = [1, 2], waterReflection?: string): BrushModel {
    const world = createRenderedWorld(
      [{}, { bounds: [0, 0, 0, 64, 64, 64], numMarkSurfaces: 1 }, { bounds: [64, 0, 0, 128, 64, 64] }],
      { textures: [material], faces: [createFlatFace(0, new Plane(new Vector(0, 0, 1), 0))], marksurfaces: [0], firstface: 0, numfaces: 1, worldspawnInfo: { _qs_waterreflection: waterReflection } },
    );
    const renderer = new BrushModelRenderer();

    renderer['_getTurbulentFallbackLight'] = () => [0.5, 0.5, 0.5];
    renderer['_buildWorldModelDisplayLists'](world);

    const state = WorldRenderState.of(world);

    // what Visibility.MarkLeafs leaves: a leaf that is not listed keeps the stamp of an older marking
    state.visframes.fill(Visibility.visframecount - 1);

    for (const leaf of visibleLeafs) {
      state.visibleLeafs.push(leaf);
      state.visframes[leaf] = Visibility.visframecount;
    }

    return world;
  }

  /**
   * Asks the renderer about a view.
   * @param world The map.
   * @param entities The entities in it beside the world's.
   * @returns Its answer.
   */
  function ask(world: BrushModel, entities: ClientEdict[] = []): boolean {
    const restore = patchMembers(clientRuntimeState, { worldmodel: world, clientEntities: { getEntity: () => worldspawn } });

    try {
      return new BrushModelRenderer().takesScreenReflection(world, [worldspawn, ...entities]);
    } finally {
      restore();
    }
  }

  /**
   * @param material The material of its one surface.
   * @param alpha The entity's alpha.
   * @returns A brush entity 64 units on a side.
   */
  function createEntity(material: BaseMaterial, alpha = 1.0): ClientEdict {
    const model = new BrushModel('*1');

    Object.assign(model, { submodel: true, textures: [material], chains: [[0, 0, 3]], mins: new Vector(0, 0, 0), maxs: new Vector(64, 64, 64) });

    return createBrushEntity(model, { alpha });
  }

  /** A wall that reflects nothing, for the map around an entity. */
  const wall = createMaterial(MaterialFlags.MF_NONE, null);

  void test('an opaque surface of the world counts by its reflectivity, while its leaf is marked and in the frustum', () => {
    const floor = createMaterial(MaterialFlags.MF_NONE, 0.5);

    assert.equal(ask(createWorld(floor)), true);
    assert.equal(ask(createWorld(floor, [2])), false);
    assert.equal(ask(createWorld(wall)), false);
    assert.equal(ask(createWorld(createMaterial(MaterialFlags.MF_NONE, 0.0))), false);
    assert.equal(ask(createWorld(createMaterial(MaterialFlags.MF_SKIP, 0.5))), false);

    viewEndsAt = 0;
    assert.equal(ask(createWorld(floor)), false);
  });

  void test('a liquid of the world counts where the map or its material has it reflect', () => {
    const water = createMaterial(MaterialFlags.MF_TURBULENT, null);

    assert.equal(ask(createWorld(water)), false);
    assert.equal(ask(createWorld(water, [1], '1')), true);
    assert.equal(ask(createWorld(water, [2], '1')), false);
    assert.equal(ask(createWorld(createMaterial(MaterialFlags.MF_TURBULENT, 0.1))), true);
    // the material wins over the map
    assert.equal(ask(createWorld(createMaterial(MaterialFlags.MF_TURBULENT, 0.0), [1], '1')), false);

    viewEndsAt = 0;
    assert.equal(ask(createWorld(water, [1], '1')), false);
    viewEndsAt = Infinity;

    restores.push(patchMembers(rendererCvars, { drawturbulents: { value: 0 } }));
    assert.equal(ask(createWorld(water, [1], '1')), false);
  });

  // glass that does not refract is blended by `brush`, which keeps its probe
  void test('glass counts only while it reflects and refracts, so not beyond r_refraction_distance', () => {
    const glass = MaterialFlags.MF_TRANSPARENT | MaterialFlags.MF_REFRACT;

    assert.equal(ask(createWorld(createMaterial(glass, 0.5))), true);
    assert.equal(ask(createWorld(createMaterial(glass, null))), false);
    assert.equal(ask(createWorld(createMaterial(MaterialFlags.MF_TRANSPARENT, 0.5))), false);

    Camera.refdef.vieworg.setTo(-2000, 0, 0);
    assert.equal(ask(createWorld(createMaterial(glass, 0.5))), false);
    Camera.refdef.vieworg.setTo(0, 0, 0);

    restores.push(patchMembers(rendererCvars, { refraction: { value: 0 } }));
    assert.equal(ask(createWorld(createMaterial(glass, 0.5))), false);
  });

  void test('a brush entity in view counts by the materials it is drawn with', () => {
    const world = createWorld(wall);
    const metal = createMaterial(MaterialFlags.MF_NONE, 0.5);
    const glass = createMaterial(MaterialFlags.MF_TRANSPARENT | MaterialFlags.MF_REFRACT, 0.5);

    assert.equal(ask(world, [createEntity(wall), createEntity(metal)]), true);
    assert.equal(ask(world, [createEntity(wall)]), false);
    assert.equal(ask(world, [createEntity(glass)]), true);
    assert.equal(ask(world, [createEntity(createMaterial(MaterialFlags.MF_TURBULENT, 0.1), 0.5)]), true);
    // blended without refraction, and not drawn at all
    assert.equal(ask(world, [createEntity(metal, 0.5)]), false);
    assert.equal(ask(world, [createEntity(metal, 0.0)]), false);

    viewEndsAt = 0;
    assert.equal(ask(world, [createEntity(metal)]), false);
    viewEndsAt = Infinity;

    restores.push(patchMembers(rendererCvars, { drawentities: { value: 0 } }));
    assert.equal(ask(world, [createEntity(metal)]), false);
  });

  // a model takes the reflection when it is there, but one alone in view is not worth the passes
  void test('a model does not count, whatever is around it', () => {
    const player = { ...createEntity(wall), model: {} } as unknown as ClientEdict;

    assert.equal(ask(createWorld(wall), [player]), false);
  });
});

void describe('BrushModelRenderer.EntityPlane', () => {
  /**
   * Moves a point of a brush entity's model as the brush vertex stage does: `uAngles * position + uOrigin`, the matrix
   * read column by column as WebGL reads a 3 × 3 uniform.
   * @returns The point in world space.
   */
  function moveAsTheVertexStage(point: Vector, rotation: number[], origin: Vector): Vector {
    return new Vector(
      rotation[0] * point[0] + rotation[3] * point[1] + rotation[6] * point[2] + origin[0],
      rotation[1] * point[0] + rotation[4] * point[1] + rotation[7] * point[2] + origin[1],
      rotation[2] * point[0] + rotation[5] * point[1] + rotation[8] * point[2] + origin[2],
    );
  }

  void test('turns a plane with the entity\'s yaw and moves it with its origin', () => {
    // a door's pane facing +x in the model faces +y once the door has turned to yaw 90
    const out = new Plane(new Vector(), 0);

    BrushModelRenderer.EntityPlane(new Plane(new Vector(1, 0, 0), 16), new Vector(100, 50, 0), new Vector(0, 90, 0).toRotationMatrix(), out);

    assertNear(out.normal[0], 0);
    assertNear(out.normal[1], 1);
    assertNear(out.normal[2], 0);
    assertNear(out.dist, 66);
  });

  void test('puts the plane where the vertex stage puts the surface, at any angles', () => {
    const plane = new Plane(new Vector(0.6, 0, 0.8), 40);
    const onPlane = [new Vector(40 / 0.6, 0, 0), new Vector(0, 7, 50), new Vector(-20, -30, 65)];
    const rotation = new Vector(30, -120, 15).toRotationMatrix();
    const origin = new Vector(-200, 64, 12);
    const out = new Plane(new Vector(), 0);

    BrushModelRenderer.EntityPlane(plane, origin, rotation, out);

    // Vector holds float32: a unit or two of 1e-6 at these distances is its rounding, a wrong plane misses by units
    for (const point of onPlane) {
      assertNear(out.normal.dot(moveAsTheVertexStage(point, rotation, origin)) - out.dist, 0, 1e-4);
    }

    // and faces the way the moved face does: a point in front of the model's plane stays in front
    assert.ok(out.normal.dot(moveAsTheVertexStage(new Vector(0, 0, 60), rotation, origin)) - out.dist > 0);
  });
});

void describe('BrushModelRenderer.collectPlanarSurfaces of brush entities', () => {
  let restoreContext: () => void = () => undefined;
  const worldspawn = createBrushEntity(null);
  /** The world-space boxes put on screen, in order. */
  let boxes: number[][][] = [];
  let restores: Array<() => void> = [];

  beforeEach(() => {
    const recording = createRecordingContext();

    restoreContext = installGlContext(recording.gl);
    boxes = [];
    restores = [
      patchMembers(rendererCvars, { drawturbulents: { value: 1 }, envProbe: { value: 1 } }),
      patchMembers(Camera, {
        CullBox: () => false,
        ScreenBounds: (mins: Vector, maxs: Vector, rect: object) => {
          boxes.push([[...mins], [...maxs]].map((corner) => corner.map((value) => Math.round(value) + 0)));
          Object.assign(rect, { x0: 0.25, y0: 0.25, x1: 0.75, y1: 0.75 });
        },
      }),
    ];
  });

  afterEach(() => {
    for (const restore of restores.reverse()) {
      restore();
    }

    restoreContext();
  });

  /**
   * Builds an inline model as a map's would be: a pane of reflecting glass on the plane x = 8 (64 × 64, facing +x) and
   * a pool of water on z = 0 beside it (x 16 to 80), each a chain on its own plane.
   * @param paneX Where the pane is on x.
   * @returns The model.
   */
  function createModel(paneX = 8): BrushModel {
    const model = new BrushModel('*2');
    const renderer = new BrushModelRenderer();
    const glass = new BaseMaterial('glass', 64, 64);
    const water = new BaseMaterial('*water', 64, 64);
    const paneVerts = [[paneX, 0, 0, 0, 0, 0, 0], [paneX, 64, 0, 1, 0, 0, 0], [paneX, 64, 64, 1, 1, 0, 0], [paneX, 0, 64, 0, 1, 0, 0]];
    const poolVerts = [[16, 0, 0, 0, 0, 0, 0], [80, 0, 0, 1, 0, 0, 0], [80, 64, 0, 1, 1, 0, 0]];
    const faces = [
      { texture: 0, styles: [], lightofs: -1, plane: new Plane(new Vector(1, 0, 0), paneX), planeBack: false, normal: new Vector(1, 0, 0), verts: paneVerts },
      { texture: 1, styles: [], lightofs: -1, plane: new Plane(new Vector(0, 0, 1), 0), planeBack: false, normal: new Vector(0, 0, 1), verts: poolVerts },
    ] as unknown as Face[];

    glass.flags = MaterialFlags.MF_TRANSPARENT;
    glass.mirrorDistort = 1;
    glass.reflectivity = 0.6;
    water.flags = MaterialFlags.MF_TURBULENT;
    water.reflectivity = 0.02;
    Object.assign(model, { submodel: true, textures: [glass, water], faces, firstface: 0, numfaces: faces.length, mins: new Vector(0, 0, 0), maxs: new Vector(80, 64, 64) });
    renderer['_getTurbulentFallbackLight'] = () => [0.5, 0.5, 0.5];
    renderer['_buildBrushModelDisplayLists'](model);

    return model;
  }

  /**
   * @param angles The entity's angles.
   * @returns An entity of the model, moved up by 32 units.
   */
  function createEntity(angles: Vector = new Vector()): ClientEdict {
    const origin = new Vector(0, 0, 32);

    // the client links no static brush entity into the tree: its own leafs are empty
    return createBrushEntity(createModel(), { origin, angles });
  }

  /**
   * Collects the surfaces of one entity in a map split at x = 12: leaf 1 in front of that plane, leaf 2 behind it.
   * @param liquids Whether liquids count.
   * @param entity The entity, {@link createEntity}'s by default.
   * @param world The map, {@link createSplitWorld}'s by default.
   * @returns What was collected.
   */
  function collect(liquids: boolean, entity: ClientEdict = createEntity(), world: BrushModel = createSplitWorld()): PlanarSurface[] {
    const out: PlanarSurface[] = [];
    const restore = patchMembers(clientRuntimeState, { worldmodel: world, clientEntities: { getEntity: () => worldspawn } });

    try {
      new BrushModelRenderer().collectPlanarSurfaces(world, [worldspawn, entity], liquids, out);
    } finally {
      restore();
    }

    return out;
  }

  void test('hands out each chain\'s plane where the entity is, with the material\'s reflectance', () => {
    // a plane left where the model is at rest would find no picture, or another plane's
    const surfaces = collect(true);

    assert.deepEqual(surfaces.map((surface) => [[...surface.plane.normal], surface.plane.dist, surface.reflectance]), [
      [[1, 0, 0], 8, 0.6],
      [[0, 0, 1], 32, 0.02],
    ]);
  });

  // Found on the GPU (hw_doom): the client links no static brush entity into the tree, so planes that took the entity's
  // leafs saw the union of no PVS, and the mirrored view drew the entities without the world.
  void test('takes the leafs a plane\'s own faces reach into from the map', () => {
    // the pane (x = 8) is behind the split at x = 12; the pool (x 16 to 80) in front of it
    assert.deepEqual(collect(true).map((surface) => surface.leafs), [[2], [1]]);
  });

  // Found on the GPU (hw_doom, pane-graze-near): every plane took the entity's whole rectangle, so of a glass box's
  // planes the first one won the picture, not the pane in front of the eye.
  void test('measures each plane by the screen its own faces cover, where the entity is', () => {
    collect(true);

    assert.deepEqual(boxes, [
      [[8, 0, 32], [8, 64, 96]],
      [[16, 0, 32], [80, 64, 32]],
    ]);
  });

  void test('turns a plane\'s box with the entity', () => {
    // at yaw 90 the model's +x is the world's +y, and its +y the world's -x
    collect(true, createEntity(new Vector(0, 90, 0)));

    assert.deepEqual(boxes[0], [[-64, 8, 32], [0, 8, 96]]);
  });

  void test('hands the occlusion query each plane\'s box where the entity puts it', () => {
    // a box left where the model is at rest would ask about another part of the map: the pane hidden or shown by chance
    const surfaces = collect(true, createEntity(new Vector(0, 90, 0)));
    const rounded = (corner: Vector): number[] => [...corner].map((value) => Math.round(value) + 0);

    assert.deepEqual(surfaces.map((surface) => [rounded(surface.mins), rounded(surface.maxs)]), [
      [[-64, 8, 32], [0, 8, 96]],
      [[-64, 16, 32], [0, 80, 32]],
    ]);
  });

  void test('leaves the liquids out when the view is under one, the glass not', () => {
    assert.deepEqual(collect(false).map((surface) => surface.reflectance), [0.6]);
  });

  // Found on the GPU (hw_doom, R8b): func_wall *31 holds two panes 700 units apart. With one in view, the planes of the
  // other, behind the eye, counted as covering the whole screen (a box with a corner behind the eye does) and took the
  // picture from the pane in view.
  void test('leaves out a plane whose faces are out of the view, though the entity is in it', () => {
    restores.push(patchMembers(Camera, { CullBox: (mins: Vector) => mins[0] === 8 }));

    assert.deepEqual(collect(true).map((surface) => surface.plane.dist), [32]);
    assert.deepEqual(boxes, [[[16, 0, 32], [80, 64, 32]]]);
  });

  void test('finds a plane\'s leafs again once the entity has moved, not before', () => {
    // where a plane reaches is kept while the entity stays put: a pane that slid across the split must not keep its leaf
    const entity = createEntity();

    assert.deepEqual(collect(true, entity)[0].leafs, [2]);

    entity.lerp.origin.setTo(16, 0, 32);

    assert.deepEqual(collect(true, entity)[0].leafs, [1]);
  });

  void test('places a plane\'s box again once the entity has turned where it stands', () => {
    const entity = createEntity();

    collect(true, entity);
    entity.lerp.rotationMatrix.splice(0, 9, ...new Vector(0, 90, 0).toRotationMatrix());
    boxes = [];
    collect(true, entity);

    // at yaw 90 the model's +x is the world's +y, and its +y the world's -x
    assert.deepEqual(boxes[0], [[-64, 8, 32], [0, 8, 96]]);
  });

  void test('finds a plane\'s leafs again on the entity\'s new model', () => {
    // a model swapped in (a door's or a breakable's other state) must not keep the planes of the one before
    const entity = createEntity();

    assert.deepEqual(collect(true, entity)[0].leafs, [2]);

    entity.model = createModel(24);

    assert.deepEqual(collect(true, entity)[0].leafs, [1]);
  });

  void test('finds a plane\'s leafs again in the next map, which forgets the probes', () => {
    // split at x = 4 instead of 12: the pane (x = 8) is in front of it, in leaf 1
    const nextMap = createRenderedWorld(
      [{ firstMarkSurface: 0, numMarkSurfaces: 0 }, { contents: content.CONTENT_EMPTY }, { contents: content.CONTENT_EMPTY }],
      { planes: [new Plane(new Vector(1, 0, 0), 4)] },
      [{ planeNum: 0, children: [~1, ~2] }],
    );
    const entity = createEntity();

    assert.deepEqual(collect(true, entity)[0].leafs, [2]);

    EnvProbes.Clear();

    assert.deepEqual(collect(true, entity, nextMap)[0].leafs, [1]);
  });
});

// The developer's glass behind glass (R9c): the glass of one entity was drawn in one item with one copy of the scene, so
// the nearer pane refracted a copy without the pane behind it, which vanished.
void describe('BrushModelRenderer glass of a brush entity, per plane', () => {
  let restoreContext: () => void = () => undefined;
  const worldspawn = createBrushEntity(null);
  let restores: Array<() => void> = [];

  beforeEach(() => {
    const recording = createRecordingContext();

    restoreContext = installGlContext(recording.gl);
    restores = [
      patchMembers(rendererCvars, { drawturbulents: { value: 1 }, envProbe: { value: 1 } }),
      patchMembers(clientRuntimeState, { worldmodel: createSplitWorld(), clientEntities: { getEntity: () => worldspawn } }),
    ];
  });

  afterEach(() => {
    for (const restore of restores.reverse()) {
      restore();
    }

    restoreContext();
  });

  /**
   * Builds an inline model as a map's would be: two panes of refracting glass without the mirrorDistort key, one behind the
   * other (on x = 8 and x = 72, 64 × 64, facing +x), and a frame of opaque stone on z = 0.
   * @returns The model.
   */
  function createModel(): BrushModel {
    const model = new BrushModel('*4');
    const renderer = new BrushModelRenderer();
    const glass = new BaseMaterial('glass', 64, 64);
    const stone = new BaseMaterial('stone', 64, 64);
    const pane = (x: number): number[][] => [[x, 0, 0, 0, 0, 0, 0], [x, 64, 0, 1, 0, 0, 0], [x, 64, 64, 1, 1, 0, 0], [x, 0, 64, 0, 1, 0, 0]];
    const faces = [
      { texture: 0, styles: [], lightofs: -1, plane: new Plane(new Vector(1, 0, 0), 8), planeBack: false, normal: new Vector(1, 0, 0), verts: pane(8) },
      { texture: 0, styles: [], lightofs: -1, plane: new Plane(new Vector(1, 0, 0), 72), planeBack: false, normal: new Vector(1, 0, 0), verts: pane(72) },
      { texture: 1, styles: [], lightofs: -1, plane: new Plane(new Vector(0, 0, 1), 0), planeBack: false, normal: new Vector(0, 0, 1), verts: [[8, 0, 0, 0, 0, 0, 0], [72, 0, 0, 1, 0, 0, 0], [72, 64, 0, 1, 1, 0, 0]] },
    ] as unknown as Face[];

    glass.flags = MaterialFlags.MF_TRANSPARENT | MaterialFlags.MF_REFRACT;
    Object.assign(model, { submodel: true, textures: [glass, stone], faces, firstface: 0, numfaces: faces.length, mins: new Vector(8, 0, 0), maxs: new Vector(72, 64, 64) });
    renderer['_buildBrushModelDisplayLists'](model);

    return model;
  }

  /**
   * @returns An entity of the model where the model is at rest.
   */
  function createEntity(model: BrushModel): ClientEdict {
    const origin = new Vector();

    return createBrushEntity(model, { origin });
  }

  /**
   * @returns The planes of the entity's glass the transparent pass draws, as the x of each plane and its distance.
   */
  function collect(entity: ClientEdict, vieworg: number[]): number[][] {
    const out: EntityGlassPlane[] = [];

    new BrushModelRenderer().collectEntityGlassPlanes(entity.model as BrushModel, entity, vieworg, out);

    return out.map((glass) => [glass.model.chainPlanes[glass.plane].dist, glass.dist]);
  }

  void test('hands out each plane of its glass once, with the distance to the nearest point of its faces', () => {
    restores.push(patchMembers(Camera, { CullBox: () => false }));

    // seen from x = 200 in front of both panes: 128 to the near one, 192 to the one behind it
    assert.deepEqual(collect(createEntity(createModel()), [200, 32, 32]), [[8, 192], [72, 128]]);
  });

  // R9c: every plane of a pane was an item, the faces turned away too, and each cost a copy of the scene where it
  // overlapped the one before (16 a frame at a hw_doom window, 2 before glass was drawn per plane)
  void test('leaves out a plane whose faces turn away from the view, or that it sees edge on', () => {
    restores.push(patchMembers(Camera, { CullBox: () => false }));

    // between the panes: the near one (x = 72) is seen from behind; on x = 8 the other is edge on
    assert.deepEqual(collect(createEntity(createModel()), [40, 32, 32]).map(([x]) => x), [8]);
    assert.deepEqual(collect(createEntity(createModel()), [8, 32, 32]), []);
  });

  void test('leaves out a plane whose faces are out of the view', () => {
    restores.push(patchMembers(Camera, { CullBox: (mins: Vector) => mins[0] === 8 }));

    assert.deepEqual(collect(createEntity(createModel()), [200, 32, 32]).map(([x]) => x), [72]);
  });

  void test('hands out no plane of an entity whose refracting material is opaque, unless the entity is translucent', () => {
    const model = createModel();
    const entity = createEntity(model);

    restores.push(patchMembers(Camera, { CullBox: () => false }));
    (model.textures[0] as BaseMaterial).flags = MaterialFlags.MF_REFRACT;

    assert.deepEqual(collect(entity, [200, 32, 32]), []);

    Object.assign(entity, { alpha: 0.5 });

    assert.equal(collect(entity, [200, 32, 32]).length, 2);
  });

  // B1 of the reflections polish: every face has a plane, so all refracting glass is drawn per plane; the entity's own
  // item, which only drew glass without one, must not copy the scene or march for it
  void test('leaves all of its refracting glass to the items of its planes: the entity\'s own item neither refracts nor marches', () => {
    const model = createModel();
    const entity = createEntity(model);
    const renderer = new BrushModelRenderer();

    restores.push(
      patchMembers(Camera, { CullBox: () => false }),
      patchMembers(rendererCvars, { refraction: { value: 1 } }),
      patchMembers(PostProcess, { active: true }),
    );
    renderer.prepareRefraction(clientRuntimeState.worldmodel);

    assert.equal(renderer.refractionOfEntity(model, entity), 0);
    assert.equal(renderer.entityMarchesScreen(model, entity), false);
    // the stone frame is opaque and the glass is the planes': nothing is left for the entity's own item
    assert.equal(renderer.rendersTransparentPass(model, entity), false);
    assert(renderer.refractionOfEntityGlassPlane(createGlassPlane(entity, model)) > 0);
  });

  void test('makes no planar reflection candidate of glass without the mirrorDistort key', () => {
    const out: PlanarSurface[] = [];
    const world = clientRuntimeState.worldmodel!;

    restores.push(patchMembers(Camera, { CullBox: () => false, ScreenBounds: () => undefined }));
    new BrushModelRenderer().collectPlanarSurfaces(world, [worldspawn, createEntity(createModel())], true, out);

    assert.deepEqual(out, []);
  });
});

/**
 * The first plane of a brush entity's glass as the transparent pass hands it out, 100 units away; its box is not read.
 * @returns The plane.
 */
function createGlassPlane(entity: ClientEdict, model: BrushModel): EntityGlassPlane {
  return { entity, model, plane: 0, dist: 100, worldPlane: model.chainPlanes[0], mins: new Vector(), maxs: new Vector() };
}

/**
 * @returns A map split at x = 12: leaf 1 in front of that plane, leaf 2 behind it.
 */
function createSplitWorld(): BrushModel {
  return createRenderedWorld(
    [{ firstMarkSurface: 0, numMarkSurfaces: 0 }, { contents: content.CONTENT_EMPTY }, { contents: content.CONTENT_EMPTY }],
    { planes: [new Plane(new Vector(1, 0, 0), 12)] },
    [{ planeNum: 0, children: [~1, ~2] }],
  );
}

void describe('BrushModelRenderer draws of chains and batches: their probes, pictures and ranges', () => {
  let restoreContext: () => void = () => undefined;
  /** What each run of draws was given to reflect, in order. */
  let bound: string[] = [];
  let restores: Array<() => void> = [];

  beforeEach(() => {
    const texture = { bind: () => undefined };
    const recording = createRecordingContext();

    restoreContext = installGlContext(recording.gl);
    bound = [];
    restores = [
      patchMembers(rendererCvars, { bloom: { value: 0 }, interpolation: { value: 0 }, planarReflectionsDebug: { value: 0 } }),
      patchMembers(GL, { BindVAO: () => undefined, UseProgram: () => createNamingProgram('identifier') }),
      patchMembers(LightStyles, { lightstyle_texture_a: texture, lightstyle_texture_b: texture }),
      patchMembers(MaterialBinder, { Emit: () => undefined, Bind: () => undefined }),
      patchMembers(PlanarReflections, { bind: () => undefined, unbind: () => undefined }),
      patchMembers(EnvProbes, {
        // the probes of some leafs stand for the leafs themselves here, and the fallback for the first
        probesOfLeafs: (leafs: readonly number[]) => {
          const list = new Int16Array(8).fill(-1);

          list.set(leafs);

          return { list, fallback: leafs[0] ?? -1 };
        },
        leafOfBrushEntity: () => 0,
        bindLeaf: (_program: GLProgramInfo, leaf: number) => {
          bound.push(`the leaf of the middle, ${leaf}`);
        },
        bind: (_program: GLProgramInfo, list: Int16Array, fallback: number) => {
          bound.push(`the leafs ${[...list].filter((probe) => probe >= 0).join(' ')}, fallback ${fallback}`);
        },
      }),
    ];
  });

  afterEach(() => {
    for (const restore of restores.reverse()) {
      restore();
    }

    restoreContext();
  });

  // The bug (R8b, hw_doom's func_wall *39, a window above and one below): every chain took the probes of the leaf at the
  // entity's middle, in the wall between the windows, which has none, so a pane whose plane had no picture this frame
  // reflected nothing.
  void test('a chain on a plane reflects the probes of the leafs its faces lie in, the rest those of the middle', () => {
    const model = new BrushModel('*3');
    const mirror = new BaseMaterial('mirror', 64, 64);
    const frame = new BaseMaterial('frame', 64, 64);
    const origin = new Vector(0, 0, 32);
    const angles = new Vector();
    const entity = createBrushEntity(model, { origin, angles });
    const renderer = new BrushModelRenderer();

    mirror.mirrorDistort = 0;
    mirror.reflectivity = 0.5;
    // the mirror on the plane x = 8 (behind the split, leaf 2 where the entity is), then the frame on none
    Object.assign(model, {
      submodel: true,
      textures: [mirror, frame],
      chains: [[0, 0, 6, 0], [1, 6, 6]],
      chainPlanes: [new Plane(new Vector(1, 0, 0), 8)],
      chainPlaneBounds: [{ mins: new Vector(8, 0, 0), maxs: new Vector(8, 64, 64) }],
    });
    restores.push(patchMembers(clientRuntimeState, { worldmodel: createSplitWorld() }));
    renderer['_applyEntityLighting'] = () => undefined;
    renderer['_setupBrushShaderCommon'] = () => undefined;
    renderer['_setDeluxemapUniform'] = () => false;

    renderer['_renderOpaqueSurfaces'](model, entity, [1, 0, 0, 0, 1, 0, 0, 0, 1]);

    assert.deepEqual(bound, ['the leaf of the middle, 0', 'the leafs 2, fallback 2', 'the leaf of the middle, 0']);
  });

  // R9c: refracting glass got a chain per plane, to be drawn per plane; a mirror's picture on the same plane is not its
  // reflection, and a run of chains on one plane bound the picture once for all of them
  void test('a chain on a plane takes the picture of its plane only where its material reflects one', () => {
    const model = new BrushModel('*5');
    const glass = new BaseMaterial('glass', 64, 64);
    const mirror = new BaseMaterial('mirror', 64, 64);
    const origin = new Vector(0, 0, 32);
    const angles = new Vector();
    const entity = createBrushEntity(model, { origin, angles });
    const renderer = new BrushModelRenderer();
    const pictures: string[] = [];
    const recording = createRecordingContext();

    restores.push(installGlContext(recording.gl));
    glass.flags = MaterialFlags.MF_TRANSPARENT | MaterialFlags.MF_REFRACT;
    mirror.flags = MaterialFlags.MF_TRANSPARENT | MaterialFlags.MF_REFRACT;
    mirror.mirrorDistort = 0;
    mirror.reflectivity = 0.5;
    // both on the plane x = 8, then the glass again on it
    Object.assign(model, {
      submodel: true,
      textures: [glass, mirror],
      chains: [[0, 0, 6, 0], [1, 6, 6, 0], [0, 12, 6, 0]],
      chainPlanes: [new Plane(new Vector(1, 0, 0), 8)],
      chainPlaneBounds: [{ mins: new Vector(8, 0, 0), maxs: new Vector(8, 64, 64) }],
    });
    restores.push(
      patchMembers(clientRuntimeState, { worldmodel: createSplitWorld() }),
      patchMembers(DefaultTextures, { flatnormalmap: { bind: () => undefined } as unknown as typeof DefaultTextures.flatnormalmap }),
      patchMembers(PlanarReflections, {
        bind: (_program: GLProgramInfo, plane: Plane | null) => {
          pictures.push(plane === null ? 'none' : `x = ${plane.dist}`);
        },
      }),
    );
    renderer['_applyEntityLighting'] = () => undefined;
    renderer['_setupBrushShaderCommon'] = () => undefined;
    renderer['_setDeluxemapUniform'] = () => false;

    // the item of the plane draws them; the entity's own item draws none of them
    renderer._renderTransparentSurfaces(model, entity, [1, 0, 0, 0, 1, 0, 0, 0, 1], false, -1);

    assert.equal(recording.calls('drawArrays').length, 0);

    pictures.length = 0;
    renderer._renderTransparentSurfaces(model, entity, [1, 0, 0, 0, 1, 0, 0, 0, 1], false, 0);

    assert.equal(recording.calls('drawArrays').length, 3);
    assert.deepEqual(pictures, ['none', 'none', 'x = 8', 'none']);
  });

  /**
   * Records the pictures bound and taken away, and makes the recording the context; the world's entity is the one asked
   * for.
   * @returns The recording, and the pictures as `none`, `x = <dist>` or `unbind`.
   */
  function recordDraws(): { recording: ReturnType<typeof createRecordingContext>; pictures: string[] } {
    const recording = createRecordingContext();
    const pictures: string[] = [];
    const worldspawn = createBrushEntity(null);

    restores.push(
      installGlContext(recording.gl),
      patchMembers(clientRuntimeState, { clientEntities: { getEntity: () => worldspawn } }),
      patchMembers(rendererCvars, { refraction: { value: 0 }, envProbe: { value: 0 } }),
      patchMembers(DefaultTextures, { flatnormalmap: { bind: () => undefined } as unknown as typeof DefaultTextures.flatnormalmap }),
      patchMembers(Camera, { CullBox: () => false }),
      patchMembers(PlanarReflections, {
        bind: (_program: GLProgramInfo, plane: Plane | null) => {
          pictures.push(plane === null ? 'none' : `x = ${plane.dist}`);
        },
        unbind: () => {
          pictures.push('unbind');
        },
      }),
      patchMembers(EnvProbes, {
        bindBatch: (_program: GLProgramInfo, batch: WorldSurfaceBatch) => {
          bound.push(`the batch at ${batch.firstVertex}`);
        },
      }),
    );

    return { recording, pictures };
  }

  /**
   * @returns The first vertex and the count of each draw, as `first, count`.
   */
  function drawnRanges(recording: ReturnType<typeof createRecordingContext>): string[] {
    // drawArrays(TRIANGLES, first, count)
    return recording.calls('drawArrays').map((call) => call.slice(call.indexOf(', ') + 2, -1));
  }

  void test('renderWorld draws the opaque chains in view, a run of mirrors on one plane with its picture bound once', () => {
    const { recording, pictures } = recordDraws();
    const stone = new BaseMaterial('stone', 64, 64);
    const glass = new BaseMaterial('glass', 64, 64);
    const clip = new BaseMaterial('clip', 64, 64);
    const mirror = new BaseMaterial('mirror', 64, 64);
    const renderer = new BrushModelRenderer();

    glass.flags = MaterialFlags.MF_TRANSPARENT;
    clip.flags = MaterialFlags.MF_SKIP;
    // the leaf in view holds stone, glass (the transparent pass's), a skipped material, then two mirror chains on x = 8
    const world = createRenderedWorld(
      [
        { firstMarkSurface: 0, numMarkSurfaces: 0 },
        { contents: content.CONTENT_EMPTY, visframe: 1, skychain: 5, cmds: [[0, 0, 6], [1, 6, 6], [2, 12, 6], [3, 18, 6, 0], [3, 24, 6, 0]] },
      ],
      { textures: [stone, glass, clip, mirror], chainPlanes: [new Plane(new Vector(1, 0, 0), 8)] },
    );

    renderer['_setupBrushShaderCommon'] = () => undefined;
    renderer['_setDeluxemapUniform'] = () => false;
    renderer.renderWorld(world);

    assert.deepEqual(drawnRanges(recording), ['0, 6', '18, 6', '24, 6']);
    // the picture is taken away after the last mirror, so the next draw of the program reflects none
    assert.deepEqual(pictures, ['none', 'x = 8', 'unbind']);
  });

  void test('a glass batch and a liquid chain of the world each draw with their own probes and the picture of their plane', () => {
    const { recording, pictures } = recordDraws();
    const glass = new BaseMaterial('glass', 64, 64);
    const clip = new BaseMaterial('clip', 64, 64);
    const water = new BaseMaterial('*water', 64, 64);
    const world = new BrushModel('maps/test.bsp');
    const renderer = new BrushModelRenderer();
    const onPlane = (texture: number, firstVertex: number): WorldSurfaceBatch => ({ texture, firstVertex, vertexCount: 6, mins: new Vector(), maxs: new Vector(), plane: new Plane(new Vector(1, 0, 0), firstVertex), leafs: [] });

    glass.flags = MaterialFlags.MF_TRANSPARENT;
    clip.flags = MaterialFlags.MF_TRANSPARENT | MaterialFlags.MF_SKIP;
    water.flags = MaterialFlags.MF_TURBULENT;
    water.alpha = 0.5;
    world.textures.push(glass, clip, water);
    renderer['_worldTransparentProgram'] = createNamingProgram('brush');
    renderer['_worldTurbulentProgram'] = createNamingProgram('turbulent');

    renderer.renderWorldTransparentBatch(world, onPlane(0, 12));
    renderer.renderWorldTransparentBatch(world, onPlane(1, 24));
    renderer.renderWorldTurbulentChain(world, onPlane(2, 36));

    // the skipped material's batch binds and draws nothing
    assert.deepEqual(drawnRanges(recording), ['12, 6', '36, 6']);
    assert.deepEqual(pictures, ['x = 12', 'x = 36']);
    assert.deepEqual(bound, ['the batch at 12', 'the batch at 36']);
  });

  // R9c: the glass of one entity was one item; each plane's item must draw that plane's glass alone, or the pane behind
  // is drawn in the copy of the scene the nearer pane refracts, and vanishes
  void test('renderEntityGlassPlane draws the glass of its own plane alone', () => {
    const { recording } = recordDraws();
    const model = new BrushModel('*6');
    const glass = new BaseMaterial('glass', 64, 64);
    const stone = new BaseMaterial('stone', 64, 64);
    const entity = createBrushEntity(model);
    const renderer = new BrushModelRenderer();
    const pane = (x: number): { mins: Vector; maxs: Vector } => ({ mins: new Vector(x, 0, 0), maxs: new Vector(x, 64, 64) });

    glass.flags = MaterialFlags.MF_TRANSPARENT | MaterialFlags.MF_REFRACT;
    // a pane on x = 8, one on x = 72, and the stone frame on no plane
    Object.assign(model, {
      submodel: true,
      textures: [glass, stone],
      chains: [[0, 0, 6, 0], [0, 6, 6, 1], [1, 12, 6]],
      chainPlanes: [new Plane(new Vector(1, 0, 0), 8), new Plane(new Vector(1, 0, 0), 72)],
      chainPlaneBounds: [pane(8), pane(72)],
    });
    restores.push(patchMembers(clientRuntimeState, { worldmodel: createSplitWorld() }));
    renderer['_applyEntityLighting'] = () => undefined;
    renderer['_setupBrushShaderCommon'] = () => undefined;
    renderer['_setDeluxemapUniform'] = () => false;

    renderer.renderEntityGlassPlane({ entity, model, plane: 1, dist: 100, worldPlane: model.chainPlanes[1], mins: new Vector(), maxs: new Vector() });

    assert.deepEqual(drawnRanges(recording), ['6, 6']);
  });
});

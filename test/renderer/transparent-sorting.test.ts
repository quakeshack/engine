import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';

import TransparentPass, { TransparentKind, type TransparentItem } from '../../source/engine/client/renderer/scene/TransparentPass.ts';
import type { ClientEdict } from '../../source/engine/client/ClientEntities.ts';
import { BrushModel, type WorldSurfaceBatch } from '../../source/engine/common/model/BSP.ts';
import { SpriteModel } from '../../source/engine/common/model/SpriteModel.ts';
import { BaseMaterial, MaterialFlags } from '../../source/engine/client/renderer/models/Materials.ts';
import PostProcess from '../../source/engine/client/renderer/postprocess/PostProcess.ts';
import { clientRuntimeState } from '../../source/engine/client/ClientState.ts';
import { BrushModelRenderer, type EntityGlassPlane } from '../../source/engine/client/renderer/models/BrushModelRenderer.ts';
import rendererCvars from '../../source/engine/client/renderer/resources/RendererCvars.ts';
import { patchMembers } from '../support/clientState.ts';
import PlanarReflections from '../../source/engine/client/renderer/scene/PlanarReflections.ts';
import { Plane } from '../../source/engine/common/model/BaseModel.ts';
import Vector from '../../source/shared/Vector.ts';

void describe('TransparentPass.Compare', () => {
  void test('sorts farther items first', () => {
    const result = TransparentPass.Compare(
      { dist: 64, kind: TransparentKind.Turbulent },
      { dist: 128, kind: TransparentKind.FogVolume },
    );

    assert(result > 0);
  });

  void test('sorts fog before turbulent when their front depth ties', () => {
    const fog = { dist: 96, kind: TransparentKind.FogVolume };
    const turbulent = { dist: 96, kind: TransparentKind.Turbulent };
    const items = [turbulent, fog];

    items.sort(TransparentPass.Compare);

    assert.deepEqual(items, [fog, turbulent]);
  });

  void test('treats near-equal distances as a tie for boundary-sharing fog and water', () => {
    const fog = { dist: 96.00005, kind: TransparentKind.FogVolume };
    const turbulent = { dist: 96.0, kind: TransparentKind.Turbulent };
    const items = [turbulent, fog];

    items.sort(TransparentPass.Compare);

    assert.deepEqual(items, [fog, turbulent]);
  });

  void test('ranks tied kinds from fog down to particles', () => {
    const kinds = [
      TransparentKind.Particle,
      TransparentKind.Decal,
      TransparentKind.Sprite,
      TransparentKind.Entity,
      TransparentKind.WorldSurface,
      TransparentKind.Turbulent,
      TransparentKind.FogVolume,
    ];
    const items = kinds.map((kind) => ({ dist: 64.0, kind }));

    items.sort(TransparentPass.Compare);

    assert.deepEqual(items.map((item) => item.kind), [
      TransparentKind.FogVolume,
      TransparentKind.Turbulent,
      TransparentKind.WorldSurface,
      TransparentKind.Entity,
      TransparentKind.Sprite,
      TransparentKind.Decal,
      TransparentKind.Particle,
    ]);
  });

  void test('lets distance win over kind priority outside the tie window', () => {
    const farParticle = { dist: 200, kind: TransparentKind.Particle };
    const nearFog = { dist: 100, kind: TransparentKind.FogVolume };
    const items = [nearFog, farParticle];

    items.sort(TransparentPass.Compare);

    assert.deepEqual(items, [farParticle, nearFog]);
  });
});

// The picture liquids and glass reflect is made only for a pass that has one (ScreenSpaceReflections.PrepareForwardMarch):
// left out for a kind that marches, that kind mirrors only its probe; asked for by every pass, it costs a frame
// without liquids or glass a full-screen pass.
void describe('TransparentPass.MayMarchScreen', () => {
  const brushRenderer = new BrushModelRenderer();
  let restores: Array<() => void> = [];

  afterEach(() => {
    for (const restore of restores.reverse()) {
      restore();
    }

    restores = [];
  });

  /**
   * An item of the pass.
   * @param kind What it is.
   * @param data What it draws, an entity for `TransparentKind.Entity`.
   * @returns The item.
   */
  function item(kind: TransparentKind, data: TransparentItem['data'] = { texture: 0 } as WorldSurfaceBatch): TransparentItem {
    return { dist: 100, kind, data };
  }

  /**
   * Installs a world whose one liquid material is texture 0 of its chains.
   * @param waterReflection The worldspawn's `_qs_waterreflection`, `undefined` when the map does not opt in.
   * @param reflectivity The liquid material's own `reflectivity`, `null` for none.
   * @returns The world.
   */
  function useWorld(waterReflection: string | undefined, reflectivity: number | null): BrushModel {
    const world = {
      textures: [{ reflectivity } as unknown as BaseMaterial],
      worldspawnInfo: { _qs_waterreflection: waterReflection },
    } as unknown as BrushModel;

    restores.push(patchMembers(clientRuntimeState, { worldmodel: world }));
    restores.push(patchMembers(rendererCvars, { envProbe: { value: 1 } }));

    return world;
  }

  /**
   * @returns Whether the item may march in a pass over the given world.
   */
  function mayMarch(entry: TransparentItem, world: BrushModel | null = null): boolean {
    return TransparentPass.MayMarchScreen(entry, brushRenderer, world);
  }

  /**
   * An entity of the pass.
   * @param model Its model.
   * @returns The entity, with only the model a decision reads.
   */
  function entity(model: BrushModel | SpriteModel): ClientEdict {
    return { model } as unknown as ClientEdict;
  }

  void test('asks for it for a liquid that reflects and glass that refracts', () => {
    assert.ok(mayMarch(item(TransparentKind.Turbulent), useWorld('1', null)));
    assert.ok(mayMarch(item(TransparentKind.RefractiveWorldSurface)));
  });

  void test('asks for it for the glass of a brush entity\'s plane only within the distance it refracts at', () => {
    const glass = new BrushModel('*1');
    const material = new BaseMaterial('glass', 64, 64);

    material.flags = MaterialFlags.MF_TRANSPARENT | MaterialFlags.MF_REFRACT;
    glass.textures.push(material);
    glass.chains.push([0, 0, 6, 0]);
    glass.chainPlanes.push(new Plane(new Vector(1, 0, 0), 8));
    restores.push(patchMembers(PostProcess, { active: true }));
    restores.push(patchMembers(rendererCvars, { refraction: { value: 1 }, refractionDistance: { value: 1024 } }));
    brushRenderer.prepareRefraction(useWorld(undefined, null));
    restores.push(() => { brushRenderer.prepareRefraction(null); });

    const plane: EntityGlassPlane = { entity: { model: glass, alpha: 1.0 } as unknown as ClientEdict, model: glass, plane: 0, dist: 100, worldPlane: glass.chainPlanes[0], mins: new Vector(), maxs: new Vector() };

    assert.ok(mayMarch({ dist: 100, kind: TransparentKind.EntityGlass, data: plane }));
    // beyond r_refraction_distance the plane's glass is drawn by `brush`, which does not march
    assert.equal(mayMarch({ dist: 2048, kind: TransparentKind.EntityGlass, data: plane }), false);
  });

  // R9a: over a planar reflection the march replaced the mirror image with streaks, and its picture cost 1 to 2 ms
  void test('does not ask for it for a liquid or glass of the world whose plane\'s planar reflection is all of its reflection', () => {
    const pictured = new Plane(new Vector(0, 0, 1), 32);
    const other = new Plane(new Vector(0, 0, 1), 64);
    const world = useWorld('1', null);

    restores.push(patchMembers(PlanarReflections, { pictureCovers: (plane: Plane) => plane === pictured }));

    assert.equal(mayMarch(item(TransparentKind.Turbulent, { texture: 0, plane: pictured } as WorldSurfaceBatch), world), false);
    assert.equal(mayMarch(item(TransparentKind.RefractiveWorldSurface, { texture: 0, plane: pictured } as WorldSurfaceBatch)), false);
    assert.ok(mayMarch(item(TransparentKind.Turbulent, { texture: 0, plane: other } as WorldSurfaceBatch), world));
    assert.ok(mayMarch(item(TransparentKind.RefractiveWorldSurface, { texture: 0, plane: null } as WorldSurfaceBatch)));
  });

  void test('does not ask for it for a liquid that does not reflect, unless its material does', () => {
    // a map without _qs_waterreflection (hw_doom) made the picture in every frame that showed its slime: 0.6 to 1 ms
    assert.equal(mayMarch(item(TransparentKind.Turbulent), useWorld(undefined, null)), false);
    assert.ok(mayMarch(item(TransparentKind.Turbulent), useWorld(undefined, 0.05)));
  });

  void test('does not ask for it for what does not march', () => {
    const others = [
      // translucent surfaces that do not refract are drawn by `brush`, which does not march
      item(TransparentKind.WorldSurface),
      item(TransparentKind.FogVolume),
      item(TransparentKind.Entity, entity(new SpriteModel('sprites/flame.spr'))),
      item(TransparentKind.Sprite),
      item(TransparentKind.Decal),
      item(TransparentKind.Particle),
    ];

    assert.deepEqual(others.filter((entry) => mayMarch(entry)), []);
  });
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, describe, test } from 'node:test';

import TransparentPass, { REFRACTION_MAX_SHIFT, TransparentKind, type TransparentItem } from '../../source/engine/client/renderer/scene/TransparentPass.ts';
import type { ScreenRect } from '../../source/engine/client/renderer/scene/Camera.ts';
import type { ClientEdict } from '../../source/engine/client/ClientEntities.ts';
import { BrushModel, type WorldSurfaceBatch } from '../../source/engine/common/model/BSP.ts';
import { SpriteModel } from '../../source/engine/common/model/SpriteModel.ts';
import { BaseMaterial, MaterialFlags } from '../../source/engine/client/renderer/models/Materials.ts';
import PostProcess from '../../source/engine/client/renderer/postprocess/PostProcess.ts';
import { clientRuntimeState } from '../../source/engine/client/ClientState.ts';
import { BrushModelRenderer, type EntityGlassPlane } from '../../source/engine/client/renderer/models/BrushModelRenderer.ts';
import rendererCvars from '../../source/engine/client/renderer/resources/RendererCvars.ts';
import { assertNear } from '../support/assertions.ts';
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

void describe('TransparentPass.PlanSceneCopies', () => {
  /**
   * Plans the copies for items described by whether they refract.
   * @param refracts One entry per item.
   * @returns Where the copies are made.
   */
  function plan(refracts: boolean[]): boolean[] {
    const items = refracts.map((refractive, i) => ({ dist: 100 - i, kind: TransparentKind.Turbulent, refractive }));

    return TransparentPass.PlanSceneCopies(items, (item) => item.refractive, []);
  }

  void test('copies nothing when nothing refracts', () => {
    assert.deepEqual(plan([false, false, false]), [false, false, false]);
  });

  void test('copies before the first refracting item, so what was drawn before it shows through', () => {
    assert.deepEqual(plan([false, false, true]), [false, false, true]);
  });

  void test('copies once for a run of refracting items', () => {
    assert.deepEqual(plan([true, true, true]), [true, false, false]);
  });

  void test('copies again after anything that does not refract was drawn in between', () => {
    assert.deepEqual(plan([true, false, true, true, false, true]), [true, false, true, false, false, true]);
  });

  /**
   * Plans the copies for refracting items with the pass's own rule ({@link TransparentPass.SharesCopy}).
   * @param planned Each item with what it reads of the screen: lower left and upper right corner, 0..1.
   * @returns Where the copies are made.
   */
  function planShared(planned: [TransparentItem, number, number, number, number][]): boolean[] {
    const items = planned.map(([item]) => item);
    const rects: ScreenRect[] = planned.map(([, x0, y0, x1, y1]) => ({ x0, y0, x1, y1 }));

    return TransparentPass.PlanSceneCopies(items, () => true, [], (earlier, later) => TransparentPass.SharesCopy(items[earlier], rects[earlier], items[later], rects[later]));
  }

  /**
   * @returns A batch of the world on a plane, its box a point of the plane; `null` for one on several, at the origin.
   */
  function batchOn(plane: Plane | null): WorldSurfaceBatch {
    const [x, y, z] = plane?.normal ?? [0, 0, 0];
    const dist = plane?.dist ?? 0;

    return { texture: 0, firstVertex: 0, vertexCount: 6, mins: new Vector(x * dist, y * dist, z * dist), maxs: new Vector(x * dist, y * dist, z * dist), plane, leafs: [] };
  }

  /**
   * @returns The glass of a brush entity's plane, its faces in a box, as `BrushModelRenderer.collectEntityGlassPlanes`
   * hands it out.
   */
  function glassOn(normal: Vector, dist: number, mins: Vector, maxs: Vector): EntityGlassPlane {
    return { entity: {} as ClientEdict, model: {} as BrushModel, plane: 0, dist: 0, worldPlane: new Plane(normal, dist), mins, maxs };
  }

  /**
   * @returns A pane 64 × 64 on x, facing −x: one at a smaller x is in front of one at a larger x, seen from below both.
   */
  function paneAt(x: number): TransparentItem {
    return { dist: 0, kind: TransparentKind.EntityGlass, data: glassOn(new Vector(-1, 0, 0), -x, new Vector(x, 0, 0), new Vector(x, 64, 64)) };
  }

  // the developer's glass behind glass (R9c): one copy for two panes of an entity, and the pane behind was not in it
  void test('copies again before a pane that covers one drawn with the same copy, so the nearer one refracts it', () => {
    assert.deepEqual(planShared([[{ ...paneAt(200), dist: 300 }, 0.2, 0.2, 0.6, 0.6], [{ ...paneAt(100), dist: 100 }, 0.4, 0.4, 0.8, 0.8]]), [true, true]);
  });

  // R9c, hw_doom: per plane, the faces of one window took a copy each, 16 a frame where 2 had been
  void test('shares a copy among the faces of one pane, which meet along an edge at most, but not with a pane in front', () => {
    // a window's face toward +y and its side toward −x, which meet along x = 416; then a pane on x = 244 in front of it
    const front = glassOn(new Vector(0, 1, 0), -1596, new Vector(416, -1596, 104), new Vector(576, -1596, 168));
    const side = glassOn(new Vector(-1, 0, 0), -416, new Vector(416, -1604, 104), new Vector(416, -1596, 168));
    const pane = glassOn(new Vector(-1, 0, 0), -244, new Vector(244, -1152, 16), new Vector(244, -896, 144));

    assert.deepEqual(planShared([
      [{ dist: 700, kind: TransparentKind.EntityGlass, data: front }, 0.2, 0.2, 0.6, 0.6],
      [{ dist: 690, kind: TransparentKind.EntityGlass, data: side }, 0.1, 0.2, 0.25, 0.6],
      [{ dist: 100, kind: TransparentKind.EntityGlass, data: pane }, 0.0, 0.0, 0.9, 0.9],
    ]), [true, false, true]);
  });

  void test('shares a copy among items that do not cover each other on screen, whoever draws them', () => {
    const items: [TransparentItem, number, number, number, number][] = [
      [{ dist: 300, kind: TransparentKind.Turbulent, data: batchOn(null) }, 0.0, 0.0, 0.3, 0.3],
      [{ dist: 200, kind: TransparentKind.Entity, data: {} as ClientEdict }, 0.5, 0.0, 0.8, 0.3],
      [{ dist: 100, kind: TransparentKind.RefractiveWorldSurface, data: batchOn(null) }, 0.0, 0.5, 0.3, 0.8],
    ];

    assert.deepEqual(planShared(items), [true, false, false]);
  });

  void test('copies again for an item that covers any earlier one of its copy, not only the one right before it', () => {
    const items: [TransparentItem, number, number, number, number][] = [
      [{ ...paneAt(400), dist: 300 }, 0.0, 0.0, 0.3, 0.3],
      [{ ...paneAt(300), dist: 200 }, 0.5, 0.5, 0.8, 0.8],
      [{ ...paneAt(200), dist: 100 }, 0.1, 0.1, 0.2, 0.2],
      [{ ...paneAt(100), dist: 50 }, 0.6, 0.0, 0.7, 0.1],
    ];

    // the third covers the first; after its copy the fourth covers neither the third nor the first
    assert.deepEqual(planShared(items), [true, false, true, false]);
  });

  void test('shares a copy among the batches of one plane of the world, which cannot be behind each other', () => {
    const lake = new Plane(new Vector(0, 0, 1), 64);
    const pool = new Plane(new Vector(0, 0, 1), 0);

    assert.deepEqual(planShared([[{ dist: 300, kind: TransparentKind.Turbulent, data: batchOn(lake) }, 0.0, 0.0, 0.6, 0.6], [{ dist: 200, kind: TransparentKind.Turbulent, data: batchOn(lake) }, 0.4, 0.4, 0.9, 0.9]]), [true, false]);
    assert.deepEqual(planShared([[{ dist: 300, kind: TransparentKind.Turbulent, data: batchOn(pool) }, 0.0, 0.0, 0.6, 0.6], [{ dist: 200, kind: TransparentKind.Turbulent, data: batchOn(lake) }, 0.4, 0.4, 0.9, 0.9]]), [true, true]);
  });

  void test('rectangles that only touch do not overlap', () => {
    assert.deepEqual(planShared([[{ ...paneAt(200), dist: 300 }, 0.0, 0.0, 0.5, 0.5], [{ ...paneAt(100), dist: 100 }, 0.5, 0.0, 1.0, 0.5]]), [true, false]);
  });

  void test('a pass that does not refract copies nothing, whatever the owners are', () => {
    const items = [{ dist: 2, kind: TransparentKind.Turbulent }, { dist: 1, kind: TransparentKind.Entity }];

    assert.deepEqual(TransparentPass.PlanSceneCopies(items, () => false, [], () => false), [false, false]);
  });

  void test('reuses the array it is given, leaving nothing of a longer earlier pass', () => {
    const copyBefore = [true, true, true, true];
    const items = [{ dist: 1, kind: TransparentKind.Particle }];

    const result = TransparentPass.PlanSceneCopies(items, () => false, copyBefore);

    assert.equal(result, copyBefore);
    assert.deepEqual(result, [false]);
  });
});

void describe('TransparentPass.PlanCopyRects', () => {
  interface PlannedItem {
    readonly strength: number;
    readonly bounds: ScreenRect;
  }

  /**
   * Builds an item of the plan.
   * @param strength How strongly it refracts.
   * @param bounds Lower left and upper right corner, 0..1.
   * @returns The item.
   */
  function item(strength: number, ...bounds: [number, number, number, number]): PlannedItem {
    return { strength, bounds: { x0: bounds[0], y0: bounds[1], x1: bounds[2], y1: bounds[3] } };
  }

  /**
   * Plans the rectangles of the copies.
   * @param items The items in drawing order.
   * @param copyBefore Where the copies are.
   * @param rects Where they go, a reused array in the test that asks for it.
   * @returns The rectangles.
   */
  function plan(items: PlannedItem[], copyBefore: boolean[], rects: ScreenRect[] = []): ScreenRect[] {
    const itemRects: (ScreenRect | null)[] = [];

    TransparentPass.PlanItemRects(items, (planned) => planned.strength, (planned, out) => Object.assign(out, planned.bounds), itemRects);
    TransparentPass.PlanCopyRects(copyBefore, itemRects, rects);

    return rects;
  }

  void test('makes no rectangle when nothing is copied', () => {
    assert.deepEqual(plan([item(0, 0.1, 0.1, 0.2, 0.2)], [false]), []);
  });

  void test('grows the rectangle by how far the surface can shift', () => {
    const [rect] = plan([item(1, 0.4, 0.4, 0.5, 0.5)], [true]);

    assertNear(rect.x0, 0.4 - REFRACTION_MAX_SHIFT);
    assertNear(rect.y1, 0.5 + REFRACTION_MAX_SHIFT);
  });

  // `_qs_waterrefraction 2` or a material's `refraction` shift further: with a fixed padding they would sample old
  // pixels around the edge of the surface
  void test('grows it further for a stronger surface, strength has no upper limit', () => {
    const [rect] = plan([item(3, 0.4, 0.4, 0.5, 0.5)], [true]);

    assertNear(rect.x0, 0.4 - 3 * REFRACTION_MAX_SHIFT);
    assertNear(rect.x1, 0.5 + 3 * REFRACTION_MAX_SHIFT);
  });

  void test('covers every item of a run, not only the one the copy is made for', () => {
    const rects = plan([item(1, 0.1, 0.1, 0.2, 0.2), item(1, 0.7, 0.6, 0.8, 0.9)], [true, false]);

    assert.equal(rects.length, 1);
    assertNear(rects[0].x0, 0.1 - REFRACTION_MAX_SHIFT);
    assertNear(rects[0].y1, 0.9 + REFRACTION_MAX_SHIFT);
  });

  void test('gives each copy its own rectangle, in drawing order', () => {
    const rects = plan([item(1, 0.1, 0.1, 0.2, 0.2), item(1, 0.7, 0.7, 0.8, 0.8)], [true, true]);

    assert.equal(rects.length, 2);
    assertNear(rects[0].x1, 0.2 + REFRACTION_MAX_SHIFT);
    assertNear(rects[1].x0, 0.7 - REFRACTION_MAX_SHIFT);
  });

  void test('leaves out items that do not refract, they sample nothing', () => {
    const rects = plan([item(0, 0.0, 0.0, 1.0, 1.0), item(1, 0.4, 0.4, 0.5, 0.5), item(0, 0.0, 0.0, 1.0, 1.0)], [false, true, false]);

    assertNear(rects[0].x0, 0.4 - REFRACTION_MAX_SHIFT);
    assertNear(rects[0].x1, 0.5 + REFRACTION_MAX_SHIFT);
  });

  void test('starts over on a reused array, nothing of the last frame stays in a rectangle', () => {
    const rects = plan([item(1, 0.0, 0.0, 1.0, 1.0)], [true]);

    plan([item(1, 0.4, 0.4, 0.5, 0.5)], [true], rects);

    assert.equal(rects.length, 1);
    assertNear(rects[0].x0, 0.4 - REFRACTION_MAX_SHIFT);
  });

  void test('asks for the same shift as the shader, or the copy stops short of what it samples', () => {
    const chunk = readFileSync(new URL('../../source/engine/client/shaders/include/refraction.glsl', import.meta.url), 'utf8');

    assert.equal(Number(/const float REFRACTION_MAX_SHIFT = ([\d.]+);/.exec(chunk)![1]), REFRACTION_MAX_SHIFT);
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

  void test('asks for it for the glass of a brush entity only within the distance its glass refracts at', () => {
    const glass = new BrushModel('*1');
    const material = new BaseMaterial('glass', 64, 64);

    material.flags = MaterialFlags.MF_TRANSPARENT | MaterialFlags.MF_REFRACT;
    glass.textures.push(material);
    glass.chains.push([0, 0, 6]);
    restores.push(patchMembers(PostProcess, { active: true }));
    restores.push(patchMembers(rendererCvars, { refraction: { value: 1 }, refractionDistance: { value: 1024 }, drawturbulents: { value: 1 } }));
    brushRenderer.prepareRefraction(useWorld(undefined, null));
    restores.push(() => { brushRenderer.prepareRefraction(null); });

    const pane = { model: glass, alpha: 1.0 } as unknown as ClientEdict;
    // beyond r_refraction_distance the glass is drawn by `brush`, which does not march
    const far = { dist: 2048, kind: TransparentKind.Entity, data: pane };

    assert.ok(mayMarch(item(TransparentKind.Entity, pane)));
    assert.equal(mayMarch(far), false);
    assert.equal(mayMarch(item(TransparentKind.Entity, entity(new BrushModel('*2')))), false);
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

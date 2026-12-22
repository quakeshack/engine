import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';

import Vector from '../../source/shared/Vector.ts';
import { BrushModel } from '../../source/engine/common/model/BSP.ts';
import { SpriteModel } from '../../source/engine/common/model/SpriteModel.ts';
import type { ClientEdict } from '../../source/engine/client/ClientEntities.ts';
import { clientRuntimeState } from '../../source/engine/client/ClientState.ts';
import { BrushModelRenderer } from '../../source/engine/client/renderer/models/BrushModelRenderer.ts';
import { modelRendererRegistry } from '../../source/engine/client/renderer/models/ModelRendererRegistry.ts';
import { SpriteModelRenderer } from '../../source/engine/client/renderer/models/SpriteModelRenderer.ts';
import rendererCvars from '../../source/engine/client/renderer/resources/RendererCvars.ts';
import Camera from '../../source/engine/client/renderer/scene/Camera.ts';
import TransparentPass, { TransparentKind } from '../../source/engine/client/renderer/scene/TransparentPass.ts';
import { patchMembers } from '../support/clientState.ts';
import { installGlContext } from '../support/glEvents.ts';
import { createRecordingContext, type RecordingContext } from '../support/recordingContext.ts';
import GL from '../../source/engine/client/GL.ts';

/**
 * Builds the part of a client entity the pass reads.
 * @param model The model it draws.
 * @param origin Where it is.
 * @param alpha How opaque it is.
 * @returns The entity.
 */
function createEntity(model: BrushModel | SpriteModel, origin: Vector, alpha = 0.5): ClientEdict {
  return { model, origin, worldOrigin: origin, alpha } as unknown as ClientEdict;
}

/**
 * Builds an inline brush model whose geometry sits at the given world bounds, with one draw: a model without any
 * draws nothing, and the pass leaves it out.
 * @param mins Lower corner, in world units.
 * @param maxs Upper corner, in world units.
 * @returns The model.
 */
function createSubmodel(mins: Vector, maxs: Vector): BrushModel {
  const model = new BrushModel('*1');

  model.submodel = true;
  model.mins = mins;
  model.maxs = maxs;
  model.chains = [[0, 0, 6]];

  return model;
}

void describe('TransparentPass.Collect', () => {
  let visibleEntities: ClientEdict[] = [];
  let restores: Array<() => void> = [];
  const previousVieworg = new Vector();

  beforeEach(() => {
    visibleEntities = [];
    previousVieworg.set(Camera.refdef.vieworg);
    Camera.refdef.vieworg.setTo(0, 0, 0);

    modelRendererRegistry.register(new BrushModelRenderer());
    modelRendererRegistry.register(new SpriteModelRenderer());

    restores = [
      patchMembers(rendererCvars, { drawentities: { value: 1 } }),
      patchMembers(clientRuntimeState, {
        clientEntities: {
          * iterateVisibleEntities() {
            yield* visibleEntities;
          },
        },
      }),
    ];
  });

  afterEach(() => {
    for (const restore of restores.reverse()) {
      restore();
    }

    Camera.refdef.vieworg.set(previousVieworg);
    modelRendererRegistry.clear();
  });

  // The world entity has no brush model here, so only decals, particles and entities are gathered.
  const worldEntity = { model: null } as unknown as ClientEdict;

  void test('ranks a sprite by the distance of its origin', () => {
    visibleEntities.push(createEntity(new SpriteModel('sprites/flame.spr'), new Vector(300, 0, 0)));

    const items = TransparentPass.Collect(worldEntity);

    assert.equal(items.length, 1);
    assert.equal(items[0].kind, TransparentKind.Sprite);
    assert.equal(items[0].dist, 300);
  });

  void test('ranks a brush entity by how far its geometry is, not by its origin', () => {
    // An inline brush model keeps its vertices at world coordinates, so a func_wall that never moves has
    // the origin 0 0 0 wherever it is in the map. This one is a window 500 units along +x.
    const window = createEntity(
      createSubmodel(new Vector(500, -64, -64), new Vector(508, 64, 64)),
      new Vector(0, 0, 0),
    );
    visibleEntities.push(window);

    const items = TransparentPass.Collect(worldEntity);

    assert.equal(items.length, 1);
    assert.equal(items[0].kind, TransparentKind.Entity);
    assert.equal(items[0].dist, 500);
  });

  void test('offsets the bounds of a brush entity by its origin', () => {
    // A door that has moved 100 units: geometry at x 200..208 at rest, entity origin x = 100.
    const door = createEntity(
      createSubmodel(new Vector(200, -32, -32), new Vector(208, 32, 32)),
      new Vector(100, 0, 0),
    );
    visibleEntities.push(door);

    const items = TransparentPass.Collect(worldEntity);

    assert.equal(items[0].dist, 300);
  });

  void test('bounds a brush model that is not a submodel by its radius around the origin', () => {
    // A pickup like b_batt0.bsp is its own file: the vertices are centered on the origin.
    const model = new BrushModel('maps/b_batt0.bsp');
    model.radius = 16;
    model.chains = [[0, 0, 6]];
    visibleEntities.push(createEntity(model, new Vector(0, 200, 0)));

    const items = TransparentPass.Collect(worldEntity);

    assert.equal(items[0].dist, 184);
  });

  void test('is zero for a view origin inside the bounds of a brush entity', () => {
    // The nearest point of a box that contains the view is the view itself, which is how a window the
    // player stands in ranks in front of everything that is further away.
    visibleEntities.push(createEntity(
      createSubmodel(new Vector(-64, -64, -64), new Vector(64, 64, 64)),
      new Vector(0, 0, 0),
    ));

    const items = TransparentPass.Collect(worldEntity);

    assert.equal(items[0].dist, 0);
  });

  void test('draws a sprite in front of a window that is behind it, and a nearer window in front of a sprite', () => {
    const farWindow = createEntity(
      createSubmodel(new Vector(500, -64, -64), new Vector(508, 64, 64)),
      new Vector(0, 0, 0),
    );
    const nearWindow = createEntity(
      createSubmodel(new Vector(100, -64, -64), new Vector(108, 64, 64)),
      new Vector(0, 0, 0),
    );
    const sprite = createEntity(new SpriteModel('sprites/flame.spr'), new Vector(300, 0, 0));
    visibleEntities.push(nearWindow, sprite, farWindow);

    const items = [...TransparentPass.Collect(worldEntity)].sort(TransparentPass.Compare);

    assert.deepEqual(items.map((item) => item.data), [farWindow, sprite, nearWindow]);
  });

  void describe('RenderSprites, for a mirrored view', () => {
    let drawn: ClientEdict[] = [];
    let recording: RecordingContext = null!;

    beforeEach(() => {
      const sprites = modelRendererRegistry.getRendererForModelClass(SpriteModel)!;

      drawn = [];
      recording = createRecordingContext();
      restores.push(
        installGlContext(recording.gl),
        patchMembers(GL, { StreamFlush: () => undefined }),
        patchMembers(sprites, {
          setupRenderState: () => undefined,
          cleanupRenderState: () => undefined,
          render: (_model: unknown, entity: ClientEdict) => {
            drawn.push(entity);
          },
        }),
      );
    });

    /**
     * @returns The last switch of blending and the last depth mask the calls left: what the next pass inherits.
     */
    function stateLeft(): string[] {
      const blending = recording.log.filter((line) => line === 'enable(BLEND)' || line === 'disable(BLEND)').at(-1);

      return [blending ?? 'blending untouched', recording.calls('depthMask').at(-1) ?? 'depth mask untouched'];
    }

    void test('draws only the sprites that show, the farthest first, so no translucent model reaches the sprite renderer', () => {
      const window = createEntity(createSubmodel(new Vector(100, -64, -64), new Vector(108, 64, 64)), new Vector(0, 0, 0));
      const near = createEntity(new SpriteModel('sprites/flame.spr'), new Vector(150, 0, 0));
      const far = createEntity(new SpriteModel('sprites/flame.spr'), new Vector(300, 0, 0));
      const faded = createEntity(new SpriteModel('sprites/flame.spr'), new Vector(200, 0, 0), 0.0);

      TransparentPass.RenderSprites([window, near, far, faded]);

      assert.deepEqual(drawn, [far, near]);
    });

    // the mirrored view's opaque part, drawn before the sprites of the next plane's view, writes depth and does not blend
    void test('leaves blending off and depth writes on', () => {
      const sprite = createEntity(new SpriteModel('sprites/flame.spr'), new Vector(300, 0, 0));

      TransparentPass.RenderSprites([sprite]);
      assert.deepEqual(stateLeft(), ['disable(BLEND)', 'depthMask(true)']);
    });

    void test('draws nothing while entities are not drawn', () => {
      restores.push(patchMembers(rendererCvars, { drawentities: { value: 0 } }));
      TransparentPass.RenderSprites([createEntity(new SpriteModel('sprites/flame.spr'), new Vector(300, 0, 0))]);

      assert.deepEqual(drawn, []);
    });
  });

  void describe('with a view looking along +x', () => {
    const previous = { vpn: Camera.vpn, vup: Camera.vup, vright: Camera.vright, fovX: Camera.refdef.fov_x, fovY: Camera.refdef.fov_y };

    beforeEach(() => {
      const { forward, right, up } = new Vector(0, 0, 0).angleVectors();

      Camera.vpn = forward;
      Camera.vright = right;
      Camera.vup = up;
      Camera.refdef.fov_x = 90;
      Camera.refdef.fov_y = 90;
      Camera.SetFrustum();
    });

    afterEach(() => {
      Camera.vpn = previous.vpn;
      Camera.vup = previous.vup;
      Camera.vright = previous.vright;
      Camera.refdef.fov_x = previous.fovX;
      Camera.refdef.fov_y = previous.fovY;
      Camera.SetFrustum();
    });

    // Glass behind the camera used to make it into the pass and pay for a full-screen copy of the scene: the copies
    // are planned from these items, and the frustum check only came when drawing them. On a map with its glass in
    // func_walls that was half of what refraction cost.
    void test('leaves out a window behind the view', () => {
      visibleEntities.push(createEntity(
        createSubmodel(new Vector(-508, -64, -64), new Vector(-500, 64, 64)),
        new Vector(0, 0, 0),
      ));

      assert.equal(TransparentPass.Collect(worldEntity).length, 0);
    });

    void test('leaves out a window beside the view, out of the frustum but in front of the camera', () => {
      visibleEntities.push(createEntity(
        createSubmodel(new Vector(100, 500, -64), new Vector(108, 628, 64)),
        new Vector(0, 0, 0),
      ));

      assert.equal(TransparentPass.Collect(worldEntity).length, 0);
    });

    void test('keeps a window that a door swung into the view, by its origin and not where its model sits', () => {
      visibleEntities.push(createEntity(
        createSubmodel(new Vector(-508, -64, -64), new Vector(-500, 64, 64)),
        new Vector(1000, 0, 0),
      ));

      assert.equal(TransparentPass.Collect(worldEntity).length, 1);
    });

    void test('keeps a long wall of windows that wraps around the view, though most of it is out of view', () => {
      visibleEntities.push(createEntity(
        createSubmodel(new Vector(-800, -800, -64), new Vector(800, 800, 64)),
        new Vector(0, 0, 0),
      ));

      assert.equal(TransparentPass.Collect(worldEntity).length, 1);
    });

    void test('leaves out a brush model that is not a submodel by its radius', () => {
      const model = new BrushModel('maps/b_batt0.bsp');

      model.radius = 16;
      model.chains = [[0, 0, 6]];
      visibleEntities.push(createEntity(model, new Vector(-200, 0, 0)));

      assert.equal(TransparentPass.Collect(worldEntity).length, 0);
    });

    void test('still takes a sprite behind the view, which has no frustum check of its own here', () => {
      visibleEntities.push(createEntity(new SpriteModel('sprites/flame.spr'), new Vector(-300, 0, 0)));

      assert.equal(TransparentPass.Collect(worldEntity).length, 1);
    });
  });
});

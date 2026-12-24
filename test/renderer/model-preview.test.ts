import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, describe, mock, test } from 'node:test';

import type { ClientEdict } from '../../source/engine/client/ClientEntities.ts';
import GL from '../../source/engine/client/GL.ts';
import VID from '../../source/engine/client/VID.ts';
import EntityLighting from '../../source/engine/client/renderer/lighting/EntityLighting.ts';
import { ModelRenderer } from '../../source/engine/client/renderer/models/ModelRenderer.ts';
import { modelRendererRegistry } from '../../source/engine/client/renderer/models/ModelRendererRegistry.ts';
import rendererCvars from '../../source/engine/client/renderer/resources/RendererCvars.ts';
import Camera from '../../source/engine/client/renderer/scene/Camera.ts';
import FrameUniforms from '../../source/engine/client/renderer/scene/FrameUniforms.ts';
import ModelPreview, { type DrawModelOptions } from '../../source/engine/client/renderer/scene/ModelPreview.ts';
import { BaseModel } from '../../source/engine/common/model/BaseModel.ts';
import Vector from '../../source/shared/Vector.ts';
import { assertNear } from '../support/assertions.ts';
import { patchMembers } from '../support/clientState.ts';
import { createCvarStub } from '../support/cvarStub.ts';
import { installGlContext } from '../support/glEvents.ts';
import { createRecordingContext, type RecordingContext } from '../support/recordingContext.ts';

/** A model class no real renderer is registered for. */
class FigureModel extends BaseModel {}

/** Calls the test back in the middle of a preview, when the camera and the state are the preview's. */
class FigureRenderer extends ModelRenderer {
  onRender: (entity: ClientEdict) => void = () => {};

  override getModelClass(): typeof BaseModel {
    return FigureModel;
  }

  override setupRenderState(): void {}

  override render(_model: BaseModel, entity: ClientEdict): void {
    this.onRender(entity);
  }

  override cleanupRenderState(): void {}
}

/** A rectangle in pixels of the framebuffer. */
interface PixelRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * A model that is neither a cube nor around its origin, like a weapon lying on the floor.
 * @returns The model.
 */
function createFigure(): FigureModel {
  const model = new FigureModel('progs/figure.mdl');

  model.mins = new Vector(-10, -4, 0);
  model.maxs = new Vector(30, 6, 12);

  return model;
}

void describe('ModelPreview', () => {
  const renderer = new FigureRenderer();
  let context: RecordingContext;
  let restores: Array<() => void> = [];
  let model: FigureModel;
  let uploads: object[] = [];

  /**
   * @param method `viewport` or `scissor`.
   * @returns The rectangle its last call set.
   */
  function lastRect(method: string): PixelRect {
    const [x, y, width, height] = context.invocations(method).at(-1) as number[];

    return { x, y, width, height };
  }

  /**
   * @returns Where a point of the model ends up in the framebuffer, through the camera and the viewport of the moment.
   */
  function project(entity: ClientEdict, point: Vector): { x: number; y: number; distance: number } {
    const axes = entity.lerp.rotationMatrix;
    const world = new Vector(
      axes[0] * point[0] + axes[3] * point[1] + axes[6] * point[2],
      axes[1] * point[0] + axes[4] * point[1] + axes[7] * point[2],
      axes[2] * point[0] + axes[5] * point[1] + axes[8] * point[2],
    ).add(entity.lerp.origin).subtract(Camera.refdef.vieworg);
    const distance = world.dot(Camera.vpn);
    const viewport = lastRect('viewport');

    return {
      x: viewport.x + (world.dot(Camera.vright) * Camera.perspective[0] / distance + 1) * 0.5 * viewport.width,
      y: viewport.y + (world.dot(Camera.vup) * Camera.perspective[5] / distance + 1) * 0.5 * viewport.height,
      distance,
    };
  }

  /** Draws the figure and hands the test the entity while the preview is being drawn. */
  function drawFigure(rect: readonly [number, number, number, number], options: DrawModelOptions, onRender: (entity: ClientEdict) => void): void {
    let rendered = 0;

    renderer.onRender = (entity) => {
      rendered++;
      onRender(entity);
    };
    ModelPreview.Draw(...rect, model, options);

    assert.equal(rendered, 1);
  }

  before(() => { modelRendererRegistry.register(renderer); });

  beforeEach(() => {
    context = createRecordingContext();
    model = createFigure();
    uploads = [];
    renderer.onRender = () => {};
    restores = [
      installGlContext(context.gl),
      patchMembers(VID, { width: 640, height: 480, pixelRatio: 2 }),
      patchMembers(rendererCvars, { gamma: createCvarStub(1) }),
    ];
    mock.method(GL, 'StreamFlush', () => {});
    mock.method(FrameUniforms, 'Upload', (overrides: object) => { uploads.push(overrides); });

    Camera.refdef.vieworg.setTo(100, 200, 300);
    Camera.refdef.viewangles.setTo(10, 20, 30);
    Camera.refdef.fov_x = 90;
    Camera.refdef.fov_y = 70;
    Camera.UpdateProjection(70, 4 / 3);
    Camera.UpdateView();
    Camera.SetFrustum();
    ModelPreview.beginFrame();
  });

  afterEach(() => {
    mock.restoreAll();

    for (const restore of restores.reverse()) {
      restore();
    }
  });

  void test('keeps a model inside its rectangle at every angle, and fills it at some yaw', () => {
    // a wide, a high and a square cell, tilts from below, above and leaning over
    for (const rect of [[20, 40, 200, 60], [300, 10, 50, 150], [0, 380, 100, 100]] as const) {
      for (const [pitch, roll] of [[0, 0], [20, 0], [-60, 0], [90, 0], [25, 40]]) {
        let fullest = 0;

        for (let yaw = 0; yaw < 360; yaw += 5) {
          drawFigure([...rect], { angles: [pitch, yaw, roll] }, (entity) => {
            const cell = lastRect('scissor');

            for (let corner = 0; corner < 8; corner++) {
              const { x, y, distance } = project(entity, new Vector(
                (corner & 1) !== 0 ? model.maxs[0] : model.mins[0],
                (corner & 2) !== 0 ? model.maxs[1] : model.mins[1],
                (corner & 4) !== 0 ? model.maxs[2] : model.mins[2],
              ));
              const reach = Math.max(
                Math.abs(x - cell.x - cell.width / 2) / (cell.width / 2),
                Math.abs(y - cell.y - cell.height / 2) / (cell.height / 2),
              );

              assert.ok(distance > 4, `in front of the near plane at ${pitch} ${yaw} ${roll}`);
              assert.ok(reach < 1.0001, `reaches ${reach} at ${pitch} ${yaw} ${roll} in ${rect.join(' ')}`);
              fullest = Math.max(fullest, reach);
            }
          });
        }

        assert.ok(fullest > 0.97, `reaches only ${fullest} at ${pitch} ${roll} in ${rect.join(' ')}`);
      }
    }
  });

  void test('does not change the size of a model that turns', () => {
    const distances: number[] = [];

    for (const yaw of [0, 45, 90, 200]) {
      drawFigure([0, 0, 100, 100], { angles: [20, yaw, 0] }, (entity) => {
        distances.push(project(entity, new Vector(10, 1, 6)).distance);
      });
    }

    for (const distance of distances) {
      assertNear(distance, distances[0], 1e-3);
    }
  });

  void test('turns like a turntable: yaw first, then the tilt toward the viewer, then the lean on the screen', () => {
    /**
     * @returns Which way an axis of the model points for the viewer: right, up, toward them.
     */
    const directionOf = (angles: number[], axis: Vector): number[] => {
      let direction: number[] = [];

      drawFigure([0, 0, 100, 100], { angles }, (entity) => {
        const [x, y, z] = [0, 1, 2].map((row) => (
          entity.lerp.rotationMatrix[row] * axis[0] + entity.lerp.rotationMatrix[row + 3] * axis[1] + entity.lerp.rotationMatrix[row + 6] * axis[2]
        ));
        const pointing = new Vector(x, y, z);

        direction = [pointing.dot(Camera.vright), pointing.dot(Camera.vup), -pointing.dot(Camera.vpn)];
      });

      return direction;
    };
    const nose = new Vector(1, 0, 0);
    const top = new Vector(0, 0, 1);
    const [sine, cosine] = [Math.sin(Math.PI / 6), Math.cos(Math.PI / 6)];
    const cases: ReadonlyArray<readonly [number[], Vector, readonly number[]]> = [
      [[0, 0, 0], nose, [0, 0, 1]],
      [[0, 90, 0], nose, [1, 0, 0]],
      [[0, 90, 0], top, [0, 1, 0]],
      // the top comes toward the viewer whatever the yaw is, and a nose to the side stays level
      [[30, 0, 0], top, [0, cosine, sine]],
      [[30, 90, 0], top, [0, cosine, sine]],
      [[30, 90, 0], nose, [1, 0, 0]],
      // counterclockwise: a nose to the right goes up
      [[0, 90, 30], nose, [cosine, sine, 0]],
    ];

    for (const [angles, axis, expected] of cases) {
      const actual = directionOf(angles, axis);

      for (let i = 0; i < 3; i++) {
        assertNear(actual[i], expected[i], 1e-5);
      }
    }
  });

  void test('draws into the pixels of the rectangle, counted from the bottom of the screen', () => {
    drawFigure([10, 20, 100, 50], {}, () => {
      // two pixels per screen pixel; 480 - 20 - 50 = 410 below the rectangle
      assert.deepEqual(context.invocations('scissor'), [[20, 820, 200, 100]]);
      // a square around the middle of the rectangle
      assert.deepEqual(context.invocations('viewport'), [[20, 770, 200, 200]]);
      // after the scissor, or the depth of the whole screen would go
      assert.ok(context.log.indexOf('enable(SCISSOR_TEST)') < context.log.indexOf('clear(DEPTH_BUFFER_BIT)'));
    });
  });

  void test('writes the uniforms once for all previews of a frame, and again in the next', () => {
    for (let frame = 1; frame <= 2; frame++) {
      ModelPreview.beginFrame();
      ModelPreview.Draw(0, 0, 100, 100, model);
      ModelPreview.Draw(100, 0, 300, 50, model, { angles: [10, 20, 0] });

      assert.equal(uploads.length, frame);
    }
  });

  // the pose of a skeletal model is kept per entity and frame: the second figure would stand like the first
  void test('draws the previews of a frame with an entity each', () => {
    const entities: ClientEdict[] = [];

    drawFigure([0, 0, 100, 100], { skin: 2, frame: 3 }, (entity) => {
      entities.push(entity);
      assert.deepEqual([entity.skinnum, entity.frame], [2, 3]);
    });
    drawFigure([0, 0, 100, 100], {}, (entity) => {
      entities.push(entity);
      assert.deepEqual([entity.skinnum, entity.frame], [0, 0]);
    });

    assert.notEqual(entities[0], entities[1]);
  });

  void test('lights the model by itself, only while it is drawn', () => {
    const sampled = mock.method(EntityLighting, 'GetEntityLightSamplePoint');

    drawFigure([0, 0, 100, 100], {}, (entity) => {
      const [ambient, shade] = EntityLighting.CalculateLightValues(entity);

      assert.equal(ModelPreview.drawing, true);
      assert.ok(Math.min(...ambient, ...shade) > 0);
    });

    assert.equal(sampled.mock.callCount(), 0);
    assert.equal(ModelPreview.drawing, false);
  });

  /**
   * @returns Everything the rest of the frame, and the game, reads from the camera.
   */
  function cameraState(): number[] {
    return [
      ...Camera.refdef.vieworg, ...Camera.refdef.viewangles, Camera.refdef.fov_x, Camera.refdef.fov_y, ...Camera.perspective,
      ...Camera.vpn, ...Camera.vright, ...Camera.vup, ...Camera.viewMatrix!, ...Camera.projectionMatrix!,
      ...Camera.frustum.flatMap((plane) => [...plane.normal, plane.dist]),
    ];
  }

  void test('gives the camera and the 2D state back, also when the renderer fails', () => {
    const before = cameraState();

    ModelPreview.Draw(0, 0, 100, 100, model, { angles: [20, 30, 0] });
    assert.deepEqual(cameraState(), before);

    context.log.length = 0;
    renderer.onRender = () => { throw new RangeError('broken model'); };
    assert.throws(() => { ModelPreview.Draw(0, 0, 100, 100, model); }, RangeError);

    assert.deepEqual(cameraState(), before);
    assert.equal(ModelPreview.drawing, false);
    assert.deepEqual(context.log.slice(-5), [
      'disable(SCISSOR_TEST)',
      'disable(DEPTH_TEST)',
      'disable(CULL_FACE)',
      'viewport(0, 0, 1280, 960)',
      'blendFuncSeparate(SRC_ALPHA, ONE_MINUS_SRC_ALPHA, 1, 1)',
    ]);
  });

  void test('draws nothing into an empty rectangle or for a model without a renderer', () => {
    renderer.onRender = () => { assert.fail('drawn'); };
    ModelPreview.Draw(0, 0, 0, 100, model);
    ModelPreview.Draw(0, 0, 100, -1, model);
    ModelPreview.Draw(0, 0, 100, 100, new (class UnknownModel extends BaseModel {})('progs/unknown.xyz'));

    assert.deepEqual(context.log, []);
    assert.equal(uploads.length, 0);
  });
});

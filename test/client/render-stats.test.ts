import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, mock, test } from 'node:test';

import Draw from '../../source/engine/client/Draw.ts';
import FrameProfiler from '../../source/engine/client/FrameProfiler.ts';
import RenderStats from '../../source/engine/client/renderer/scene/RenderStats.ts';
import rendererCvars from '../../source/engine/client/renderer/resources/RendererCvars.ts';
import { createMutableCvarStub } from '../support/cvarStub.ts';
import { patchMembers } from '../support/clientState.ts';
import { createCvarStub } from '../support/cvarStub.ts';
import GL from '../../source/engine/client/GL.ts';
import R from '../../source/engine/client/R.ts';
import { ClientEdict } from '../../source/engine/client/ClientEntities.ts';
import { ModelRenderer } from '../../source/engine/client/renderer/models/ModelRenderer.ts';
import { modelRendererRegistry } from '../../source/engine/client/renderer/models/ModelRendererRegistry.ts';
import PlanarReflections from '../../source/engine/client/renderer/scene/PlanarReflections.ts';
import { BaseModel } from '../../source/engine/common/model/BaseModel.ts';

void describe('RenderStats.Print', () => {
  let restoreCvars: () => void;
  let drawn: string[];

  beforeEach(() => {
    drawn = [];
    restoreCvars = patchMembers(rendererCvars, { speeds: createMutableCvarStub(0) });
    mock.method(Draw, 'String', (_x: number, _y: number, text: string) => {
      drawn.push(text);
      return 0;
    });
    RenderStats.lines.length = 0;
    RenderStats.lines.push('counter line');
    FrameProfiler.lines.length = 0;
    FrameProfiler.lines.push('section line');
  });

  afterEach(() => {
    mock.restoreAll();
    restoreCvars();
    RenderStats.lines.length = 0;
    FrameProfiler.lines.length = 0;
  });

  void test('draws nothing while r_speeds is 0', () => {
    RenderStats.Print(60);

    assert.deepEqual(drawn, []);
  });

  void test('draws only the frame rate for r_speeds 1', () => {
    rendererCvars.speeds.set(1);

    RenderStats.Print(60);

    assert.deepEqual(drawn, ['60.0 FPS']);
  });

  void test('draws the counters and the sections as well for r_speeds 2', () => {
    rendererCvars.speeds.set(2);

    RenderStats.Print(60);

    assert.deepEqual(drawn, ['60.0 FPS', 'counter line', 'section line']);
  });

  void test('keeps drawing the details for r_speeds 3', () => {
    rendererCvars.speeds.set(3);

    RenderStats.Print(60);

    assert.deepEqual(drawn, ['60.0 FPS', 'counter line', 'section line']);
  });
});

void describe('R.DrawEntities counters', () => {
  /** A model class only the renderer of these tests draws. */
  class CrowdModel extends BaseModel {}

  /** Draws an entity in front of the camera (x >= 0) with one draw call and culls the others. */
  class CrowdRenderer extends ModelRenderer {
    override getModelClass(): typeof BaseModel {
      return CrowdModel;
    }

    override get profileName(): string {
      return 'crowd';
    }

    override setupRenderState(): void {}

    override cleanupRenderState(): void {}

    override render(_model: BaseModel, entity: ClientEdict): void {
      if (entity.origin[0] < 0) {
        return;
      }

      RenderStats.c_model_draws++;
    }
  }

  const previousDrawEntities = rendererCvars.drawentities;

  beforeEach(() => {
    rendererCvars.drawentities = createCvarStub(1);
    modelRendererRegistry.register(new CrowdRenderer());
    mock.method(GL, 'StreamFlush', () => {});
    RenderStats.Reset();
  });

  afterEach(() => {
    mock.restoreAll();
    modelRendererRegistry.unregisterForModelClass(CrowdModel);
    rendererCvars.drawentities = previousDrawEntities;
    RenderStats.Reset();
  });

  /**
   * @returns An entity of the crowd at x.
   */
  function crowdEntity(num: number, x: number): ClientEdict {
    const entity = new ClientEdict(num);
    entity.model = new CrowdModel(`progs/crowd${num}.mdl`);
    entity.origin.setTo(x, 0, 0);
    return entity;
  }

  // r_speeds counted every entity handed to a renderer as drawn, also the ones it culled.
  void test('counts a culled entity as visible, not as drawn', () => {
    R.DrawEntities([crowdEntity(1, 10), crowdEntity(2, -10), crowdEntity(3, 20)]);

    assert.equal(RenderStats.c_visible_entities, 3);
    assert.equal(RenderStats.c_entities, 2);
    assert.equal(RenderStats.c_model_draws, 2);
  });

  void test('leaves the entities of a mirrored view out', () => {
    mock.getter(PlanarReflections, 'rendering', () => true);

    R.DrawEntities([crowdEntity(1, 10)]);

    assert.equal(RenderStats.c_visible_entities, 0);
    assert.equal(RenderStats.c_entities, 0);
    assert.equal(RenderStats.c_model_draws, 1, 'the draw is work of the frame');
  });
});

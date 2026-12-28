import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';

import R from '../../source/engine/client/R.ts';
import GL, { GLRenderTexture, GLTextureArray } from '../../source/engine/client/GL.ts';
import type { GLProgramInfo } from '../../source/engine/client/GL.ts';
import Frame from '../../source/engine/client/renderer/frame/Frame.ts';
import RenderTarget from '../../source/engine/client/renderer/frame/RenderTarget.ts';
import PostProcess from '../../source/engine/client/renderer/postprocess/PostProcess.ts';
import ScreenSpaceReflections from '../../source/engine/client/renderer/postprocess/ScreenSpaceReflections.ts';
import { modelRendererRegistry } from '../../source/engine/client/renderer/models/ModelRendererRegistry.ts';
import EnvProbeBaker from '../../source/engine/client/renderer/lighting/EnvProbeBaker.ts';
import DefaultTextures from '../../source/engine/client/renderer/resources/DefaultTextures.ts';
import rendererCvars from '../../source/engine/client/renderer/resources/RendererCvars.ts';
import Camera from '../../source/engine/client/renderer/scene/Camera.ts';
import { eventBus } from '../../source/engine/common/EventBus.ts';
import { patchMembers, useClientStateOf } from '../support/clientState.ts';
import { createMutableCvarStub } from '../support/cvarStub.ts';
import { publishGlReady } from '../support/glEvents.ts';
import { createRecordingContext, type RecordingContext, createNamingProgram } from '../support/recordingContext.ts';

// Screen-space reflections: the small view drawn before the scene, the passes on it (a depth pyramid, the march, the
// temporal pass), and the opaque pass of the scene that shows their result.
void describe('ScreenSpaceReflections', () => {
  const previousContext = GL.gl;
  let recording: RecordingContext = null!;
  let restores: Array<() => void> = [];

  /** What `DefaultTextures.null_texture` is in these tests: a texture of the recording context. */
  let emptyTexture: string = null!;

  /** What `DefaultTextures.emptyReflectionArray` is in these tests. */
  let emptyArray: string = null!;

  /** The program every pass uses: its uniform and sampler locations are their own names, so the record names them. */
  let program: GLProgramInfo = null!;

  /** Whether the view holds a surface that takes the result, as `BrushModelRenderer.takesScreenReflection` says. */
  let reflectorInView = true;

  /** What was bound and drawn into, and where, whenever the small view was drawn. */
  let views: Array<{ target: RenderTarget; rendering: boolean; viewport: string }> = [];

  beforeEach(() => {
    recording = createRecordingContext();
    GL.gl = recording.gl;
    publishGlReady(recording.gl);

    const texture = new GLRenderTexture();
    const array = new GLTextureArray();

    // the recording context's textures are labeled objects
    emptyTexture = (texture.texture as unknown as { label: string }).label;

    emptyArray = (array.texture as unknown as { label: string }).label;
    program = createNamingProgram();

    views = [];
    reflectorInView = true;
    restores = [
      useClientStateOf({ state: { worldmodel: {}, clientEntities: { iterateVisibleEntities: () => [] } } }),
      patchMembers(modelRendererRegistry, { getRendererForModelClass: () => ({ takesScreenReflection: () => reflectorInView }) }),
      patchMembers(EnvProbeBaker, { isHDR: true }),
      patchMembers(R, {
        RenderReflectedView: () => {
          views.push({ target: RenderTarget.bound!, rendering: ScreenSpaceReflections.rendering, viewport: recording.calls('viewport').at(-1)! });
        },
      }),
      patchMembers(rendererCvars, { ssr: createMutableCvarStub(1), envProbe: createMutableCvarStub(1), envProbeEmissive: createMutableCvarStub(3), ssrDebug: createMutableCvarStub(0), ssrRows: createMutableCvarStub(360) }),
      patchMembers(GL, { UseProgram: () => program, programs: [program] }),
      patchMembers(DefaultTextures, { null_texture: texture, emptyReflectionArray: array }),
    ];

    PostProcess.init();
    ScreenSpaceReflections.invalidate();
  });

  afterEach(() => {
    for (const restore of restores.reverse()) {
      restore();
    }

    PostProcess.msaa!.free();
    PostProcess.msaaHighResolution!.free();
    PostProcess.shutdown();
    eventBus.publish('gl.shutdown');
    GL.gl = previousContext;
  });

  /**
   * Runs a frame the way `R.RenderScene` does, up to what is blended: the small view and its passes, then the scene's
   * opaque pass.
   * @param width The scene's width.
   * @param height The scene's height.
   * @param samples The value of `gl_msaa`.
   * @param opaquePass What draws the opaque pass, nothing when left out.
   */
  function drawFrame(width: number, height: number, samples = 0, opaquePass: () => void = () => {}): void {
    Frame.beginFrame();
    recording.log.length = 0;
    ScreenSpaceReflections.Render(width, height);
    PostProcess.msaa!.set(String(samples));
    PostProcess.resize(width, height);
    PostProcess.begin();
    ScreenSpaceReflections.BeginOpaquePass();
    opaquePass();
    ScreenSpaceReflections.EndOpaquePass();
  }

  /**
   * The values one uniform was set to, in order.
   * @param method The `uniform*` method.
   * @param name The uniform.
   * @returns The values, one list per call.
   */
  function uniformValues(method: string, name: string): unknown[][] {
    return recording.invocations(method).filter((args) => args[0] === name).map((args) => args.slice(1));
  }

  /**
   * The arrays the temporal pass drew into, in order.
   * @returns The label of its texture per frame, every one attached with both layers.
   */
  function resultArrays(): string[] {
    const attached = recording.invocations('framebufferTextureLayer').map((args) => [(args[2] as { label: string }).label, args[4]] as const);

    assert.deepEqual(attached.map(([, layer]) => layer), attached.map((_attachment, index) => index % 2), 'the light and the ray of each result');

    return attached.filter(([, layer]) => layer === 0).map(([label]) => label);
  }

  /**
   * The array texture bound last.
   * @returns Its label.
   */
  function boundArray(): string {
    return /, (.+)\)$/.exec(recording.calls('bindTexture').filter((call) => call.startsWith('bindTexture(TEXTURE_2D_ARRAY')).at(-1)!)![1];
  }

  void describe('the frame', () => {
    // a pass that samples what it draws into, a target nothing drew into, or one left bound: the frame's record says so
    for (const samples of [0, 4]) {
      void test(`leaves no hazard in the frame's record at gl_msaa ${samples}`, () => {
        for (let frame = 0; frame < 2; frame++) {
          drawFrame(640, 480, samples);
          ScreenSpaceReflections.PrepareForwardMarch();
          PostProcess.end();

          assert.deepEqual(Frame.violations, []);
        }

        assert.deepEqual(Frame.records.map((record) => record.name).slice(0, 5), ['ssr-view', 'ssr-hiz', 'ssr-march', 'ssr-resolve', 'scene']);
      });
    }
  });

  void describe('Render', () => {
    // r_ssr or r_envprobe off: the frame must not pay for the small view, and a result kept from before would be shown
    // when they come back on
    void test('draws nothing without r_ssr or r_envprobe, and forgets its last result', () => {
      drawFrame(640, 480);
      PostProcess.end();
      drawFrame(640, 480);
      PostProcess.end();

      for (const variable of [rendererCvars.ssr, rendererCvars.envProbe]) {
        variable.set(0);
        views.length = 0;
        drawFrame(640, 480);
        PostProcess.end();

        assert.equal(views.length, 0);
        assert.deepEqual(recording.calls('drawArrays'), []);

        variable.set(1);
        drawFrame(640, 480);
        PostProcess.end();
      }

      // the first frame keeps nothing, the second most, the ones after the gaps none
      assert.deepEqual(uniformValues('uniform1f', 'uHistoryWeight').map(([weight]) => (weight as number) > 0), [false, true, false, false]);
    });

    void test('draws the small view at twice the march, no larger than the scene, cleared, and says so while it does', () => {
      drawFrame(3840, 2160, 4);

      assert.equal(views.length, 1);
      assert.equal(views[0].viewport, 'viewport(0, 0, 1280, 720)');
      assert.deepEqual([views[0].target.width, views[0].target.height, views[0].target.samples], [1280, 720, 0]);
      assert.equal(views[0].rendering, true);
      assert.equal(ScreenSpaceReflections.rendering, false);
      // what nothing draws keeps no reflection of an earlier frame
      assert.deepEqual(recording.calls('clearBufferfv').slice(0, 4).map((call) => call.split(', ')[1]), ['0', '1', '2', '3']);

      PostProcess.end();
      drawFrame(641, 481);

      assert.equal(views[1].viewport, 'viewport(0, 0, 641, 481)');
    });

    // R.SetupGL draws into whatever is bound when a frame is not captured
    void test('puts back the target that was bound', () => {
      const output = new RenderTarget({ name: 'output', color: [{ storage: 'texture' }], depth: null });

      output.bind();
      ScreenSpaceReflections.Render(640, 480);

      assert.equal(RenderTarget.bound, output);
      assert.deepEqual(recording.calls('enable').slice(-2), ['enable(DEPTH_TEST)', 'enable(CULL_FACE)']);
    });

    void test('frees its targets once they are not wanted, and makes them anew when they are again', () => {
      // r_ssr 0 or r_envprobe 0 kept all of them: tens of megabytes
      ScreenSpaceReflections.Render(640, 480);

      const bound = new Set(recording.invocations('bindFramebuffer').map((args) => (args[1] as { label: string } | null)?.label));

      rendererCvars.ssr.set(0);
      ScreenSpaceReflections.Render(640, 480);

      const deleted = recording.invocations('deleteFramebuffer').map((args) => (args[0] as { label: string }).label);

      // the small view's, the pyramid's, the march's and the temporal pass's
      assert.equal(new Set(deleted).size, 4);
      assert.ok(deleted.every((label) => bound.has(label)), 'only what the passes drew into');

      const deletedTextures = new Set(recording.calls('deleteTexture').map((call) => /texture \d+/.exec(call)![0]));

      assert.ok(resultArrays().every((label) => deletedTextures.has(label)), 'both results, which no target owns');

      recording.log.length = 0;
      ScreenSpaceReflections.Render(640, 480);

      assert.deepEqual(recording.calls('deleteFramebuffer'), [], 'freed once');

      rendererCvars.ssr.set(1);
      ScreenSpaceReflections.Render(640, 480);

      assert.equal(recording.calls('texStorage2D').length, 1, 'a new pyramid');
      assert.equal(recording.calls('texStorage3D').length, 2, 'two new results');
      assert.ok(recording.calls('drawArrays').length > 0);
    });

    void test('drops its targets on gl.shutdown without deleting them, and makes new ones on the next context', () => {
      ScreenSpaceReflections.Render(640, 480);
      recording.log.length = 0;

      assert.doesNotThrow(() => { eventBus.publish('gl.shutdown'); });
      assert.deepEqual(recording.log.filter((line) => line.startsWith('delete')), []);

      publishGlReady(recording.gl);
      ScreenSpaceReflections.Render(640, 480);

      assert.equal(recording.calls('texStorage2D').length, 1, 'a new pyramid');
      assert.deepEqual(recording.log.filter((line) => line.startsWith('delete')), []);
      // a result of the context that is gone is not blended in
      assert.deepEqual(uniformValues('uniform1f', 'uHistoryWeight').at(-1), [0]);
    });

    void test('fills every level of the depth pyramid from the one below, never sampling the level it draws into', () => {
      ScreenSpaceReflections.Render(640, 480);

      // 640 × 480 down to 1 × 1: 2^9 = 512 <= 640 < 1024, ten levels
      const levels = recording.invocations('texStorage2D')[0][1];

      assert.equal(levels, 10);
      assert.deepEqual(uniformValues('uniform1i', 'uHalve').map(([value]) => value), [0, 1, 1, 1, 1, 1, 1, 1, 1, 1]);

      const baseLevels = recording.invocations('texParameteri').filter((args) => args[1] === recording.gl.TEXTURE_BASE_LEVEL).map((args) => args[2]);

      // levels 1 to 9 read the level below; then the whole pyramid is sampled again
      assert.deepEqual(baseLevels, [0, 1, 2, 3, 4, 5, 6, 7, 8, 0]);

      // and the levels drawn into, in the same order: level n is drawn while level n - 1 is the only one sampled
      const attachments = recording.invocations('framebufferTexture2D');
      const pyramid = attachments.find((args) => args[4] === 1)![3];

      assert.deepEqual(attachments.filter((args) => args[3] === pyramid).map((args) => args[4]), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    });

    void test('marches and blends at half the scene size, rounded up', () => {
      ScreenSpaceReflections.Render(641, 481);

      assert.deepEqual(recording.calls('viewport').slice(-2), ['viewport(0, 0, 321, 241)', 'viewport(0, 0, 321, 241)']);
      assert.deepEqual(recording.invocations('texStorage3D').map((args) => args.slice(-3)), [[321, 241, 2], [321, 241, 2]]);
    });

    // the frame's record knows no array textures: a result blended with itself is a feedback loop nothing else reports
    void test('reads the last result and draws into the other one, in turns', () => {
      const read: string[] = [];

      for (let frame = 0; frame < 3; frame++) {
        ScreenSpaceReflections.Render(640, 480);
        read.push(boundArray());
      }

      const written = resultArrays();

      assert.equal(new Set(written).size, 2);
      assert.deepEqual(read.slice(1), written.slice(0, 2), 'what the frame before drew');
      assert.ok(read.every((label, frame) => label !== written[frame]));
    });

    // the cost of the passes grew with the screen: four times as much at 4K as at 1080p
    void test('stops growing with the scene at r_ssr_rows', () => {
      ScreenSpaceReflections.Render(3840, 2160);

      assert.deepEqual(recording.invocations('texStorage2D')[0].slice(-2), [1280, 720]);
      assert.deepEqual(recording.calls('viewport').slice(-2), ['viewport(0, 0, 640, 360)', 'viewport(0, 0, 640, 360)']);
    });

    void test('takes up a change of r_ssr_rows at the next frame, without the last result', () => {
      ScreenSpaceReflections.Render(1920, 1080);
      rendererCvars.ssrRows.set(540);
      ScreenSpaceReflections.Render(1920, 1080);

      assert.deepEqual(recording.invocations('texStorage2D').at(-1)!.slice(-2), [1920, 1080]);
      assert.ok(recording.calls('viewport').includes('viewport(0, 0, 960, 540)'));
      assert.deepEqual(uniformValues('uniform1f', 'uHistoryWeight').at(-1), [0]);
    });

    void test('keeps none of the last result in the first frame, most of it in the next, none after a resize', () => {
      ScreenSpaceReflections.Render(640, 480);
      ScreenSpaceReflections.Render(640, 480);
      ScreenSpaceReflections.Render(800, 600);

      assert.deepEqual(uniformValues('uniform1f', 'uHistoryWeight').map(([weight]) => (weight as number) > 0), [false, true, false]);
    });

    // reprojecting with this frame's camera would read the last result where the reflection is now: a smear while turning
    void test('reprojects the last result with the camera of the frame before', () => {
      Camera.refdef.vieworg.setTo(10, 20, 30);
      ScreenSpaceReflections.Render(640, 480);
      Camera.refdef.vieworg.setTo(40, 50, 60);
      ScreenSpaceReflections.Render(640, 480);

      // the uniform calls of both frames, in order: the second frame's is the camera of the first
      assert.deepEqual([...(uniformValues('uniform3fv', 'uPreviousViewOrigin').at(-1)![0] as Float32Array)], [10, 20, 30]);
    });
  });

  void describe('without a surface in view that takes the result', () => {
    /**
     * Draws frames until one of them runs no passes.
     * @param most How many frames to draw at most.
     * @returns How many frames ran them.
     */
    function drawUntilIdle(most: number): number {
      for (let frame = 0; frame < most; frame++) {
        views.length = 0;
        drawFrame(640, 480);
        PostProcess.end();

        if (views.length === 0) {
          return frame;
        }
      }

      return most;
    }

    // a map without reflecting materials paid for the small view and its passes in every frame
    void test('draws nothing and shows nothing', () => {
      reflectorInView = false;
      drawFrame(640, 480);
      ScreenSpaceReflections.PrepareForwardMarch();

      assert.equal(views.length, 0);
      assert.deepEqual(recording.calls('drawArrays'), []);
      assert.deepEqual(uniformValues('uniform2f', 'uTracedReflectionScale'), []);
    });

    void test('goes on for longer than the average takes to build, then stops and keeps its targets', () => {
      drawFrame(640, 480);
      PostProcess.end();
      reflectorInView = false;

      const frames = drawUntilIdle(200);

      // the temporal pass averages about twenty frames
      assert.ok(frames >= 20 && frames < 200, `${frames} frames`);

      // turning away and back would create and free tens of megabytes
      reflectorInView = true;
      recording.log.length = 0;
      ScreenSpaceReflections.Render(640, 480);

      assert.equal(views.length, 1);
      assert.deepEqual([...recording.calls('texStorage2D'), ...recording.calls('texStorage3D'), ...recording.calls('deleteFramebuffer')], []);
    });

    void test('keeps the last result over a short turn away, but not one from before a pause', () => {
      /** @returns Whether the temporal pass of the last frame kept some of the result before it. */
      const keptLast = (): boolean => (uniformValues('uniform1f', 'uHistoryWeight').at(-1)![0] as number) > 0;

      drawFrame(640, 480);
      PostProcess.end();
      reflectorInView = false;
      drawFrame(640, 480);
      PostProcess.end();
      reflectorInView = true;
      drawFrame(640, 480);
      PostProcess.end();
      assert.equal(keptLast(), true);

      reflectorInView = false;
      drawUntilIdle(200);
      reflectorInView = true;
      drawFrame(640, 480);
      assert.equal(keptLast(), false, 'a picture of where the view was then');
    });

    void test('starts counting anew when the surface is seen again, and does not go on into the next map', () => {
      drawFrame(640, 480);
      PostProcess.end();
      reflectorInView = false;

      const frames = drawUntilIdle(200);

      reflectorInView = true;
      drawFrame(640, 480);
      PostProcess.end();
      reflectorInView = false;
      drawFrame(640, 480);
      PostProcess.end();
      reflectorInView = true;
      drawFrame(640, 480);
      PostProcess.end();
      reflectorInView = false;
      assert.equal(drawUntilIdle(200), frames);

      reflectorInView = true;
      drawFrame(640, 480);
      PostProcess.end();
      reflectorInView = false;
      ScreenSpaceReflections.invalidate();
      assert.equal(drawUntilIdle(200), 0);
    });
  });

  void describe('the opaque pass', () => {
    void test('shows the result this frame drew, at its size against the scene\'s, and gives it back afterwards', () => {
      let shown: string = null!;

      rendererCvars.ssrDebug.set(2);
      drawFrame(3840, 2160, 4, () => { shown = boundArray(); });
      assert.equal(shown, resultArrays().at(-1));

      // the other result in the next frame, or the reflection lags one behind
      PostProcess.end();
      drawFrame(3840, 2160, 4, () => { shown = boundArray(); });
      assert.equal(shown, resultArrays().at(-1));

      // 640 × 360 in 3840 × 2160; 0 is what keeps the small view, the mirrored views, the bakes and what is blended off it
      assert.deepEqual(uniformValues('uniform2f', 'uTracedReflectionScale').slice(-2), [[1 / 6, 1 / 6], [0, 0]]);
      assert.deepEqual(uniformValues('uniform1i', 'uTracedReflectionDebug').slice(-2), [[2], [0]]);
      assert.equal(boundArray(), emptyArray);
    });

    // a program of a pass that has no such sampler: its locations are undefined, which GL takes for the unit 0
    void test('leaves programs alone that do not read the result', () => {
      const other = { identifier: 'other', program: 'other' } as unknown as GLProgramInfo;

      restores.push(patchMembers(GL, { programs: [other, program] }));
      drawFrame(640, 480);

      assert.ok(!recording.calls('useProgram').includes('useProgram(other)'));
      assert.equal(uniformValues('uniform2f', 'uTracedReflectionScale').length, 2);
    });

    // resolving four multisampled attachments in the middle of the frame was most of what reflections cost at 4K, and
    // two full-screen draws over the scene a good part of the rest
    void test('draws and resolves nothing in the scene, multisampled or not', () => {
      drawFrame(640, 480, 4, () => {
        assert.equal(RenderTarget.bound, PostProcess.msaaTarget);
        recording.log.length = 0;
      });

      assert.equal(RenderTarget.bound, PostProcess.msaaTarget);
      assert.deepEqual([...recording.calls('drawArrays'), ...recording.calls('blitFramebuffer'), ...recording.calls('bindFramebuffer')], []);
    });

    void test('shows nothing in a frame without the passes', () => {
      drawFrame(640, 480);
      PostProcess.end();
      rendererCvars.ssr.set(0);

      const before = uniformValues('uniform2f', 'uTracedReflectionScale').length;

      drawFrame(640, 480);

      assert.equal(uniformValues('uniform2f', 'uTracedReflectionScale').length, before);
    });
  });

  // Liquids and glass are drawn after the passes and march in their own fragments, through the pyramid, reading a
  // picture of the opaque scene that the transparent pass asks for when it has something that may march.
  void describe('the forward march of liquids and glass', () => {
    /** A liquid's program: uniforms named by their locations, the two samplers on units of their own. */
    const liquid = new Proxy({}, {
      get: (_target, property) => {
        switch (property) {
          case 'tScreenReflection':
            return 17;
          case 'tHiZ':
            return 18;
          default:
            return String(property);
        }
      },
    }) as unknown as GLProgramInfo;

    /**
     * What a unit holds after the calls recorded so far.
     * @param unit The texture unit.
     * @returns The label of the 2D texture bound there last, `null` for none.
     */
    function boundOn(unit: number): string | null {
      let active = -1;
      let bound: string | null = null;

      for (const line of recording.log) {
        const activation = /^activeTexture\((.+)\)$/.exec(line);

        if (activation !== null) {
          // NaN for a sampler that has no number in the test
          active = Number(activation[1]) - recording.gl.TEXTURE0;
          continue;
        }

        const binding = /^bindTexture\(TEXTURE_2D, (.+)\)$/.exec(line);

        if (binding !== null && active === unit) {
          bound = binding[1];
        }
      }

      return bound;
    }

    void test('leaves none of the small view\'s attachments on a unit after the passes and the picture', () => {
      // the next frame draws into the small view again: a program that samples one of these units without binding it
      // would read what it draws into
      const SCENE_SAMPLERS = ['tColor', 'tDepth', 'tEmissive', 'tReflection', 'tSurface'];
      const numbered = new Proxy({}, {
        get: (_target, property) => {
          const index = SCENE_SAMPLERS.indexOf(String(property));

          return index >= 0 ? index + 1 : String(property);
        },
      }) as unknown as GLProgramInfo;

      restores.push(patchMembers(GL, { UseProgram: () => numbered }));
      drawFrame(640, 480, 0);
      ScreenSpaceReflections.PrepareForwardMarch();

      for (let unit = 1; unit <= SCENE_SAMPLERS.length; unit++) {
        assert.equal(boundOn(unit), emptyTexture, SCENE_SAMPLERS[unit - 1]);
      }
    });

    void test('makes the picture once a frame, at half the scene size rounded up, with every level, and binds it with the pyramid', () => {
      drawFrame(641, 481, 0);
      // the pyramid is the only texture whose level 1 is drawn into
      const pyramid = /texture \d+/.exec(recording.calls('framebufferTexture2D').find((call) => call.endsWith(', 1)'))!)![0];

      recording.log.length = 0;
      ScreenSpaceReflections.PrepareForwardMarch();
      // a second liquid in the same frame finds it made
      ScreenSpaceReflections.PrepareForwardMarch();

      // the picture, then each of its 8 levels drawn from the one below; generateMipmap's 2 × 2 box made a level less
      // than half as blurred as the planar pictures' 13-tap one, and the march went sharp where a picture faded to it
      assert.equal(recording.calls('drawArrays').length, 1 + 8);
      assert.equal(recording.calls('generateMipmap').length, 0);
      assert.ok(recording.calls('viewport').includes('viewport(0, 0, 321, 241)'));

      // the picture is the texture its target was made with in this frame, and every level is copied into it
      const picture = /texture \d+/.exec(recording.calls('framebufferTexture2D')[0])![0];
      const levels = recording.calls('framebufferTexture2D').filter((call) => call.includes(`${picture}, `)).map((call) => Number(/(\d+)\)$/.exec(call)![1]));

      assert.deepEqual(levels, [0, 1, 2, 3, 4, 5, 6, 7, 8]);

      ScreenSpaceReflections.bindForwardMarch(liquid);

      assert.equal(boundOn(17), picture);
      assert.equal(boundOn(18), pyramid);
      assert.deepEqual(uniformValues('uniform1f', 'uSSR'), [[1]]);
      // 321 × 241: 2^8 = 256 <= 321 < 512
      assert.deepEqual(uniformValues('uniform1f', 'uScreenReflectionMaxLod'), [[8]]);
      // the march set it as well: what the liquid gets is the last value
      assert.deepEqual(uniformValues('uniform1i', 'uHiZLevels').at(-1), [10]);
    });

    void test('goes back to drawing into the scene, with the viewport it had', () => {
      drawFrame(640, 480, 4);
      const output = RenderTarget.bound;

      recording.log.length = 0;
      ScreenSpaceReflections.PrepareForwardMarch();

      assert.equal(RenderTarget.bound, output);
      assert.equal(recording.calls('viewport').at(-1), 'viewport(0, 0, 640, 480)');
      assert.deepEqual(recording.calls('enable'), ['enable(DEPTH_TEST)', 'enable(CULL_FACE)']);
    });

    // a liquid would mirror black where its rays hit, or a picture of another frame
    void test('marches nothing until the transparent pass asked for this frame\'s picture', () => {
      ScreenSpaceReflections.bindForwardMarch(liquid);

      drawFrame(640, 480, 0);
      ScreenSpaceReflections.bindForwardMarch(liquid);
      ScreenSpaceReflections.PrepareForwardMarch();
      ScreenSpaceReflections.bindForwardMarch(liquid);
      PostProcess.end();

      // the next frame: the last frame's picture is not this one's
      drawFrame(640, 480, 0);
      ScreenSpaceReflections.bindForwardMarch(liquid);

      // before any pass, after the pass but before the picture, with it, and in the next frame
      assert.deepEqual(uniformValues('uniform1f', 'uSSR'), [[0], [0], [1], [0]]);
      assert.equal(boundOn(17), emptyTexture);
      assert.equal(boundOn(18), emptyTexture);
    });

    // r_ssr 0 after a frame with it: what the last screen pass left is not this frame's
    void test('makes no picture in a frame whose screen pass did not run', () => {
      drawFrame(640, 480, 0);
      PostProcess.end();

      rendererCvars.ssr.set(0);
      drawFrame(640, 480, 0);
      ScreenSpaceReflections.PrepareForwardMarch();
      ScreenSpaceReflections.bindForwardMarch(liquid);

      assert.deepEqual(recording.calls('drawArrays'), []);
      assert.deepEqual(uniformValues('uniform1f', 'uSSR'), [[0]]);
    });
  });
});

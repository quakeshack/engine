import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';

import GL, { GLRenderTexture } from '../../source/engine/client/GL.ts';
import type { GLProgramInfo } from '../../source/engine/client/GL.ts';
import RenderTarget from '../../source/engine/client/renderer/frame/RenderTarget.ts';
import PostProcess from '../../source/engine/client/renderer/postprocess/PostProcess.ts';
import ScreenSpaceReflections from '../../source/engine/client/renderer/postprocess/ScreenSpaceReflections.ts';
import DefaultTextures from '../../source/engine/client/renderer/resources/DefaultTextures.ts';
import rendererCvars from '../../source/engine/client/renderer/resources/RendererCvars.ts';
import Camera from '../../source/engine/client/renderer/scene/Camera.ts';
import { eventBus } from '../../source/engine/common/EventBus.ts';
import { patchMembers } from '../support/clientState.ts';
import { createMutableCvarStub } from '../support/cvarStub.ts';
import { publishGlReady } from '../support/glEvents.ts';
import { createRecordingContext, type RecordingContext, createNamingProgram } from '../support/recordingContext.ts';

// The screen-space reflection passes between the opaque pass and what is blended: a depth pyramid, the march, the
// temporal pass, the composite and the write-back into the scene.
void describe('ScreenSpaceReflections', () => {
  const previousContext = GL.gl;
  let recording: RecordingContext = null!;
  let restores: Array<() => void> = [];

  /** What `DefaultTextures.null_texture` is in these tests: a texture of the recording context. */
  let emptyTexture: string = null!;

  beforeEach(() => {
    recording = createRecordingContext();
    GL.gl = recording.gl;
    publishGlReady(recording.gl);

    const texture = new GLRenderTexture();

    // the recording context's textures are labeled objects
    emptyTexture = (texture.texture as unknown as { label: string }).label;

    // a program whose uniform and sampler locations are their own names, so the record names them
    const program = createNamingProgram();

    restores = [
      patchMembers(rendererCvars, { envProbeEmissive: createMutableCvarStub(3), ssrDebug: createMutableCvarStub(0), ssrRows: createMutableCvarStub(360) }),
      patchMembers(GL, { UseProgram: () => program }),
      patchMembers(DefaultTextures, { null_texture: texture }),
    ];

    PostProcess.init();
    ScreenSpaceReflections.invalidate();
  });

  afterEach(() => {
    for (const restore of restores.reverse()) {
      restore();
    }

    PostProcess.requestSurfaceOutputs(false);
    PostProcess.msaa!.free();
    PostProcess.msaaHighResolution!.free();
    PostProcess.shutdown();
    eventBus.publish('gl.shutdown');
    GL.gl = previousContext;
  });

  /**
   * Starts a scene the way the frame does, up to the end of the opaque pass.
   * @param width The scene's width.
   * @param height The scene's height.
   * @param samples The value of `gl_msaa`.
   * @param outputs Whether the frame asks for the reflection and surface outputs.
   */
  function drawOpaque(width: number, height: number, samples: number, outputs: boolean): void {
    PostProcess.msaa!.set(String(samples));
    PostProcess.requestSurfaceOutputs(outputs);
    PostProcess.resize(width, height);
    PostProcess.begin();
    recording.log.length = 0;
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

  void describe('Run', () => {
    // r_ssr off: nothing to read, and a result kept from before would be shown when it comes back on
    void test('draws nothing without the reflection outputs, and forgets its last result', () => {
      drawOpaque(640, 480, 0, true);
      ScreenSpaceReflections.Run();
      PostProcess.end();
      drawOpaque(640, 480, 0, true);
      ScreenSpaceReflections.Run();
      PostProcess.end();

      drawOpaque(640, 480, 0, false);
      ScreenSpaceReflections.Run();

      assert.deepEqual(recording.calls('drawArrays'), []);

      PostProcess.end();
      drawOpaque(640, 480, 0, true);
      ScreenSpaceReflections.Run();

      // the uniform calls of every frame, in order: the first keeps nothing, the second most, the one after the gap none
      assert.deepEqual(uniformValues('uniform1f', 'uHistoryWeight').map(([weight]) => (weight as number) > 0), [false, true, false]);
    });

    void test('frees its targets once the frame has no reflection outputs, and makes them anew when it has again', () => {
      // r_ssr 0 or r_envprobe 0 kept the pyramid, the march, both results and the composite: about 40 MB at 1080p
      drawOpaque(640, 480, 0, true);
      ScreenSpaceReflections.Run();

      const bound = new Set(recording.invocations('bindFramebuffer').map((args) => (args[1] as { label: string } | null)?.label));
      // the last one bound is the scene's, which the passes go back to
      const scene = recording.calls('bindFramebuffer').at(-1);

      PostProcess.end();
      drawOpaque(640, 480, 0, false);
      ScreenSpaceReflections.Run();

      const deleted = recording.invocations('deleteFramebuffer').map((args) => (args[0] as { label: string }).label);

      // the pyramid's, the march's, the two results' and the composite's
      assert.equal(new Set(deleted).size, 5);
      assert.ok(deleted.every((label) => bound.has(label)), 'only what the passes drew into');
      assert.ok(!deleted.some((label) => scene!.includes(`${label})`)), 'not the scene');

      PostProcess.end();
      drawOpaque(640, 480, 0, false);
      ScreenSpaceReflections.Run();

      assert.deepEqual(recording.calls('deleteFramebuffer'), [], 'freed once');

      PostProcess.end();
      drawOpaque(640, 480, 0, true);
      ScreenSpaceReflections.Run();

      assert.equal(recording.calls('texStorage2D').length, 1, 'a new pyramid');
      assert.ok(recording.calls('drawArrays').length > 0);
    });

    void test('drops its targets on gl.shutdown without deleting them, and makes new ones on the next context', () => {
      drawOpaque(640, 480, 0, true);
      ScreenSpaceReflections.Run();
      PostProcess.end();
      recording.log.length = 0;

      assert.doesNotThrow(() => { eventBus.publish('gl.shutdown'); });
      assert.deepEqual(recording.log.filter((line) => line.startsWith('delete')), []);

      publishGlReady(recording.gl);
      drawOpaque(640, 480, 0, true);
      ScreenSpaceReflections.Run();

      assert.equal(recording.calls('texStorage2D').length, 1, 'a new pyramid');
      assert.deepEqual(recording.log.filter((line) => line.startsWith('delete')), []);
      // a result of the context that is gone is not blended in
      assert.deepEqual(uniformValues('uniform1f', 'uHistoryWeight').at(-1), [0]);
    });

    void test('fills every level of the depth pyramid from the one below, never sampling the level it draws into', () => {
      drawOpaque(640, 480, 0, true);
      ScreenSpaceReflections.Run();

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

    void test('marches and blends at half the scene size, rounded up, and composes at the full size', () => {
      drawOpaque(641, 481, 0, true);
      ScreenSpaceReflections.Run();

      const viewports = recording.calls('viewport');

      assert.ok(viewports.includes('viewport(0, 0, 321, 241)'));
      assert.ok(viewports.includes('viewport(0, 0, 641, 481)'));
      // the scene's viewport, all of the capture (R.SetupGL), is put back last
      assert.equal(viewports.at(-1), 'viewport(0, 0, 641, 481)');
    });

    // the cost of the passes grew with the screen: four times as much at 4K as at 1080p
    void test('stops growing with the scene at r_ssr_rows, with a pyramid of twice that, and composes at the full size', () => {
      drawOpaque(3840, 2160, 0, true);
      ScreenSpaceReflections.Run();

      assert.deepEqual(recording.invocations('texStorage2D')[0].slice(-2), [1280, 720]);
      // the pyramid's level 0, the march and the temporal pass, the composite and the write-back
      const viewports = recording.calls('viewport');

      assert.equal(viewports[0], 'viewport(0, 0, 1280, 720)');
      assert.deepEqual(viewports.slice(-5), [
        'viewport(0, 0, 640, 360)',
        'viewport(0, 0, 640, 360)',
        'viewport(0, 0, 3840, 2160)',
        'viewport(0, 0, 3840, 2160)',
        'viewport(0, 0, 3840, 2160)',
      ]);
      // the shaders find the pixels a texel covers from the size of what they draw into
      assert.deepEqual(uniformValues('uniform2i', 'uTargetSize'), [[1280, 720], [640, 360]]);

      recording.log.length = 0;
      ScreenSpaceReflections.PrepareForwardMarch();

      assert.equal(recording.calls('viewport')[0], 'viewport(0, 0, 640, 360)');
    });

    void test('takes up a change of r_ssr_rows at the next frame, without the last result', () => {
      drawOpaque(1920, 1080, 0, true);
      ScreenSpaceReflections.Run();
      PostProcess.end();

      rendererCvars.ssrRows.set(540);
      drawOpaque(1920, 1080, 0, true);
      ScreenSpaceReflections.Run();

      assert.deepEqual(recording.invocations('texStorage2D').at(-1)!.slice(-2), [1920, 1080]);
      assert.ok(recording.calls('viewport').includes('viewport(0, 0, 960, 540)'));
      assert.deepEqual(uniformValues('uniform1f', 'uHistoryWeight').at(-1), [0]);
    });

    void test('keeps none of the last result in the first frame, most of it in the next, none after a resize', () => {
      drawOpaque(640, 480, 0, true);
      ScreenSpaceReflections.Run();
      PostProcess.end();
      drawOpaque(640, 480, 0, true);
      ScreenSpaceReflections.Run();
      PostProcess.end();
      drawOpaque(800, 600, 0, true);
      ScreenSpaceReflections.Run();
      PostProcess.end();

      assert.deepEqual(uniformValues('uniform1f', 'uHistoryWeight').map(([weight]) => (weight as number) > 0), [false, true, false]);
    });

    // reprojecting with this frame's camera would read the last result where the reflection is now: a smear while turning
    void test('reprojects the last result with the camera of the frame before', () => {
      Camera.refdef.vieworg.setTo(10, 20, 30);
      drawOpaque(640, 480, 0, true);
      ScreenSpaceReflections.Run();
      PostProcess.end();

      Camera.refdef.vieworg.setTo(40, 50, 60);
      drawOpaque(640, 480, 0, true);
      ScreenSpaceReflections.Run();

      // the uniform calls of both frames, in order: the second frame's is the camera of the first
      assert.deepEqual([...(uniformValues('uniform3fv', 'uPreviousViewOrigin').at(-1)![0] as Float32Array)], [10, 20, 30]);
    });

    void test('writes the color back into the target the frame draws into, keeping emissive and alpha, and goes on drawing there', () => {
      drawOpaque(640, 480, 4, true);
      const output = RenderTarget.bound;

      ScreenSpaceReflections.Run();

      assert.equal(output, PostProcess.msaaTarget);
      assert.equal(RenderTarget.bound, output);
      assert.deepEqual(recording.calls('colorMask'), ['colorMask(true, true, true, false)', 'colorMask(true, true, true, true)']);
      assert.deepEqual(recording.calls('drawBuffers').slice(-2), ['drawBuffers([COLOR_ATTACHMENT0])', 'drawBuffers([COLOR_ATTACHMENT0, COLOR_ATTACHMENT1])']);
      assert.deepEqual(recording.calls('enable'), ['enable(DEPTH_TEST)', 'enable(CULL_FACE)']);
    });

    void test('resolves a multisampled scene before reading it', () => {
      drawOpaque(640, 480, 4, true);
      ScreenSpaceReflections.Run();

      const firstDraw = recording.log.findIndex((line) => line.startsWith('drawArrays('));
      const blits = recording.log.slice(0, firstDraw).filter((line) => line.startsWith('blitFramebuffer('));

      // color, emissive, reflection, surface, then depth
      assert.equal(blits.length, 5);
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
        const activation = /^activeTexture\((\d+)\)$/.exec(line);

        if (activation !== null) {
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

    void test('leaves none of the scene\'s attachments on a unit after the passes and the picture', () => {
      // the frame goes on drawing into the scene: a blended program that samples one of these units without binding
      // it would read what it draws into
      const SCENE_SAMPLERS = ['tColor', 'tDepth', 'tEmissive', 'tReflection', 'tSurface'];
      const numbered = new Proxy({}, {
        get: (_target, property) => {
          const index = SCENE_SAMPLERS.indexOf(String(property));

          return index >= 0 ? index + 1 : String(property);
        },
      }) as unknown as GLProgramInfo;

      restores.push(patchMembers(GL, { UseProgram: () => numbered }));
      drawOpaque(640, 480, 0, true);
      ScreenSpaceReflections.Run();
      ScreenSpaceReflections.PrepareForwardMarch();

      for (let unit = 1; unit <= SCENE_SAMPLERS.length; unit++) {
        assert.equal(boundOn(unit), emptyTexture, SCENE_SAMPLERS[unit - 1]);
      }
    });

    void test('makes the picture once a frame, at half the scene size rounded up, with every level, and binds it with the pyramid', () => {
      drawOpaque(641, 481, 0, true);
      ScreenSpaceReflections.Run();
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

    // under MSAA the write-back went into the multisampled target, and the resolved color is from before it
    void test('reads the composite apart from the color only when the scene is multisampled', () => {
      drawOpaque(640, 480, 0, true);
      ScreenSpaceReflections.Run();
      recording.log.length = 0;
      ScreenSpaceReflections.PrepareForwardMarch();

      assert.deepEqual(uniformValues('uniform1i', 'uCompositeInColor').at(-1), [1]);

      drawOpaque(640, 480, 4, true);
      ScreenSpaceReflections.Run();
      recording.log.length = 0;
      ScreenSpaceReflections.PrepareForwardMarch();

      assert.deepEqual(uniformValues('uniform1i', 'uCompositeInColor').at(-1), [0]);
    });

    void test('goes back to drawing into the scene, with the viewport it had', () => {
      drawOpaque(640, 480, 4, true);
      ScreenSpaceReflections.Run();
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

      drawOpaque(640, 480, 0, true);
      ScreenSpaceReflections.Run();
      ScreenSpaceReflections.bindForwardMarch(liquid);
      ScreenSpaceReflections.PrepareForwardMarch();
      ScreenSpaceReflections.bindForwardMarch(liquid);
      PostProcess.end();

      // the next frame: the last frame's picture is not this one's
      drawOpaque(640, 480, 0, true);
      ScreenSpaceReflections.Run();
      ScreenSpaceReflections.bindForwardMarch(liquid);

      // before any pass, after the pass but before the picture, with it, and in the next frame
      assert.deepEqual(uniformValues('uniform1f', 'uSSR'), [[0], [0], [1], [0]]);
      assert.equal(boundOn(17), emptyTexture);
      assert.equal(boundOn(18), emptyTexture);
    });

    // r_ssr 0 after a frame with it: what the last screen pass left is not this frame's
    void test('makes no picture in a frame whose screen pass did not run', () => {
      drawOpaque(640, 480, 0, true);
      ScreenSpaceReflections.Run();
      PostProcess.end();

      drawOpaque(640, 480, 0, false);
      ScreenSpaceReflections.Run();
      ScreenSpaceReflections.PrepareForwardMarch();
      ScreenSpaceReflections.bindForwardMarch(liquid);

      assert.deepEqual(recording.calls('drawArrays'), []);
      assert.deepEqual(uniformValues('uniform1f', 'uSSR'), [[0]]);
    });
  });
});

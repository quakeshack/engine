import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';

import GL from '../../source/engine/client/GL.ts';
import type { GLProgramInfo } from '../../source/engine/client/GL.ts';
import RenderTarget from '../../source/engine/client/renderer/frame/RenderTarget.ts';
import PostProcess from '../../source/engine/client/renderer/postprocess/PostProcess.ts';
import ScreenSpaceReflections from '../../source/engine/client/renderer/postprocess/ScreenSpaceReflections.ts';
import rendererCvars from '../../source/engine/client/renderer/resources/RendererCvars.ts';
import Camera from '../../source/engine/client/renderer/scene/Camera.ts';
import { eventBus } from '../../source/engine/common/EventBus.ts';
import { patchMembers } from '../support/clientState.ts';
import { createMutableCvarStub } from '../support/cvarStub.ts';
import { publishGlReady } from '../support/glEvents.ts';
import { createRecordingContext, type RecordingContext } from '../support/recordingContext.ts';

// The screen-space reflection passes between the opaque pass and what is blended: a depth pyramid, the march, the
// temporal pass, the composite and the write-back into the scene.
void describe('ScreenSpaceReflections', () => {
  const previousContext = GL.gl;
  let recording: RecordingContext = null!;
  let restores: Array<() => void> = [];

  beforeEach(() => {
    recording = createRecordingContext();
    GL.gl = recording.gl;
    publishGlReady(recording.gl);

    // a program whose uniform and sampler locations are their own names, so the record names them
    const program = new Proxy({}, { get: (_target, property) => (property === 'identifier' ? 'fake' : String(property)) }) as unknown as GLProgramInfo;

    restores = [
      patchMembers(rendererCvars, { envProbeEmissive: createMutableCvarStub(3), ssrDebug: createMutableCvarStub(0) }),
      patchMembers(GL, { UseProgram: () => program }),
    ];

    PostProcess.init();
    ScreenSpaceReflections.invalidate();
  });

  afterEach(() => {
    for (const restore of restores.reverse()) {
      restore();
    }

    ScreenSpaceReflections.Shutdown();
    PostProcess.requestSurfaceOutputs(false);
    PostProcess.msaa!.free();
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
      assert.deepEqual(uniformValues('uniform1f', 'uHistoryWeight'), [[0], [0.95], [0]]);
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
      // the viewport the frame had is put back last
      assert.equal(viewports.at(-1), 'viewport(0, 0, 640, 480)');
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

      assert.deepEqual(uniformValues('uniform1f', 'uHistoryWeight'), [[0], [0.95], [0]]);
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
});

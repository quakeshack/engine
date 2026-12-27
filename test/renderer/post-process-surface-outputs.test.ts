import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';

import GL from '../../source/engine/client/GL.ts';
import RenderTarget from '../../source/engine/client/renderer/frame/RenderTarget.ts';
import PostProcess from '../../source/engine/client/renderer/postprocess/PostProcess.ts';
import { eventBus } from '../../source/engine/common/EventBus.ts';
import { publishGlReady } from '../support/glEvents.ts';
import { createRecordingContext, type RecordingContext } from '../support/recordingContext.ts';

// The reflection and surface outputs of the opaque pass (attachments 2 and 3 of the scene), which screen-space
// reflections read: there only while a frame asks for them, drawn into only by the opaque pass, resolved with the scene.
void describe('PostProcess surface outputs', () => {
  const previousContext = GL.gl;
  let recording: RecordingContext = null!;

  beforeEach(() => {
    recording = createRecordingContext();
    GL.gl = recording.gl;
    publishGlReady(recording.gl);
    PostProcess.init();
  });

  afterEach(() => {
    PostProcess.requestSurfaceOutputs(false);
    PostProcess.msaa!.free();
    PostProcess.msaaHighResolution!.free();
    PostProcess.shutdown();
    eventBus.publish('gl.shutdown');
    GL.gl = previousContext;
  });

  /**
   * Starts the scene the way the frame does: the request in PreRenderScene, then SetupGL.
   * @param samples The value of `gl_msaa`.
   * @param outputs Whether the frame asks for the surface outputs.
   */
  function beginScene(samples: number, outputs: boolean): void {
    PostProcess.msaa!.set(String(samples));
    PostProcess.requestSurfaceOutputs(outputs);
    PostProcess.resize(640, 480);
    PostProcess.begin();
  }

  /**
   * The label the recording context prints for a texture of the scene.
   * @param index The color attachment of the scene.
   * @returns E.g. `texture 3`.
   */
  function sceneTextureLabel(index: number): string {
    // the recording context's textures are `{ label }` objects
    return (PostProcess.scene!.colorTexture(index).texture as { label: string }).label;
  }

  /**
   * Replays the calls of a resolve on the draw framebuffer's color attachments, from a log that starts before it.
   * @param log The recording context's log.
   * @returns For every color blit, what it read and every attachment that held a texture as it ran
   * (`COLOR_ATTACHMENT1 -> COLOR_ATTACHMENT0 texture 4`); and the attachments that hold one at the end.
   */
  function replayResolve(log: readonly string[]): { blits: string[]; attached: string[] } {
    const attachments = new Map<string, string>();
    const blits: string[] = [];
    let read = '';

    for (const line of log) {
      const attach = /^framebufferTexture2D\(\w+, (COLOR_ATTACHMENT\d), TEXTURE_2D, ([^,]+), 0\)$/.exec(line);
      const readBuffer = /^readBuffer\((\w+)\)$/.exec(line);

      if (attach !== null && attach[2] === 'null') {
        attachments.delete(attach[1]);
      } else if (attach !== null) {
        attachments.set(attach[1], attach[2]);
      } else if (readBuffer !== null) {
        read = readBuffer[1];
      } else if (line.startsWith('blitFramebuffer(') && line.includes('COLOR_BUFFER_BIT')) {
        blits.push(`${read} -> ${listAttachments(attachments).join(', ')}`);
      }
    }

    return { blits, attached: listAttachments(attachments) };
  }

  /**
   * @param attachments The texture of each attachment that holds one.
   * @returns `COLOR_ATTACHMENT0 texture 4` for each, in the order of the attachments.
   */
  function listAttachments(attachments: ReadonlyMap<string, string>): string[] {
    return [...attachments].sort().map(([attachment, texture]) => `${attachment} ${texture}`);
  }

  void describe('requestSurfaceOutputs', () => {
    void test('the scene and the multisampled target get them at the scene size while a frame asks for them', () => {
      beginScene(4, true);

      assert.equal(PostProcess.scene!.optionalAttached, true);
      assert.equal(PostProcess.msaaTarget!.optionalAttached, true);
      assert.equal(PostProcess.reflectionTexture, PostProcess.scene!.colorTexture(2));
      assert.equal(PostProcess.surfaceTexture, PostProcess.scene!.colorTexture(3));
      assert.ok(recording.calls('renderbufferStorageMultisample').includes('renderbufferStorageMultisample(RENDERBUFFER, 4, RGBA8, 640, 480)'));
    });

    void test('a frame that is not multisampled keeps no multisampled storage for them', () => {
      beginScene(0, true);

      assert.equal(PostProcess.scene!.optionalAttached, true);
      assert.equal(PostProcess.msaaTarget!.optionalAttached, false);
    });

    // a frame that stops capturing the scene does not resize it, so the release cannot wait for resize()
    void test('are released as soon as a frame no longer asks for them', () => {
      beginScene(4, true);
      PostProcess.end();

      PostProcess.requestSurfaceOutputs(false);

      assert.equal(PostProcess.scene!.optionalAttached, false);
      assert.equal(PostProcess.msaaTarget!.optionalAttached, false);
      assert.equal(PostProcess.reflectionTexture, null);
      assert.equal(PostProcess.surfaceTexture, null);
    });
  });

  void describe('begin', () => {
    // a clear of the two cost about 3 ms a frame multisampled at 1080p on an integrated GPU; the sky and the opaque
    // pass write every pixel they draw instead, and the frame starts drawing into color and emissive only
    void test('clears color and emissive only, and leaves the outputs to what draws into them', () => {
      PostProcess.msaa!.set('0');
      PostProcess.requestSurfaceOutputs(true);
      PostProcess.resize(640, 480);
      recording.log.length = 0;

      PostProcess.begin();

      assert.deepEqual(recording.log.filter((call) => call.startsWith('clearBufferfv') || call.startsWith('drawBuffers')), [
        'clearBufferfv(COLOR, 0, [0, 0, 0, 0])',
        'clearBufferfv(COLOR, 1, [0, 0, 0, 0])',
      ]);
      assert.equal(PostProcess.scene!.optionalAttached, true);
    });
  });

  void describe('beginSurfaceOutputs', () => {
    void test('the opaque pass draws into all four outputs of the multisampled target, and the rest into two', () => {
      beginScene(4, true);
      recording.log.length = 0;

      PostProcess.beginSurfaceOutputs();

      assert.equal(RenderTarget.bound, PostProcess.msaaTarget);
      assert.deepEqual(recording.calls('drawBuffers'), ['drawBuffers([COLOR_ATTACHMENT0, COLOR_ATTACHMENT1, COLOR_ATTACHMENT2, COLOR_ATTACHMENT3])']);

      PostProcess.endSurfaceOutputs();

      assert.equal(recording.calls('drawBuffers').at(-1), 'drawBuffers([COLOR_ATTACHMENT0, COLOR_ATTACHMENT1])');
    });

    void test('changes nothing in a frame without them', () => {
      beginScene(4, false);
      recording.log.length = 0;

      PostProcess.beginSurfaceOutputs();
      PostProcess.endSurfaceOutputs();

      assert.deepEqual(recording.calls('drawBuffers'), []);
    });
  });

  void describe('resolveMSAA', () => {
    void test('resolves each of the four outputs into its own texture, then attaches them all again', () => {
      beginScene(4, true);
      recording.log.length = 0;

      PostProcess.end();

      const { blits, attached } = replayResolve(recording.log);

      // each read attachment is blitted into the texture of the same attachment, put at draw attachment 0 alone: a
      // texture attached twice to one framebuffer is a feedback loop for some drivers
      assert.deepEqual(blits, [0, 1, 2, 3].map((index) => `COLOR_ATTACHMENT${index} -> COLOR_ATTACHMENT0 ${sceneTextureLabel(index)}`));
      // and afterwards each texture is back on its own attachment
      assert.deepEqual(attached, [0, 1, 2, 3].map((index) => `COLOR_ATTACHMENT${index} ${sceneTextureLabel(index)}`));
      assert.equal(recording.calls('drawBuffers').at(-1), 'drawBuffers([COLOR_ATTACHMENT0, COLOR_ATTACHMENT1])');
    });

    void test('resolves color and emissive only in a frame without them', () => {
      beginScene(4, false);
      recording.log.length = 0;

      PostProcess.end();

      assert.deepEqual(recording.calls('readBuffer'), ['readBuffer(COLOR_ATTACHMENT0)', 'readBuffer(COLOR_ATTACHMENT1)']);
    });
  });

  // ScreenSpaceReflections reads the opaque scene before anything blended is drawn, which goes on multisampled
  void describe('resolveSurfaceOutputs', () => {
    void test('resolves the four outputs and depth after the opaque pass, and the frame goes on drawing multisampled', () => {
      beginScene(4, true);
      recording.log.length = 0;

      PostProcess.resolveSurfaceOutputs();

      assert.deepEqual(recording.calls('readBuffer'), ['readBuffer(COLOR_ATTACHMENT0)', 'readBuffer(COLOR_ATTACHMENT1)', 'readBuffer(COLOR_ATTACHMENT2)', 'readBuffer(COLOR_ATTACHMENT3)']);
      assert.equal(recording.calls('blitFramebuffer').length, 5);
      assert.equal(RenderTarget.bound, PostProcess.msaaTarget);
    });

    // nothing draws into the two outputs after the opaque pass: resolving them again would cost a full pass each
    void test('leaves the end of that frame to resolve color and emissive, and the next frame all four again', () => {
      beginScene(4, true);
      PostProcess.resolveSurfaceOutputs();
      recording.log.length = 0;

      PostProcess.end();

      // no effect samples the depth here (post-process-depth-sampling.test.ts has one that does)
      assert.deepEqual(recording.calls('readBuffer'), ['readBuffer(COLOR_ATTACHMENT0)', 'readBuffer(COLOR_ATTACHMENT1)']);
      assert.equal(recording.calls('blitFramebuffer').length, 2);

      beginScene(4, true);
      recording.log.length = 0;
      PostProcess.end();

      assert.equal(recording.calls('readBuffer').length, 4);
    });

    void test('has nothing to resolve in a frame that draws into the textures themselves', () => {
      beginScene(0, true);
      recording.log.length = 0;

      PostProcess.resolveSurfaceOutputs();

      assert.deepEqual(recording.calls('blitFramebuffer'), []);
      assert.equal(RenderTarget.bound, PostProcess.scene);
    });
  });
});

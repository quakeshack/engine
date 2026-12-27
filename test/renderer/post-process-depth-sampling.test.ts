import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';

import GL from '../../source/engine/client/GL.ts';
import RenderTarget from '../../source/engine/client/renderer/frame/RenderTarget.ts';
import PostProcess from '../../source/engine/client/renderer/postprocess/PostProcess.ts';
import UnderwaterFogEffect from '../../source/engine/client/renderer/postprocess/UnderwaterFogEffect.ts';
import { eventBus } from '../../source/engine/common/EventBus.ts';
import { patchMembers } from '../support/clientState.ts';
import { publishGlReady } from '../support/glEvents.ts';
import { createRecordingContext, type RecordingContext } from '../support/recordingContext.ts';

void describe('PostProcess.copySceneDepth', () => {
  const previousContext = GL.gl;
  let recording: RecordingContext = null!;

  beforeEach(() => {
    recording = createRecordingContext();
    GL.gl = recording.gl;
    publishGlReady(recording.gl);
    PostProcess.init();
  });

  afterEach(() => {
    PostProcess.msaa!.free();
    PostProcess.msaaHighResolution!.free();
    PostProcess.shutdown();
    eventBus.publish('gl.shutdown');
    GL.gl = previousContext;
  });

  /**
   * Starts the scene the way the frame does.
   * @param samples The value of `gl_msaa`.
   */
  function beginScene(samples: number): void {
    PostProcess.msaa!.set(String(samples));
    PostProcess.resize(640, 480);
    PostProcess.begin();
    recording.log.length = 0;
  }

  void test('blits the depth of the scene into the copy and goes on drawing into the scene', () => {
    beginScene(0);

    const texture = PostProcess.copySceneDepth();

    assert.equal(texture, PostProcess.depthCopy!.depthTexture);
    assert.deepEqual(recording.calls('blitFramebuffer'), [
      'blitFramebuffer(0, 0, 640, 480, 0, 0, 640, 480, DEPTH_BUFFER_BIT, NEAREST)',
    ]);
    assert.equal(RenderTarget.bound, PostProcess.scene);
  });

  void test('reads the multisampled target when the frame is multisampled, and does not resolve or leave it', () => {
    beginScene(4);

    PostProcess.copySceneDepth();

    // one depth blit: the multisampled depth is resolved into the copy, nothing of the scene is touched
    assert.deepEqual(recording.calls('blitFramebuffer'), [
      'blitFramebuffer(0, 0, 640, 480, 0, 0, 640, 480, DEPTH_BUFFER_BIT, NEAREST)',
    ]);
    assert.equal(RenderTarget.bound, PostProcess.msaaTarget);
  });

  void test('asks again every time, the depth changes between two passes', () => {
    beginScene(4);

    PostProcess.copySceneDepth();
    PostProcess.copySceneDepth();
    PostProcess.copySceneDepth();

    assert.equal(recording.calls('blitFramebuffer').length, 3);
  });

  /**
   * @returns What the blits since the log was cleared resolved, in order.
   */
  function blitted(): string[] {
    return recording.calls('blitFramebuffer').map((call) => call.includes('COLOR_BUFFER_BIT') ? 'color' : 'depth');
  }

  void test('the scene is resolved once, by end(), however many copies were made', () => {
    beginScene(4);

    PostProcess.copySceneDepth();
    PostProcess.copySceneDepth();
    recording.log.length = 0;
    PostProcess.end();

    // the two color attachments; no effect reads the depth
    assert.deepEqual(blitted(), ['color', 'color']);
    assert.equal(RenderTarget.bound, null);
  });

  void test('the end resolves the depth as well while an effect that samples it is applied, and only then', () => {
    const underwaterFog = new UnderwaterFogEffect();

    PostProcess.addEffect(underwaterFog);

    underwaterFog.active = true;
    beginScene(4);
    PostProcess.end();

    assert.deepEqual(blitted(), ['color', 'color', 'depth']);

    underwaterFog.active = false;
    beginScene(4);
    PostProcess.end();

    assert.deepEqual(blitted(), ['color', 'color']);
  });

  void test('the end resolves the depth for an effect the game may stack while it has a stack, though it is not active', () => {
    // the stack is applied after the end: a stacked effect that reads the depth would read last frame's under MSAA
    const stackedFog = new UnderwaterFogEffect();

    stackedFog.stackable = true;
    stackedFog.active = false;
    PostProcess.addEffect(stackedFog);

    const restore = patchMembers(PostProcess.entries, { hasEntries: () => true });

    try {
      beginScene(4);
      PostProcess.end();
    } finally {
      restore();
    }

    assert.deepEqual(blitted(), ['color', 'color', 'depth']);

    beginScene(4);
    PostProcess.end();

    assert.deepEqual(blitted(), ['color', 'color'], 'without a stack it is not applied');
  });

  void test('is never the depth texture of the scene, which the framebuffer draws into', () => {
    beginScene(0);

    assert.notEqual(PostProcess.copySceneDepth(), PostProcess.depthTexture);
  });
});

void describe('PostProcess.sceneDepthCopy', () => {
  const previousContext = GL.gl;
  let recording: RecordingContext = null!;

  beforeEach(() => {
    recording = createRecordingContext();
    GL.gl = recording.gl;
    publishGlReady(recording.gl);
    PostProcess.init();
    PostProcess.msaa!.set('0');
    PostProcess.resize(640, 480);
    PostProcess.begin();
    recording.log.length = 0;
  });

  afterEach(() => {
    PostProcess.msaa!.free();
    PostProcess.msaaHighResolution!.free();
    PostProcess.shutdown();
    eventBus.publish('gl.shutdown');
    GL.gl = previousContext;
  });

  // every liquid run and fog volume pass used to blit the depth again, up to 16 full-screen blits a frame
  void test('passes that ask one after the other share one copy', () => {
    const first = PostProcess.sceneDepthCopy();
    const second = PostProcess.sceneDepthCopy();

    assert.equal(second, first);
    assert.equal(recording.calls('blitFramebuffer').length, 1);
  });

  void test('copies again once depth was written since, so an opaque liquid shows in the copy', () => {
    PostProcess.sceneDepthCopy();
    PostProcess.invalidateSceneDepthCopy();
    PostProcess.sceneDepthCopy();

    assert.equal(recording.calls('blitFramebuffer').length, 2);
  });

  void test('a new frame does not see the copy of the last one', () => {
    PostProcess.sceneDepthCopy();
    PostProcess.end();
    PostProcess.begin();
    recording.log.length = 0;

    PostProcess.sceneDepthCopy();

    assert.equal(recording.calls('blitFramebuffer').length, 1);
  });
});

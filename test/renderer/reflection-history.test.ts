import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';

import GL from '../../source/engine/client/GL.ts';
import type { GLProgramInfo } from '../../source/engine/client/GL.ts';
import type { GLTexture } from '../../source/engine/client/GL.ts';
import DefaultTextures from '../../source/engine/client/renderer/resources/DefaultTextures.ts';
import PostProcess from '../../source/engine/client/renderer/postprocess/PostProcess.ts';
import ReflectionHistory from '../../source/engine/client/renderer/postprocess/ReflectionHistory.ts';
import rendererCvars from '../../source/engine/client/renderer/resources/RendererCvars.ts';
import Camera from '../../source/engine/client/renderer/scene/Camera.ts';
import { eventBus } from '../../source/engine/common/EventBus.ts';
import { patchMembers } from '../support/clientState.ts';
import { createMutableCvarStub } from '../support/cvarStub.ts';
import { publishGlReady } from '../support/glEvents.ts';
import { createRecordingContext, type RecordingContext } from '../support/recordingContext.ts';

void describe('ReflectionHistory', () => {
  const previousContext = GL.gl;
  let recording: RecordingContext = null!;
  let restores: Array<() => void> = [];
  let ssr = createMutableCvarStub(1);
  let envProbe = createMutableCvarStub(1);

  beforeEach(() => {
    recording = createRecordingContext();
    GL.gl = recording.gl;
    publishGlReady(recording.gl);

    ssr = createMutableCvarStub(1);
    envProbe = createMutableCvarStub(1);

    const program = new Proxy({}, { get: (_target, property) => (property === 'identifier' ? 'fake' : String(property)) }) as unknown as GLProgramInfo;

    restores = [
      patchMembers(rendererCvars, { ssr, envProbe, envProbeEmissive: createMutableCvarStub(3) }),
      patchMembers(GL, { UseProgram: () => program }),
    ];

    PostProcess.init();
    drawScene(641, 480);
    ReflectionHistory.invalidate();
  });

  /**
   * Draws and ends a (empty) scene of a size, as a frame does before the history is captured.
   * @param width Width of the scene in pixels.
   * @param height Height of the scene in pixels.
   */
  function drawScene(width: number, height: number): void {
    PostProcess.msaa!.set('0');
    PostProcess.resize(width, height);
    PostProcess.begin();
    PostProcess.end();
  }

  afterEach(() => {
    for (const restore of restores.reverse()) {
      restore();
    }

    ReflectionHistory.Shutdown();
    PostProcess.msaa!.free();
    PostProcess.shutdown();
    eventBus.publish('gl.shutdown');
    GL.gl = previousContext;
  });

  void test('is not usable before the first capture, and usable after it', () => {
    assert.equal(ReflectionHistory.usable, false);

    ReflectionHistory.capture();

    assert.equal(ReflectionHistory.usable, true);
  });

  void test('draws at half the scene size, rounded down, and mips the result', () => {
    recording.log.length = 0;
    ReflectionHistory.capture();

    // the viewport of the pass, then the one it found put back
    assert.deepEqual(recording.calls('viewport'), ['viewport(0, 0, 320, 240)', 'viewport(0, 0, 640, 480)']);
    assert.equal(recording.calls('generateMipmap').length, 1);
    // 320 is the longer side: 2^8 = 256 <= 320 < 512
    assert.equal(ReflectionHistory.maxLod, 8);
  });

  void test('keeps a copy of the camera of the capture, not the live arrays', () => {
    Camera.refdef.vieworg.setTo(10, 20, 30);
    Camera.rotation = [1, 2, 3, 4, 5, 6, 7, 8, 9];

    ReflectionHistory.capture();

    Camera.refdef.vieworg.setTo(0, 0, 0);
    Camera.rotation[1] = 99;
    Camera.perspective[0] = 99;

    assert.deepEqual([...ReflectionHistory.viewOrigin], [10, 20, 30]);
    assert.deepEqual([...ReflectionHistory.viewAngles], [1, 2, 3, 4, 5, 6, 7, 8, 9]);
    assert.notEqual(ReflectionHistory.perspective[0], 99);
  });

  // turning r_ssr off and on again must not show a frame from before
  void test('forgets the picture while it is not wanted', () => {
    ReflectionHistory.capture();
    ssr.set('0');
    ReflectionHistory.capture();
    ssr.set('1');

    assert.equal(ReflectionHistory.usable, false);
  });

  void test('is not wanted without probes, whatever r_ssr says', () => {
    envProbe.set('0');

    assert.equal(ReflectionHistory.wanted(), false);

    const draws = recording.calls('drawArrays').length;

    ReflectionHistory.capture();

    assert.equal(recording.calls('drawArrays').length, draws);
  });

  void test('is invalid after a resize of the scene until it is captured again', () => {
    ReflectionHistory.capture();
    drawScene(800, 600);
    ReflectionHistory.invalidate();

    assert.equal(ReflectionHistory.usable, false);

    ReflectionHistory.capture();

    assert.equal(ReflectionHistory.usable, true);
    assert.ok(recording.calls('viewport').includes('viewport(0, 0, 400, 300)'));
  });

  void test('binds black to unit 17 until it has a frame, then its own texture', () => {
    const blackUnits: number[] = [];
    const restore = patchMembers(DefaultTextures, { blacktexture: { bind: (unit: number) => { blackUnits.push(unit); } } as unknown as GLTexture });

    try {
      ReflectionHistory.bindForFrame();
      assert.deepEqual(blackUnits, [17]);

      ReflectionHistory.capture();
      recording.log.length = 0;
      ReflectionHistory.bindForFrame();

      assert.deepEqual(blackUnits, [17]);
      assert.ok(recording.calls('activeTexture').length > 0 || recording.calls('bindTexture').length > 0);
    } finally {
      restore();
    }
  });
});

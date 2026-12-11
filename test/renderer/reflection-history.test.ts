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
  let ssrTemporal = createMutableCvarStub(1);

  beforeEach(() => {
    recording = createRecordingContext();
    GL.gl = recording.gl;
    publishGlReady(recording.gl);

    ssr = createMutableCvarStub(1);
    envProbe = createMutableCvarStub(1);
    ssrTemporal = createMutableCvarStub(1);

    const program = new Proxy({}, { get: (_target, property) => (property === 'identifier' ? 'fake' : String(property)) }) as unknown as GLProgramInfo;

    restores = [
      patchMembers(rendererCvars, { ssr, ssrTemporal, envProbe, envProbeEmissive: createMutableCvarStub(3) }),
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
  /**
   * Captures once and reads back what share of the last capture the pass was told to keep.
   * @returns The value written to `uTemporalBlend`.
   */
  function captureBlend(): string {
    recording.log.length = 0;
    ReflectionHistory.capture();

    return recording.calls('uniform1f').find((call) => call.startsWith('uniform1f(uTemporalBlend'))!;
  }

  /**
   * The texture bound right after a texture unit was made active, from the recorded calls.
   * @param unit The `activeTexture` argument as the recording shows it.
   * @returns The texture's label.
   */
  function textureOnUnit(unit: string): string {
    const index = recording.log.indexOf(`activeTexture(${unit})`);

    assert.notEqual(index, -1, `nothing was bound on ${unit}`);

    return recording.log[index + 1];
  }

  void describe('blending with the last capture', () => {
    // the first capture has nothing of this place to keep: blending it with an empty target would fade in from black
    void test('keeps nothing on the first capture, and most of the last one after it', () => {
      assert.equal(captureBlend(), 'uniform1f(uTemporalBlend, 0)');
      assert.equal(captureBlend(), 'uniform1f(uTemporalBlend, 0.9)');
    });

    void test('keeps nothing after a map change', () => {
      ReflectionHistory.capture();
      ReflectionHistory.invalidate();

      assert.equal(captureBlend(), 'uniform1f(uTemporalBlend, 0)');
    });

    // a resized target holds nothing; the old picture would be reprojected onto the wrong texels
    void test('keeps nothing after a resize', () => {
      ReflectionHistory.capture();
      drawScene(800, 600);

      assert.equal(captureBlend(), 'uniform1f(uTemporalBlend, 0)');
    });

    void test('keeps nothing with r_ssr_temporal 0, and blends again once it is back on', () => {
      ReflectionHistory.capture();
      ssrTemporal.set('0');

      assert.equal(captureBlend(), 'uniform1f(uTemporalBlend, 0)');

      ssrTemporal.set('1');

      assert.equal(captureBlend(), 'uniform1f(uTemporalBlend, 0.9)');
    });

    // reading the target being written is a feedback loop, and the shaders must see the newest picture
    void test('reads the capture the shaders reflect and writes the other one, taking turns', () => {
      ReflectionHistory.capture();
      const written: string[] = [];

      for (let i = 0; i < 2; i++) {
        recording.log.length = 0;
        ReflectionHistory.bindForFrame();
        // TEXTURE0 + 17, the history's unit in the reflecting programs
        const reflected = textureOnUnit('34001');

        ReflectionHistory.capture();

        // the stand-in program's units are its sampler names, so TEXTURE0 + 'tPrevious'
        assert.equal(textureOnUnit('33984tPrevious'), reflected);
        // the mip chain is built on the texture just written, on unit 0
        written.push(textureOnUnit('TEXTURE0'));
        assert.notEqual(written[i], reflected);
      }

      assert.notEqual(written[0], written[1]);
    });
  });
});

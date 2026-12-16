import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';

import GL, { GLRenderTexture } from '../../source/engine/client/GL.ts';
import RenderTarget from '../../source/engine/client/renderer/frame/RenderTarget.ts';
import RenderTargetPair from '../../source/engine/client/renderer/frame/RenderTargetPair.ts';
import { eventBus } from '../../source/engine/common/EventBus.ts';
import { publishGlReady } from '../support/glEvents.ts';
import { createRecordingContext, type RecordingContext } from '../support/recordingContext.ts';

void describe('RenderTarget', () => {
  const previousContext = GL.gl;
  let recording: RecordingContext = null!;

  beforeEach(() => {
    recording = createRecordingContext();
    GL.gl = recording.gl;
    publishGlReady(recording.gl);
  });

  afterEach(() => {
    eventBus.publish('gl.shutdown');
    GL.gl = previousContext;
  });

  void describe('creation', () => {
    void test('attaches the textures it owns, in order, and draws to all of them', () => {
      new RenderTarget({
        name: 'scene',
        color: [{ storage: 'texture' }, { storage: 'texture' }],
        depth: { storage: 'texture', filter: 'nearest' },
      });

      assert.deepEqual(recording.calls('framebufferTexture2D'), [
        'framebufferTexture2D(FRAMEBUFFER, COLOR_ATTACHMENT0, TEXTURE_2D, texture 1, 0)',
        'framebufferTexture2D(FRAMEBUFFER, COLOR_ATTACHMENT1, TEXTURE_2D, texture 2, 0)',
        'framebufferTexture2D(FRAMEBUFFER, DEPTH_ATTACHMENT, TEXTURE_2D, texture 3, 0)',
      ]);
      assert.deepEqual(recording.calls('drawBuffers'), ['drawBuffers([COLOR_ATTACHMENT0, COLOR_ATTACHMENT1])']);
    });

    void test('leaves the default framebuffer bound', () => {
      new RenderTarget({ name: 'ping', color: [{ storage: 'texture' }], depth: null });

      const binds = recording.calls('bindFramebuffer');

      assert.equal(binds[binds.length - 1], 'bindFramebuffer(FRAMEBUFFER, null)');
    });

    void test('textures are filtered as asked and clamped, depth defaults to nearest and color to linear', () => {
      new RenderTarget({ name: 'a', color: [{ storage: 'texture' }, { storage: 'texture', filter: 'nearest' }], depth: { storage: 'texture' } });

      assert.deepEqual(recording.calls('texParameteri').filter((call) => call.includes('MAG_FILTER')), [
        'texParameteri(TEXTURE_2D, TEXTURE_MAG_FILTER, LINEAR)',
        'texParameteri(TEXTURE_2D, TEXTURE_MAG_FILTER, NEAREST)',
        'texParameteri(TEXTURE_2D, TEXTURE_MAG_FILTER, NEAREST)',
      ]);
      assert.equal(recording.calls('texParameteri').filter((call) => call.includes('CLAMP_TO_EDGE')).length, 6);
    });

    void test('a depth-only target draws no color and reads none', () => {
      new RenderTarget({ name: 'shadow', color: [], depth: { storage: 'texture' } });

      assert.deepEqual(recording.calls('drawBuffers'), ['drawBuffers([NONE])']);
      assert.deepEqual(recording.calls('readBuffer'), ['readBuffer(NONE)']);
    });

    void test('a renderbuffer is bound once before it is attached', () => {
      new RenderTarget({ name: 'msaa', color: [{ storage: 'renderbuffer' }], depth: { storage: 'renderbuffer' } });

      assert.deepEqual(recording.calls('bindRenderbuffer').slice(0, 4), [
        'bindRenderbuffer(RENDERBUFFER, renderbuffer 1)',
        'bindRenderbuffer(RENDERBUFFER, null)',
        'bindRenderbuffer(RENDERBUFFER, renderbuffer 2)',
        'bindRenderbuffer(RENDERBUFFER, null)',
      ]);
      assert.deepEqual(recording.calls('framebufferRenderbuffer'), [
        'framebufferRenderbuffer(FRAMEBUFFER, COLOR_ATTACHMENT0, RENDERBUFFER, renderbuffer 1)',
        'framebufferRenderbuffer(FRAMEBUFFER, DEPTH_ATTACHMENT, RENDERBUFFER, renderbuffer 2)',
      ]);
    });

    void test('an external texture is attached and nothing else', () => {
      const external = new GLRenderTexture();

      new RenderTarget({ name: 'copy', color: [{ storage: 'external', texture: external }], depth: null });

      assert.deepEqual(recording.calls('framebufferTexture2D'), [
        'framebufferTexture2D(FRAMEBUFFER, COLOR_ATTACHMENT0, TEXTURE_2D, texture 1, 0)',
      ]);
      assert.equal(recording.calls('texParameteri').length, 0);
    });
  });

  void describe('resize', () => {
    void test('allocates textures at the size, color and depth with their formats', () => {
      const target = new RenderTarget({ name: 'scene', color: [{ storage: 'texture' }], depth: { storage: 'texture' } });

      target.resize(640, 480);

      assert.deepEqual(recording.calls('texImage2D'), [
        'texImage2D(TEXTURE_2D, 0, RGBA, 640, 480, 0, RGBA, UNSIGNED_BYTE, null)',
        'texImage2D(TEXTURE_2D, 0, DEPTH_COMPONENT24, 640, 480, 0, DEPTH_COMPONENT, UNSIGNED_INT, null)',
      ]);
      assert.equal(target.width, 640);
      assert.equal(target.height, 480);
    });

    void test('does nothing when neither size nor samples changed', () => {
      const target = new RenderTarget({ name: 'scene', color: [{ storage: 'texture' }], depth: null });

      target.resize(640, 480);
      const callsAfterFirst = recording.log.length;
      target.resize(640, 480);

      assert.equal(recording.log.length, callsAfterFirst);
    });

    void test('multisamples renderbuffers when asked, and a change of the sample count alone reallocates', () => {
      const target = new RenderTarget({ name: 'msaa', color: [{ storage: 'renderbuffer' }], depth: { storage: 'renderbuffer' } });

      target.resize(640, 480, 4);
      target.resize(640, 480, 2);

      assert.deepEqual(recording.calls('renderbufferStorageMultisample'), [
        'renderbufferStorageMultisample(RENDERBUFFER, 4, RGBA8, 640, 480)',
        'renderbufferStorageMultisample(RENDERBUFFER, 4, DEPTH_COMPONENT24, 640, 480)',
        'renderbufferStorageMultisample(RENDERBUFFER, 2, RGBA8, 640, 480)',
        'renderbufferStorageMultisample(RENDERBUFFER, 2, DEPTH_COMPONENT24, 640, 480)',
      ]);
      assert.equal(target.samples, 2);
    });

    void test('a size of zero releases the storage', () => {
      const target = new RenderTarget({ name: 'msaa', color: [{ storage: 'renderbuffer' }], depth: null });

      target.resize(640, 480, 4);
      target.resize(0, 0, 0);

      assert.deepEqual(recording.calls('renderbufferStorage'), ['renderbufferStorage(RENDERBUFFER, RGBA8, 0, 0)']);
    });

    void test('leaves an external texture alone', () => {
      const external = new GLRenderTexture();
      const target = new RenderTarget({ name: 'copy', color: [{ storage: 'external', texture: external }], depth: { storage: 'renderbuffer' } });

      target.resize(320, 200);

      assert.equal(recording.calls('texImage2D').length, 0);
      assert.deepEqual(recording.calls('renderbufferStorage'), ['renderbufferStorage(RENDERBUFFER, DEPTH_COMPONENT24, 320, 200)']);
    });
  });

  void describe('isAttached', () => {
    void test('is true for the textures the framebuffer draws into and false for any other', () => {
      const external = new GLRenderTexture();
      const target = new RenderTarget({
        name: 'scene',
        color: [{ storage: 'texture' }, { storage: 'external', texture: external }],
        depth: { storage: 'texture' },
      });
      const other = new RenderTarget({ name: 'ping', color: [{ storage: 'texture' }], depth: null });

      assert.equal(target.isAttached(target.colorTexture(0)), true);
      assert.equal(target.isAttached(external), true);
      assert.equal(target.isAttached(target.depthTexture!), true);
      assert.equal(target.isAttached(other.colorTexture(0)), false);
    });

    void test('names the textures after their target, and an external one after its first owner', () => {
      const target = new RenderTarget({ name: 'scene', color: [{ storage: 'texture' }], depth: { storage: 'texture' } });
      const copy = new RenderTarget({ name: 'copy', color: [{ storage: 'external', texture: target.colorTexture(0) }], depth: null });

      assert.equal(RenderTarget.describeTexture(target.colorTexture(0)), 'scene.color0');
      assert.equal(RenderTarget.describeTexture(target.depthTexture!), 'scene.depth');
      assert.equal(RenderTarget.ownerOf(copy.colorTexture(0)), target);
    });
  });

  void describe('bound', () => {
    void test('follows the binds of the class and the screen after unbind', () => {
      const target = new RenderTarget({ name: 'scene', color: [{ storage: 'texture' }], depth: null });

      assert.equal(RenderTarget.bound, null);

      target.bind();
      assert.equal(RenderTarget.bound, target);

      RenderTarget.unbind();
      assert.equal(RenderTarget.bound, null);

      target.bindForRead();
      assert.equal(RenderTarget.bound, null);

      target.bindForDraw();
      assert.equal(RenderTarget.bound, target);

      RenderTarget.bindOutput(null);
      assert.equal(RenderTarget.bound, null);
    });
  });

  void describe('color formats', () => {
    void test('a half float texture is allocated as RGBA16F and a renderbuffer as RGBA16F storage', () => {
      const target = new RenderTarget({
        name: 'bake',
        color: [{ storage: 'texture', format: 'rgba16f' }, { storage: 'texture' }],
        depth: { storage: 'renderbuffer' },
      });
      const multisampled = new RenderTarget({ name: 'ms', color: [{ storage: 'renderbuffer', format: 'rgba16f' }], depth: null });

      target.resize(64, 64);
      multisampled.resize(64, 64, 4);

      assert.deepEqual(recording.calls('texImage2D'), [
        'texImage2D(TEXTURE_2D, 0, RGBA16F, 64, 64, 0, RGBA, HALF_FLOAT, null)',
        'texImage2D(TEXTURE_2D, 0, RGBA, 64, 64, 0, RGBA, UNSIGNED_BYTE, null)',
      ]);
      assert.deepEqual(recording.calls('renderbufferStorageMultisample'), ['renderbufferStorageMultisample(RENDERBUFFER, 4, RGBA16F, 64, 64)']);
    });
  });

  void describe('optional attachments', () => {
    /**
     * A scene-like target: two color textures always there, a half-float and an 8-bit one only while asked for.
     * @returns The target.
     */
    function createTarget(): RenderTarget {
      return new RenderTarget({
        name: 'scene',
        color: [
          { storage: 'texture' },
          { storage: 'texture' },
          { storage: 'texture', format: 'rgba16f', optional: true },
          { storage: 'texture', filter: 'nearest', optional: true },
        ],
        depth: { storage: 'texture' },
      });
    }

    void test('are neither attached nor drawn into nor given storage until asked for', () => {
      const target = createTarget();

      target.resize(640, 480);

      assert.deepEqual(recording.calls('framebufferTexture2D').map((call) => call.split(',')[1].trim()), ['COLOR_ATTACHMENT0', 'COLOR_ATTACHMENT1', 'DEPTH_ATTACHMENT']);
      assert.deepEqual(recording.calls('drawBuffers'), ['drawBuffers([COLOR_ATTACHMENT0, COLOR_ATTACHMENT1])']);
      // color, emissive and depth: the half-float texture has no storage, and no 0 by 0 call either
      assert.equal(recording.calls('texImage2D').length, 3);
      assert.equal(target.isAttached(target.colorTexture(2)), false);
    });

    void test('are attached with storage at the size of the target, and the binding the renderer knows is kept', () => {
      const target = createTarget();
      const other = new RenderTarget({ name: 'other', color: [{ storage: 'texture' }], depth: null });

      target.resize(640, 480);
      other.bind();
      recording.log.length = 0;

      target.attachOptional(true);

      assert.deepEqual(recording.calls('texImage2D'), [
        'texImage2D(TEXTURE_2D, 0, RGBA16F, 640, 480, 0, RGBA, HALF_FLOAT, null)',
        'texImage2D(TEXTURE_2D, 0, RGBA, 640, 480, 0, RGBA, UNSIGNED_BYTE, null)',
      ]);
      assert.deepEqual(recording.calls('framebufferTexture2D'), [
        'framebufferTexture2D(FRAMEBUFFER, COLOR_ATTACHMENT2, TEXTURE_2D, texture 3, 0)',
        'framebufferTexture2D(FRAMEBUFFER, COLOR_ATTACHMENT3, TEXTURE_2D, texture 4, 0)',
      ]);
      assert.equal(recording.calls('bindFramebuffer').at(-1), 'bindFramebuffer(FRAMEBUFFER, framebuffer 2)');
      assert.equal(RenderTarget.bound, other);
      assert.equal(target.isAttached(target.colorTexture(3)), true);
    });

    void test('follow a resize while attached', () => {
      const target = createTarget();

      target.attachOptional(true);
      recording.log.length = 0;

      target.resize(320, 200);

      assert.equal(recording.calls('texImage2D').filter((call) => call.includes('320, 200')).length, 5);
    });

    void test('taken off, they release their storage and are no longer drawn into', () => {
      const target = createTarget();

      target.resize(640, 480);
      target.attachOptional(true);
      target.bind();
      target.drawToOptional(true);
      recording.log.length = 0;

      target.attachOptional(false);

      assert.deepEqual(recording.calls('texImage2D'), [
        'texImage2D(TEXTURE_2D, 0, RGBA16F, 0, 0, 0, RGBA, HALF_FLOAT, null)',
        'texImage2D(TEXTURE_2D, 0, RGBA, 0, 0, 0, RGBA, UNSIGNED_BYTE, null)',
      ]);
      assert.deepEqual(recording.calls('framebufferTexture2D'), [
        'framebufferTexture2D(FRAMEBUFFER, COLOR_ATTACHMENT2, TEXTURE_2D, null, 0)',
        'framebufferTexture2D(FRAMEBUFFER, COLOR_ATTACHMENT3, TEXTURE_2D, null, 0)',
      ]);
      // drawing into an attachment point that holds nothing makes the framebuffer incomplete
      assert.deepEqual(recording.calls('drawBuffers'), ['drawBuffers([COLOR_ATTACHMENT0, COLOR_ATTACHMENT1])']);
      assert.equal(target.optionalAttached, false);
    });

    void test('multisampled renderbuffers get the sample count of the target', () => {
      const target = new RenderTarget({
        name: 'scene-msaa',
        color: [{ storage: 'renderbuffer' }, { storage: 'renderbuffer', format: 'rgba16f', optional: true }],
        depth: { storage: 'renderbuffer' },
      });

      target.resize(640, 480, 4);
      recording.log.length = 0;

      target.attachOptional(true);

      assert.deepEqual(recording.calls('renderbufferStorageMultisample'), ['renderbufferStorageMultisample(RENDERBUFFER, 4, RGBA16F, 640, 480)']);
      assert.deepEqual(recording.calls('framebufferRenderbuffer'), ['framebufferRenderbuffer(FRAMEBUFFER, COLOR_ATTACHMENT1, RENDERBUFFER, renderbuffer 2)']);
    });

    void test('are drawn into only while asked for', () => {
      const target = createTarget();

      target.attachOptional(true);
      target.bind();
      recording.log.length = 0;

      target.drawToOptional(true);
      target.drawToOptional(false);

      assert.deepEqual(recording.calls('drawBuffers'), [
        'drawBuffers([COLOR_ATTACHMENT0, COLOR_ATTACHMENT1, COLOR_ATTACHMENT2, COLOR_ATTACHMENT3])',
        'drawBuffers([COLOR_ATTACHMENT0, COLOR_ATTACHMENT1])',
      ]);
    });

    void test('are put back with the others after a pass attached other images, and only while attached', () => {
      const target = createTarget();

      target.bind();
      recording.log.length = 0;
      target.reattach();

      assert.equal(recording.calls('framebufferTexture2D').length, 2);

      target.attachOptional(true);
      recording.log.length = 0;
      target.reattach();

      assert.deepEqual(recording.calls('framebufferTexture2D').map((call) => call.split(',')[1].trim()), ['COLOR_ATTACHMENT0', 'COLOR_ATTACHMENT1', 'COLOR_ATTACHMENT2', 'COLOR_ATTACHMENT3']);
      assert.deepEqual(recording.calls('drawBuffers'), ['drawBuffers([COLOR_ATTACHMENT0, COLOR_ATTACHMENT1])']);
    });
  });

  void describe('cube faces', () => {
    void test('attaches a face and level of a cube texture as the only color attachment', () => {
      const target = new RenderTarget({ name: 'cube', color: [], depth: null });
      const cube = { label: 'cube' } as unknown as WebGLTexture;

      recording.log.length = 0;
      target.attachColorCubeFace(cube, 5, 2);

      // NEGATIVE_Z is 34074
      assert.deepEqual(recording.log, ['framebufferTexture2D(FRAMEBUFFER, COLOR_ATTACHMENT0, 34074, cube, 2)', 'drawBuffers([COLOR_ATTACHMENT0])', 'readBuffer(COLOR_ATTACHMENT0)']);
    });

    void test('a target made without colors reads the layer or texture attached to it, so a blit copies from it', () => {
      // the probe atlas copies bakes between two such targets; reading NONE, WebGL 2 failed every copy with
      // "Attempt to read from a missing color attachment" and nothing was copied
      const target = new RenderTarget({ name: 'copy-source', color: [], depth: null });
      const texture = { label: 'bake' } as unknown as WebGLTexture;

      target.attachColorLayer(texture, 3, 1);
      assert.equal(recording.calls('readBuffer').at(-1), 'readBuffer(COLOR_ATTACHMENT0)');

      recording.log.length = 0;
      target.attachColorTexture(texture, 2);
      assert.deepEqual(recording.calls('readBuffer'), ['readBuffer(COLOR_ATTACHMENT0)']);
    });

    void test('attaches the face of a cube texture as the depth attachment', () => {
      const target = new RenderTarget({ name: 'shadow-point', color: [], depth: null });
      const cube = { label: 'cube' } as unknown as WebGLTexture;

      recording.log.length = 0;
      target.attachDepthCubeFace(cube, 3);

      // TEXTURE_CUBE_MAP_POSITIVE_X is 34069, face 3 is NEGATIVE_Y
      assert.deepEqual(recording.log, ['framebufferTexture2D(FRAMEBUFFER, DEPTH_ATTACHMENT, 34072, cube, 0)']);
    });
  });

  void describe('mip levels', () => {
    // a mipmapped filter on MAG_FILTER is INVALID_ENUM, and a plain one on MIN_FILTER never reads the levels
    void test('a mipmapped texture is minified between its levels and magnified from level 0', () => {
      new RenderTarget({ name: 'picture', color: [{ storage: 'texture', mipmapped: true }, { storage: 'texture', filter: 'nearest', mipmapped: true }], depth: null });

      assert.deepEqual(recording.calls('texParameteri').filter((call) => call.includes('_FILTER')), [
        'texParameteri(TEXTURE_2D, TEXTURE_MIN_FILTER, LINEAR_MIPMAP_LINEAR)',
        'texParameteri(TEXTURE_2D, TEXTURE_MAG_FILTER, LINEAR)',
        'texParameteri(TEXTURE_2D, TEXTURE_MIN_FILTER, NEAREST_MIPMAP_NEAREST)',
        'texParameteri(TEXTURE_2D, TEXTURE_MAG_FILTER, NEAREST)',
      ]);
    });

    void test('are made from the texture of the attachment asked for', () => {
      const target = new RenderTarget({ name: 'picture', color: [{ storage: 'texture', mipmapped: true }, { storage: 'texture' }], depth: null });

      // the resize leaves the second texture bound
      target.resize(64, 32);
      target.generateMipmaps(0);

      const generated = recording.log.indexOf('generateMipmap(TEXTURE_2D)');

      assert.equal(recording.log.slice(0, generated).findLast((line) => line.startsWith('bindTexture(')), 'bindTexture(TEXTURE_2D, texture 1)');
      assert.equal(recording.calls('generateMipmap').length, 1);
    });

    // R9a stopped filling the planar pictures' levels while their blur is off: with only level 0 allocated and a
    // mipmapped filter, the texture was incomplete and sampled black until the cvar was toggled
    void test('are not read before they are filled at the size of the target, so level 0 alone samples', () => {
      const target = new RenderTarget({ name: 'picture', color: [{ storage: 'texture', mipmapped: true }], depth: null });
      const maxLevels = (): string[] => recording.calls('texParameteri').filter((call) => call.includes('TEXTURE_MAX_LEVEL'));

      target.resize(64, 32);
      assert.deepEqual(maxLevels(), ['texParameteri(TEXTURE_2D, TEXTURE_MAX_LEVEL, 0)']);

      // generateMipmap stops at TEXTURE_MAX_LEVEL, so it has to be raised first: 2^6 = 64
      target.generateMipmaps();
      assert.deepEqual(maxLevels().slice(1), ['texParameteri(TEXTURE_2D, TEXTURE_MAX_LEVEL, 6)']);
      assert.ok(recording.log.indexOf('texParameteri(TEXTURE_2D, TEXTURE_MAX_LEVEL, 6)') < recording.log.indexOf('generateMipmap(TEXTURE_2D)'));

      // the levels filled at 64 by 32 do not fit 128 by 64
      target.resize(128, 64);
      assert.deepEqual(maxLevels().slice(2), ['texParameteri(TEXTURE_2D, TEXTURE_MAX_LEVEL, 0)']);
    });

    // A pass draws the planar picture's level 1 itself (R9c): a mutable texture's level above its base can be attached
    // only while the texture is mipmap complete, and with level 0 alone the framebuffer was incomplete
    void test('get their storage with level 0, each at its size down to one texel', () => {
      const target = new RenderTarget({ name: 'picture', color: [{ storage: 'texture', format: 'rgba16f', mipmapped: true }], depth: null });

      target.resize(5, 3);

      assert.deepEqual(recording.calls('texImage2D'), [
        'texImage2D(TEXTURE_2D, 0, RGBA16F, 5, 3, 0, RGBA, HALF_FLOAT, null)',
        'texImage2D(TEXTURE_2D, 1, RGBA16F, 2, 1, 0, RGBA, HALF_FLOAT, null)',
        'texImage2D(TEXTURE_2D, 2, RGBA16F, 1, 1, 0, RGBA, HALF_FLOAT, null)',
      ]);
    });

    void test('are made from the level a pass drew, which the texture is then sampled from no longer', () => {
      const target = new RenderTarget({ name: 'picture', color: [{ storage: 'texture', mipmapped: true }], depth: null });

      target.resize(64, 32);
      target.openMipLevels();
      // level 1 can be attached only once the top level reaches it, before any generateMipmap
      assert.equal(recording.calls('texParameteri').at(-1), 'texParameteri(TEXTURE_2D, TEXTURE_MAX_LEVEL, 6)');

      const start = recording.log.length;

      target.generateMipmaps(0, 1);

      assert.deepEqual(recording.log.slice(start).filter((line) => line.includes('BASE_LEVEL') || line.startsWith('generateMipmap')), [
        'texParameteri(TEXTURE_2D, TEXTURE_BASE_LEVEL, 1)',
        'generateMipmap(TEXTURE_2D)',
        'texParameteri(TEXTURE_2D, TEXTURE_BASE_LEVEL, 0)',
      ]);
    });

    // texParameteri and generateMipmap act on the active unit's texture, and the bind cache skips activeTexture when
    // the texture is on its unit already: they changed whatever texture was bound where another bind had left the unit
    void test('are made on the unit of the texture, though another unit was made active since it was bound there', () => {
      const target = new RenderTarget({ name: 'picture', color: [{ storage: 'texture', mipmapped: true }], depth: null });

      target.resize(64, 32);
      new GLRenderTexture().bind(3);

      const start = recording.log.length;

      target.generateMipmaps();

      const calls = recording.log.slice(start);

      assert.equal(calls.slice(0, calls.indexOf('generateMipmap(TEXTURE_2D)')).findLast((line) => line.startsWith('activeTexture(')), 'activeTexture(TEXTURE0)');
    });

    void test('a texture without levels keeps the default range', () => {
      const target = new RenderTarget({ name: 'scene', color: [{ storage: 'texture' }], depth: { storage: 'texture' } });

      target.resize(64, 32);
      assert.equal(recording.calls('texParameteri').filter((call) => call.includes('TEXTURE_MAX_LEVEL')).length, 0);
    });

    void test('go up to the level of one texel along the longer side, none before the target has a size', () => {
      const target = new RenderTarget({ name: 'picture', color: [{ storage: 'texture', mipmapped: true }], depth: null });

      assert.equal(target.maxMipLevel, 0);

      // 2^8 = 256 <= 321 < 512
      target.resize(321, 241);
      assert.equal(target.maxMipLevel, 8);

      target.resize(1, 1);
      assert.equal(target.maxMipLevel, 0);
    });
  });

  void describe('free', () => {
    void test('deletes the framebuffer and what it owns, and not an external texture', () => {
      const external = new GLRenderTexture();
      const target = new RenderTarget({
        name: 'mixed',
        color: [{ storage: 'external', texture: external }, { storage: 'texture' }],
        depth: { storage: 'renderbuffer' },
      });

      target.free();

      assert.deepEqual(recording.calls('deleteFramebuffer'), ['deleteFramebuffer(framebuffer 1)']);
      assert.deepEqual(recording.calls('deleteTexture'), ['deleteTexture(texture 2)']);
      assert.deepEqual(recording.calls('deleteRenderbuffer'), ['deleteRenderbuffer(renderbuffer 1)']);
    });
  });

  void describe('limits', () => {
    void test('are read from the context once, and again after the context came back', () => {
      const first = RenderTarget.limits;
      const second = RenderTarget.limits;

      assert.deepEqual(first, { maxColorAttachments: 8, maxDrawBuffers: 8, maxSamples: 4 });
      assert.equal(first, second);
      assert.equal(recording.calls('getParameter').length, 3);

      eventBus.publish('gl.shutdown');
      GL.gl = recording.gl;
      publishGlReady(recording.gl);

      assert.notEqual(RenderTarget.limits, first);
    });
  });
});

void describe('RenderTargetPair', () => {
  const previousContext = GL.gl;

  beforeEach(() => {
    const { gl } = createRecordingContext();

    GL.gl = gl;
    publishGlReady(gl);
  });

  afterEach(() => {
    eventBus.publish('gl.shutdown');
    GL.gl = previousContext;
  });

  void test('what was written is what is read after a swap, and reset starts the history over', () => {
    const pair = new RenderTargetPair({ name: 'adaptation', color: [{ storage: 'texture' }], depth: null });
    const first = pair.read;
    const second = pair.write;

    assert.notEqual(first, second);
    assert.equal(first.name, 'adaptation-0');
    assert.equal(second.name, 'adaptation-1');

    pair.swap();

    assert.equal(pair.read, second);
    assert.equal(pair.write, first);

    pair.reset();

    assert.equal(pair.read, first);
  });

  void test('resizes both', () => {
    const pair = new RenderTargetPair({ name: 'history', color: [{ storage: 'texture' }], depth: null });

    pair.resize(64, 32);

    assert.equal(pair.read.width, 64);
    assert.equal(pair.write.height, 32);
  });
});

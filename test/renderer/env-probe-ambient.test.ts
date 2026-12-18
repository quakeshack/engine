import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';

import GL from '../../source/engine/client/GL.ts';
import type { GLCubeTexture } from '../../source/engine/client/GL.ts';
import EnvProbeAmbient from '../../source/engine/client/renderer/lighting/EnvProbeAmbient.ts';
import { eventBus } from '../../source/engine/common/EventBus.ts';
import { patchMembers } from '../support/clientState.ts';
import { publishGlReady } from '../support/glEvents.ts';
import { createRecordingContext, createNamingProgram } from '../support/recordingContext.ts';
import { assertNear } from '../support/assertions.ts';

/** The constants the fake below answers with, distinct so a swapped argument shows. */
const PIXEL_PACK_BUFFER = 0x88EB;
const COPY_READ_BUFFER = 0x8F36;
const SYNC_STATUS = 0x9114;
const SIGNALED = 0x9119;

void describe('EnvProbeAmbient', () => {
  const previousContext = GL.gl;
  let log: string[] = [];
  let signaled = new Set<string>();
  let packBufferBound = false;
  let boundBuffer = '';
  let bufferPixels = new Map<string, Float32Array>();
  let pixels = new Float32Array(24);
  let restores: Array<() => void> = [];
  let hdr = true;
  let syncCounter = 0;

  beforeEach(() => {
    log = [];
    signaled = new Set();
    packBufferBound = false;
    boundBuffer = '';
    bufferPixels = new Map();
    pixels = new Float32Array(24);
    syncCounter = 0;
    hdr = true;

    // the recording context hands out the render target objects; the calls this class makes on top are faked here
    const recording = createRecordingContext();
    const fake = Object.assign(Object.create(recording.gl) as WebGL2RenderingContext, {
      PIXEL_PACK_BUFFER,
      COPY_READ_BUFFER,
      SYNC_STATUS,
      SIGNALED,
      SYNC_GPU_COMMANDS_COMPLETE: 0x9117,
      STREAM_READ: 0x88E1,
      createBuffer: () => ({ name: `buffer${log.filter((entry) => entry.startsWith('createBuffer')).length}` }),
      bindBuffer: (target: number, buffer: { name: string } | null) => {
        packBufferBound = target === PIXEL_PACK_BUFFER && buffer !== null;
        boundBuffer = buffer?.name ?? '';
        log.push(`bindBuffer ${target === PIXEL_PACK_BUFFER ? 'pack' : 'copy'} ${buffer?.name ?? 'null'}`);
      },
      bufferData: () => undefined,
      readPixels: (...args: unknown[]) => {
        // the buffer holds the pixels as they were when it was read into
        bufferPixels.set(boundBuffer, pixels.slice());
        log.push(`readPixels ${packBufferBound ? 'into buffer' : 'into array'} ${typeof args[6]}`);
      },
      fenceSync: () => ({ id: `sync${syncCounter++}` }),
      flush: () => undefined,
      getSyncParameter: (sync: { id: string }) => (signaled.has(sync.id) ? SIGNALED : 0),
      deleteSync: (sync: { id: string }) => { log.push(`deleteSync ${sync.id}`); },
      deleteBuffer: (buffer: { name: string }) => { log.push(`deleteBuffer ${buffer.name}`); },
      getBufferSubData: (_target: number, _offset: number, destination: Float32Array | Uint8Array) => {
        const source = bufferPixels.get(boundBuffer)!;

        if (destination instanceof Float32Array) {
          destination.set(source.subarray(0, destination.length));
        } else {
          destination.set(Uint8Array.from(source.subarray(0, destination.length), (value) => value));
        }
      },
    });
    const program = createNamingProgram();

    GL.gl = fake;
    publishGlReady(fake);
    restores = [patchMembers(GL, { UseProgram: () => program })];
  });

  afterEach(() => {
    EnvProbeAmbient.Clear();

    for (const restore of restores.reverse()) {
      restore();
    }

    eventBus.publish('gl.shutdown');
    GL.gl = previousContext;
  });

  const scratch = { bind: () => undefined } as unknown as GLCubeTexture;

  void test('Measure queues one readback into a pack buffer, leaves the cube alone and unbinds the buffer', () => {
    const out = new Float32Array(18).fill(-1);

    EnvProbeAmbient.Measure(scratch, 64, hdr, out);

    assert.deepEqual(log.filter((entry) => entry.startsWith('readPixels')), ['readPixels into buffer number'], 'the last argument is a byte offset');
    assert.equal(packBufferBound, false, 'a later readPixels into an array would fail with INVALID_OPERATION');
    assert.ok(out.every((value) => value === -1), 'nothing is written before the GPU is done');
  });

  void test('Poll writes nothing before the fence signals, then the RGB of the six pixels in order, and frees sync and buffer', () => {
    const out = new Float32Array(18);

    pixels.set([
      1, 0.1, 0.2, 1, // +X
      2, 0.3, 0.4, 1, // -X
      3, 0.5, 0.6, 1, // +Y
      4, 0.7, 0.8, 1, // -Y
      5, 0.9, 1.0, 1, // +Z
      6, 1.1, 1.2, 1, // -Z
    ]);
    EnvProbeAmbient.Measure(scratch, 64, hdr, out);

    assert.deepEqual(EnvProbeAmbient.Poll(), []);
    assert.ok(out.every((value) => value === 0));

    signaled.add('sync0');
    assert.equal(EnvProbeAmbient.Poll()[0], out);

    // a swapped axis would light a model from the wrong side
    assert.deepEqual([...out].map((value) => Math.round(value * 10) / 10), [1, 0.1, 0.2, 2, 0.3, 0.4, 3, 0.5, 0.6, 4, 0.7, 0.8, 5, 0.9, 1, 6, 1.1, 1.2]);
    assert.ok(log.includes('deleteSync sync0'));
    assert.ok(log.some((entry) => entry.startsWith('deleteBuffer')));
    assert.deepEqual(EnvProbeAmbient.Poll(), [], 'a result lands once');
  });

  void test('Poll collects the finished readbacks and keeps the others', () => {
    const first = new Float32Array(18);
    const second = new Float32Array(18);

    pixels.fill(0.5);
    EnvProbeAmbient.Measure(scratch, 64, hdr, first);
    EnvProbeAmbient.Measure(scratch, 64, hdr, second);
    signaled.add('sync1');

    assert.deepEqual(EnvProbeAmbient.Poll().map((landed) => landed === second), [true], 'the probe whose row is written');
    assert.equal(second[0], 0.5);
    assert.equal(first[0], 0);

    signaled.add('sync0');
    assert.deepEqual(EnvProbeAmbient.Poll().map((landed) => landed === first), [true]);
    assert.equal(first[0], 0.5);
  });

  void test('Poll writes the newer of two measurements of one probe that land together', () => {
    // a probe measured twice (a rebake while the first readback was in flight) keeps its latest light
    const out = new Float32Array(18);

    pixels.fill(0.25);
    EnvProbeAmbient.Measure(scratch, 64, hdr, out);
    pixels.fill(0.75);
    EnvProbeAmbient.Measure(scratch, 64, hdr, out);
    signaled.add('sync0');
    signaled.add('sync1');

    assert.equal(EnvProbeAmbient.Poll().length, 2);
    assert.equal(out[0], 0.75);
    assert.deepEqual(EnvProbeAmbient.Poll(), [], 'both landed');
  });

  void test('on an RGBA8 context the bytes are divided by 255', () => {
    const out = new Float32Array(18);

    hdr = false;
    pixels.fill(255);
    pixels[0] = 51;
    EnvProbeAmbient.Measure(scratch, 64, hdr, out);
    signaled.add('sync0');
    EnvProbeAmbient.Poll();

    assertNear(out[0], 0.2);
    assert.equal(out[1], 1);
  });

  void test('Cancel deletes every pending readback and nothing lands afterwards', () => {
    const out = new Float32Array(18);

    pixels.fill(1);
    EnvProbeAmbient.Measure(scratch, 64, hdr, out);
    EnvProbeAmbient.Measure(scratch, 64, hdr, out);
    EnvProbeAmbient.Cancel();

    assert.deepEqual(log.filter((entry) => entry.startsWith('deleteSync')), ['deleteSync sync0', 'deleteSync sync1']);

    signaled.add('sync0');
    assert.deepEqual(EnvProbeAmbient.Poll(), []);
    assert.ok(out.every((value) => value === 0));
  });

  void test('gl.shutdown drops a measurement in flight and the target without touching the context', () => {
    // the bug this pins: the handler freed the target through a RenderTarget whose context was already gone, threw,
    // and the event bus skipped every gl.shutdown listener after it
    EnvProbeAmbient.Measure(scratch, 64, hdr, new Float32Array(18));
    log.length = 0;

    assert.doesNotThrow(() => { eventBus.publish('gl.shutdown'); });
    assert.deepEqual(log, []);
    publishGlReady(GL.gl);
    assert.deepEqual(EnvProbeAmbient.Poll(), [], 'nothing is left to land');
  });
});

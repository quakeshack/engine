import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';

import GL from '../../source/engine/client/GL.ts';
import type { GLProgramInfo, GLTexture } from '../../source/engine/client/GL.ts';
import EmissionMeter from '../../source/engine/client/renderer/lighting/EmissionMeter.ts';
import { eventBus } from '../../source/engine/common/EventBus.ts';
import { patchMembers } from '../support/clientState.ts';
import { assertNear } from '../support/assertions.ts';
import { publishGlReady } from '../support/glEvents.ts';
import { createRecordingContext } from '../support/recordingContext.ts';

/** Texels of the 32 × 32 measuring target. */
const PIXELS = 32 * 32;

void describe('EmissionMeter.Measure', () => {
  const previousContext = GL.gl;
  let fill: (pixels: Uint8Array) => void = () => undefined;
  let reads = 0;
  let restores: Array<() => void> = [];

  beforeEach(() => {
    reads = 0;
    fill = () => undefined;

    // the recording context hands out the render target; readPixels fills the meter's scratch as a GPU would
    const recording = createRecordingContext();
    const fake = Object.assign(Object.create(recording.gl) as WebGL2RenderingContext, {
      getParameter: () => new Int32Array([0, 0, 640, 480]),
      isEnabled: () => false,
      readPixels: (_x: number, _y: number, _width: number, _height: number, _format: number, _type: number, destination: Uint8Array) => {
        reads++;
        destination.fill(0);
        fill(destination);
      },
    });
    const program = new Proxy({}, { get: (_target, property) => (property === 'identifier' ? 'fake' : String(property)) }) as unknown as GLProgramInfo;

    GL.gl = fake;
    publishGlReady(fake);
    restores = [patchMembers(GL, { UseProgram: () => program })];
  });

  afterEach(() => {
    EmissionMeter.Clear();

    for (const restore of restores.reverse()) {
      restore();
    }

    eventBus.publish('gl.shutdown');
    GL.gl = previousContext;
  });

  /** @returns A texture stand-in that only needs `bind`. */
  function createTexture(): GLTexture {
    return { bind: () => undefined } as unknown as GLTexture;
  }

  void test('a quarter of the texels glowing gives coverage 0.25 and the glowing texels\' emission', () => {
    fill = (pixels) => {
      for (let pixel = 0; pixel < PIXELS / 4; pixel++) {
        pixels.set([255, 128, 0, 255], pixel * 4);
      }
    };

    const { emission, coverage } = EmissionMeter.Measure(createTexture(), createTexture(), 0);

    assertNear(coverage, 0.25);
    assertNear(emission[0], 1);
    assertNear(emission[1], 128 / 255);
    assertNear(emission[2], 0);
  });

  void test('faint texels below the threshold do not count as glowing but keep their share of the power', () => {
    // half the texels at 1 (glowing), half at 2/255 (luminance 0.008, under 0.02): the average stays exact
    fill = (pixels) => {
      for (let pixel = 0; pixel < PIXELS; pixel++) {
        const value = pixel < PIXELS / 2 ? 255 : 2;

        pixels.set([value, value, value, 255], pixel * 4);
      }
    };

    const { emission, coverage } = EmissionMeter.Measure(createTexture(), createTexture(), 0);

    assertNear(coverage, 0.5);
    assertNear(emission[0] * coverage, (255 + 2) / 2 / 255);
  });

  void test('nothing glowing gives coverage 0 and black, so no source is made', () => {
    const { emission, coverage } = EmissionMeter.Measure(createTexture(), createTexture(), 0);

    assert.equal(coverage, 0);
    assert.deepEqual([...emission], [0, 0, 0]);
  });

  void test('a single glowing texel still has a coverage', () => {
    fill = (pixels) => {
      pixels.set([255, 255, 255, 255], 0);
    };

    assertNear(EmissionMeter.Measure(createTexture(), createTexture(), 0).coverage, 1 / PIXELS);
  });

  void test('the same inputs return the same record without drawing again, another bias draws', () => {
    const diffuse = createTexture();
    const luminance = createTexture();
    const first = EmissionMeter.Measure(diffuse, luminance, 0);

    assert.equal(EmissionMeter.Measure(diffuse, luminance, 0), first);
    assert.equal(reads, 1);

    EmissionMeter.Measure(diffuse, luminance, 1);
    assert.equal(reads, 2);
  });
});

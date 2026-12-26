import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import VoiceActivation from '../../source/engine/client/voice/VoiceActivation.ts';
import { assertNear } from '../support/assertions.ts';

/** Voice activation from level 40 on, open for 0.1 s afterwards: five frames of 20 ms. */
const BY_LEVEL = { byLevel: true, threshold: 40, delay: 0.1 };

/**
 * Lets the microphone hear something for a while.
 * @param activation What decides.
 * @param levels How loud each frame is.
 * @param settings The settings.
 * @returns For each frame whether it is sent.
 */
function hear(activation: VoiceActivation, levels: readonly number[], settings = BY_LEVEL): boolean[] {
  return levels.map((level) => {
    activation.hear(level, settings);

    return activation.isOpen;
  });
}

void describe('VoiceActivation', () => {
  void test('is open from the first loud frame until the delay after the last one is over', () => {
    const sent = hear(new VoiceActivation(), [10, 50, 50, 10, 10, 10, 10, 10, 10, 10]);

    assert.deepEqual(sent, [false, true, true, true, true, true, true, true, false, false]);
  });

  void test('stays open over the quiet moments of a sentence', () => {
    assert.ok(hear(new VoiceActivation(), [50, 10, 10, 10, 50, 10, 10, 10, 50]).every((isSent) => isSent));
  });

  void test('sends everything while a key is held, however quiet, and stops with the key', () => {
    const activation = new VoiceActivation();
    const byKey = { ...BY_LEVEL, byLevel: false };

    activation.press('g');
    assert.deepEqual(hear(activation, [0, 0], byKey), [true, true]);

    activation.release('g');
    assert.deepEqual(hear(activation, [90], byKey), [false]);
  });

  void test('closes at once when voice activation is switched off', () => {
    const activation = new VoiceActivation();

    hear(activation, [50]);

    assert.deepEqual(hear(activation, [50], { ...BY_LEVEL, byLevel: false }), [false]);
  });
});

void describe('VoiceActivation.measure', () => {
  void test('puts silence at 0, full scale at 100, and equal ratios at equal steps between them', () => {
    const measure = (amplitude: number): number => VoiceActivation.measure(new Float32Array(960).fill(amplitude));

    assert.equal(measure(0), 0);
    assertNear(measure(1), 100);
    // a tenth of the amplitude is 20 dB less, a third of the 60 dB the scale spans
    assertNear(measure(0.1), 200 / 3, 1e-4);
    assertNear(measure(0.01), 100 / 3, 1e-4);
    assert.equal(measure(0.0001), 0);
  });
});

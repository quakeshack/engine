import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';

import VoiceSpeaker from '../../source/engine/client/voice/VoiceSpeaker.ts';
import { VoiceCodec } from '../../source/engine/network/VoiceMessage.ts';
import { assertNear } from '../support/assertions.ts';
import { FakeAudioContext, FakeAudioDecoder, FakeMicrophone, installWebAudio } from '../support/webAudio.ts';

void describe('VoiceSpeaker', () => {
  let restore: () => void;
  let context: FakeAudioContext;
  let speaker: VoiceSpeaker;

  beforeEach(() => {
    restore = installWebAudio(new FakeMicrophone());
    context = new FakeAudioContext();
    // the speaker only uses what the fake has
    speaker = new VoiceSpeaker(context as unknown as AudioContext, context.destination as unknown as AudioNode);
  });

  afterEach(() => { restore(); });

  /**
   * Plays a sentence, one packet every 20 ms and one frame for each.
   * @param packets The first byte of each packet, `null` for one that is lost.
   */
  function play(...packets: Array<number | null>): void {
    for (const [sequence, first] of packets.entries()) {
      if (first !== null) {
        speaker.take({ codec: VoiceCodec.opus, generation: 1, sequence, payload: new Uint8Array([first]) });
      }

      speaker.update();
      context.currentTime += 0.02;
    }
  }

  /**
   * How loud the voice is let through.
   * @param time When.
   * @returns 0 to 1.
   */
  function loudnessAt(time: number): number {
    return context.gains[0].gain.valueAt(time);
  }

  void test('plays what comes after a lost packet at its own time, not in place of the lost one', () => {
    // a decoder knows nothing of a lost packet, its timestamps fall behind by 20 ms for each
    play(1, 1, null, 1, 1);

    const times = context.sources.map((source) => source.startTime);

    assert.equal(times.length, 4);
    assertNear(times[1] - times[0], 0.02);
    assertNear(times[2] - times[1], 0.04);
    assertNear(times[3] - times[2], 0.02);
  });

  void test('is let through at full strength within a sentence, and fades at its ends and around a gap', () => {
    play(1, 1, 1, null, 1, 1);

    const [first, , third, fifth, last] = context.sources.map((source) => source.startTime);

    assertNear(loudnessAt(first), 0);
    assertNear(loudnessAt(first + 0.01), 1);
    assertNear(loudnessAt(first + 0.02), 1);
    assertNear(loudnessAt(first + 0.0399), 1);
    assertNear(loudnessAt(third + 0.02), 0);
    assertNear(loudnessAt(third + 0.03), 0);
    assertNear(loudnessAt(fifth), 0);
    assertNear(loudnessAt(fifth + 0.02), 1);
    assertNear(loudnessAt(last + 0.02), 0);
  });

  void test('goes on after a packet that cannot be decoded', (testContext) => {
    testContext.mock.method(console, 'warn', () => {});
    play(1, 0xff, 1, 1);

    assert.equal(context.sources.length, 3);
    assert.equal(FakeAudioDecoder.created, 2);
    // the queue of times was not left with the one of the broken packet
    assertNear(context.sources[1].startTime - context.sources[0].startTime, 0.04);
  });

  void test('is talking until the last sound has ended', () => {
    assert.equal(speaker.isTalking, false);

    play(1, 1);
    assert.equal(speaker.isTalking, true);

    context.currentTime = context.sources[1].startTime + 0.021;
    assert.equal(speaker.isTalking, false);
  });

  void test('is silent at once when it is disposed', () => {
    play(1, 1);
    speaker.dispose();

    assert.ok(context.sources.every((source) => source.isStopped && !source.isConnected));
    assert.equal(context.gains[0].isConnected, false);
  });
});

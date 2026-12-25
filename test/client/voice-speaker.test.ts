import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';

import Sound from '../../source/engine/client/Sound.ts';
import VoiceSpeaker from '../../source/engine/client/voice/VoiceSpeaker.ts';
import { VoiceCodec } from '../../source/engine/network/VoiceMessage.ts';
import Vector from '../../source/shared/Vector.ts';
import { assertNear } from '../support/assertions.ts';
import { createCvarStub } from '../support/cvarStub.ts';
import { installEngineMocks } from '../support/withEngineMocks.ts';
import { FakeAudioContext, FakeAudioDecoder, FakeMicrophone, installWebAudio } from '../support/webAudio.ts';

void describe('VoiceSpeaker', () => {
  let restore: () => void;
  let context: FakeAudioContext;
  let speaker: VoiceSpeaker;
  /** Where the player is who talks, `null` for a voice that is heard everywhere. */
  let origin: Vector | null;
  const listener = { origin: Sound._listenerOrigin, right: Sound._listenerRight, leaf: Sound._listenerLeaf };

  beforeEach(() => {
    const restoreAudio = installWebAudio(new FakeMicrophone());
    const restoreClient = installEngineMocks({ CL: { areaportals: createCvarStub(0), state: { worldmodel: null } } });

    restore = () => {
      restoreClient();
      restoreAudio();
      Sound._listenerOrigin = listener.origin;
      Sound._listenerRight = listener.right;
      Sound._listenerLeaf = listener.leaf;
    };
    origin = null;
    Sound._listenerOrigin = new Vector(100, 0, 0);
    Sound._listenerRight = new Vector(0, -1, 0);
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
        speaker.take({ codec: VoiceCodec.opus, generation: 1, sequence, payload: new Uint8Array([first]) }, origin);
      }

      speaker.update(1000);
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

  void test('counts as talking over a short gap, but not for long after the last sound', () => {
    assert.equal(speaker.isTalking, false);

    play(1, 1);
    context.currentTime = context.sources[1].startTime + 0.06;
    assert.equal(speaker.isTalking, true);

    context.currentTime += 1;
    assert.equal(speaker.isTalking, false);
  });

  void test('is heard everywhere alike without a place', () => {
    play(1, 1);

    assertNear(context.panners[0].pan.valueAt(context.currentTime), 0);
    assertNear(context.gains[1].gain.valueAt(context.currentTime), 1);
  });

  void test('comes from where the player is, quieter with the distance, from the first sound on', () => {
    // 250 units to the right of the listener, a quarter of the range
    origin = new Vector(100, -250, 0);
    play(1, 1);

    assertNear(context.panners[0].pan.valueAt(context.sources[0].startTime), 1);
    assertNear(context.gains[1].gain.valueAt(context.sources[0].startTime), 0.75);
  });

  void test('follows the listener who walks away in the middle of a sentence, without a jump', () => {
    origin = new Vector(100, 0, 0);
    play(1, 1, 1, 1);

    const before = context.currentTime;

    Sound._listenerOrigin = new Vector(600, 0, 0);
    speaker.update(1000);

    const volume = context.gains[1].gain;

    assertNear(volume.valueAt(before), 1);
    assert.ok(volume.valueAt(before + 0.005) > 0.8);
    assertNear(volume.valueAt(before + 0.2), 0.5, 0.01);
  });

  void test('is not audible beyond its range, though still talking', () => {
    origin = new Vector(1200, 0, 0);
    play(1, 1);

    assert.equal(speaker.isTalking, true);
    assert.equal(speaker.isAudible, false);
  });

  void test('is heard in full again when the same player talks to everybody', () => {
    // a proximity voice in play, and the round is over: the server sends no place any more
    origin = new Vector(600, 0, 0);
    play(1, 1);
    origin = null;
    speaker.take({ codec: VoiceCodec.opus, generation: 1, sequence: 2, payload: new Uint8Array([1]) }, origin);
    speaker.update(1000);

    assertNear(speaker.volume, 1);
  });

  void test('is silent at once when it is disposed', () => {
    play(1, 1);
    speaker.dispose();

    assert.ok(context.sources.every((source) => source.isStopped && !source.isConnected));
    assert.equal(context.gains[0].isConnected, false);
  });
});

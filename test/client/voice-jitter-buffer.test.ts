import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import VoiceJitterBuffer, { type DueVoicePacket } from '../../source/engine/client/voice/VoiceJitterBuffer.ts';
import { VoiceCodec } from '../../source/engine/network/VoiceMessage.ts';
import { assertNear } from '../support/assertions.ts';

/** Seconds in a packet. */
const PACKET = 0.02;

/** Seconds between two frames of the page that listens. */
const FRAME = 0.016;

/** A packet and when it comes in. */
interface Arrival {
  readonly at: number;
  readonly sequence: number;
  readonly generation?: number;
}

/** What was heard of a packet: which one, by the number it was sent with, and when. */
interface Heard {
  readonly packet: number;
  readonly time: number;
}

/**
 * The packets of a sentence as they come in over a network without trouble, 50 ms after they were spoken.
 * @param count How many.
 * @param first The sequence number of the first.
 * @returns The arrivals.
 */
function createSentence(count: number, first = 0): Arrival[] {
  return Array.from({ length: count }, (_unused, index) => ({ at: 1 + index * PACKET, sequence: (first + index) & 255 }));
}

/**
 * Lets packets come in and plays them frame by frame, as `VoiceSpeaker` does.
 * @param arrivals The packets, `packet` in the result is the index in here.
 * @param frame Seconds between two frames.
 * @returns What was heard, in the order it was handed out.
 */
function listen(arrivals: readonly Arrival[], frame = FRAME): Heard[] {
  const buffer = new VoiceJitterBuffer();
  const heard: Heard[] = [];
  const pending = arrivals.map((arrival, packet) => ({ ...arrival, packet })).sort((one, other) => one.at - other.at);
  const end = pending[pending.length - 1].at + 1;

  for (let now = pending[0].at; now < end; now += frame) {
    while (pending.length > 0 && pending[0].at <= now) {
      const { generation = 0, sequence, packet } = pending.shift()!;

      buffer.take({ codec: VoiceCodec.opus, generation, sequence, payload: new Uint8Array([packet & 255, packet >> 8]) }, now);
    }

    const due: DueVoicePacket[] = buffer.release(now);

    for (const { payload, time } of due) {
      // times are on samples, of which there are 48 in a millisecond
      assert.ok(time >= now - 1 / 48000, `packet ${payload[0]} is due at ${time}, which has passed at ${now}`);
      heard.push({ packet: payload[0] | (payload[1] << 8), time });
    }
  }

  // whatever happened, two packets are never heard at once
  for (let index = 1; index < heard.length; index++) {
    assert.ok(heard[index].time - heard[index - 1].time > PACKET - 1e-6, `packet ${heard[index].packet} is heard over the one before`);
  }

  return heard;
}

/**
 * Checks that packets are heard one behind the other without a gap.
 * @param heard What was heard.
 */
function assertSeamless(heard: readonly Heard[]): void {
  for (let index = 1; index < heard.length; index++) {
    assertNear(heard[index].time - heard[index - 1].time, PACKET);
  }
}

void describe('VoiceJitterBuffer', () => {
  void test('plays a sentence without a gap, a little after it came in', () => {
    const heard = listen(createSentence(50));

    assert.deepEqual(heard.map(({ packet }) => packet), Array.from({ length: 50 }, (_unused, index) => index));
    assertSeamless(heard);
    assertNear(heard[0].time - 1, VoiceJitterBuffer.START_DELAY, 1e-4);
  });

  void test('goes on after sequence number 255 with 0', () => {
    const heard = listen(createSentence(20, 250));

    assert.equal(heard.length, 20);
    assertSeamless(heard);
  });

  void test('puts swapped packets back in order', () => {
    const arrivals = createSentence(10);

    [arrivals[4], arrivals[5]] = [{ ...arrivals[4], sequence: 5 }, { ...arrivals[5], sequence: 4 }];

    const heard = listen(arrivals);

    // `packet` is the order they came in
    assert.deepEqual(heard.map(({ packet }) => packet), [0, 1, 2, 3, 5, 4, 6, 7, 8, 9]);
    assertSeamless(heard);
  });

  void test('leaves the time of a lost packet empty, so that the rest stays where it was', () => {
    const heard = listen(createSentence(10).filter(({ sequence }) => sequence !== 4));

    assert.equal(heard.length, 9);
    assertNear(heard[4].time - heard[3].time, 2 * PACKET);
    assertNear(heard[8].time - heard[0].time, 9 * PACKET);
  });

  void test('plays a packet that comes twice once', () => {
    const heard = listen(createSentence(10).flatMap((arrival) => [arrival, { ...arrival, at: arrival.at + 0.005 }]));

    assert.equal(heard.length, 10);
    assertSeamless(heard);
  });

  void test('waits longer from then on once the packets come too late', () => {
    // from packet 10 on the way through the network takes 80 ms more than the buffer allows for
    const arrivals = createSentence(40).map((arrival) => (arrival.sequence < 10 ? arrival : { ...arrival, at: arrival.at + 0.08 }));
    const heard = listen(arrivals);

    // a gap once, no packet lost, and no further gap although the delay stays
    assert.equal(heard.length, 40);
    assertSeamless(heard.slice(0, 10));
    assertSeamless(heard.slice(10));
  });

  void test('begins the next sentence with more delay after a bad one', () => {
    const late = createSentence(20).map((arrival) => (arrival.sequence < 10 ? arrival : { ...arrival, at: arrival.at + 0.08 }));
    const next = { at: 2, sequence: 0, generation: 1 };
    const heard = listen([...late, next]);

    assert.ok(heard[heard.length - 1].time - next.at > VoiceJitterBuffer.START_DELAY + 0.02);
  });

  void test('plays only the end of a pile that comes at once after a stall, and does not lag behind afterwards', () => {
    // half a second in which nothing gets through, then everything at once
    const arrivals = createSentence(80).map((arrival) => ({ ...arrival, at: arrival.sequence >= 20 && arrival.sequence < 45 ? 1 + 45 * PACKET : arrival.at }));
    const heard = listen(arrivals);
    const last = heard[heard.length - 1];

    assert.equal(last.packet, 79);
    assert.ok(last.time - arrivals[79].at <= VoiceJitterBuffer.MAX_DELAY + FRAME, `${last.time - arrivals[79].at} s behind`);
    assert.ok(heard.length >= 60, 'most of what was not in the pile is heard');
  });

  void test('drops what piled up while a map loaded, for all but the last moment', () => {
    // the client read no messages for five seconds
    const heard = listen(createSentence(250).map((arrival) => ({ ...arrival, at: 7 })));

    assert.equal(heard[heard.length - 1].packet, 249);
    assert.ok(heard.length <= VoiceJitterBuffer.MAX_DELAY / PACKET + 1, `${heard.length} packets`);
  });

  void test('goes on after a gap so long that the numbers seem to run backwards', () => {
    // 150 packets are lost although the others keep coming: 151 ahead reads as 105 behind
    const heard = listen([...createSentence(20), ...createSentence(150, 20 + 150).map((arrival) => ({ ...arrival, at: arrival.at + 20 * PACKET }))]);

    assert.equal(heard[heard.length - 1].packet, 169);
    assert.ok(heard.length >= 170 - 1.1 / PACKET, `silent for no more than about a second, ${heard.length} packets were heard`);
  });

  void test('goes on when the speaker\'s microphone falls behind for good', () => {
    // the speaker's page lost 0.4 s of sound without counting it: everything after is late by that, forever
    const heard = listen(createSentence(100).map((arrival) => (arrival.sequence < 30 ? arrival : { ...arrival, at: arrival.at + 0.4 })));

    assert.equal(heard.length, 100);
  });

  void test('starts over with a new sentence, and ignores what comes late of the one before', () => {
    const first = createSentence(10);
    const second = createSentence(10).map((arrival) => ({ ...arrival, at: arrival.at + 0.3, generation: 1 }));
    const straggler = { at: 1.35, sequence: 9, generation: 0 };
    const heard = listen([...first.slice(0, 9), ...second, straggler]);

    assert.deepEqual(heard.map(({ packet }) => packet), Array.from({ length: 19 }, (_unused, index) => index));
    assertSeamless(heard.slice(9));
  });

  void test('takes generation 0 as the one after 15', () => {
    const heard = listen([{ at: 1, sequence: 0, generation: 15 }, { at: 1.5, sequence: 0, generation: 0 }]);

    assert.equal(heard.length, 2);
  });

  void test('plays another player who takes over the slot, whatever their count', () => {
    // generation 9 would be an old one after 12
    const heard = listen([{ at: 1, sequence: 7, generation: 12 }, { at: 5, sequence: 3, generation: 9 }]);

    assert.equal(heard.length, 2);
    assertNear(heard[1].time - 5, VoiceJitterBuffer.START_DELAY, FRAME);
  });

  void test('keeps most of a sentence on a bad connection and a slow page', () => {
    // every tenth packet lost, the others up to 40 ms late, 30 frames a second
    const arrivals = createSentence(200)
      .filter(({ sequence }) => sequence % 10 !== 5)
      .map((arrival) => ({ ...arrival, at: arrival.at + ((arrival.sequence * 7919) % 41) / 1000 }));
    const heard = listen(arrivals, 1 / 30);

    assert.ok(heard.length >= 170, `${heard.length} of 180 packets`);
  });
});

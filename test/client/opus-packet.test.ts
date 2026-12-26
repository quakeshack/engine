import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import OpusPacket from '../../source/engine/client/voice/OpusPacket.ts';

/**
 * Builds the start of a packet.
 * @param configuration The configuration number of RFC 6716, table 2.
 * @param code How many frames follow: 0 one, 1 and 2 two, 3 as many as the next byte says.
 * @param rest What follows.
 * @returns The packet.
 */
function createPacket(configuration: number, code: number, ...rest: number[]): Uint8Array {
  return new Uint8Array([(configuration << 3) | code, ...rest]);
}

void describe('OpusPacket.duration', () => {
  void test('knows the frame lengths of all three codecs', () => {
    // RFC 6716, table 2: SILK 0-11, hybrid 12-15, CELT 16-31
    assert.equal(OpusPacket.duration(createPacket(9, 0)), 20);
    assert.equal(OpusPacket.duration(createPacket(11, 0)), 60);
    assert.equal(OpusPacket.duration(createPacket(12, 0)), 10);
    assert.equal(OpusPacket.duration(createPacket(15, 0)), 20);
    assert.equal(OpusPacket.duration(createPacket(16, 0)), 2.5);
    assert.equal(OpusPacket.duration(createPacket(31, 0)), 20);
  });

  void test('counts the frames in a packet', () => {
    assert.equal(OpusPacket.duration(createPacket(9, 1)), 40);
    assert.equal(OpusPacket.duration(createPacket(8, 2)), 20);
    // the count is in the lower six bits, the others say something about padding
    assert.equal(OpusPacket.duration(createPacket(9, 3, 0b1100_0011)), 60);
  });

  void test('finds no sound in a packet that is cut off', () => {
    assert.equal(OpusPacket.duration(new Uint8Array()), 0);
    assert.equal(OpusPacket.duration(createPacket(9, 3)), 0);
  });
});

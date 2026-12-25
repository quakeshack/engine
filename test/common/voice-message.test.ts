import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { SzBuffer } from '../../source/engine/network/MSG.ts';
import * as Protocol from '../../source/engine/network/Protocol.ts';
import { VoiceCodec, VoiceMessage, type VoicePacket } from '../../source/engine/network/VoiceMessage.ts';
import Vector from '../../source/shared/Vector.ts';

/**
 * Builds a packet whose bytes are all different.
 * @param length The length of its sound.
 * @returns The packet, with the highest generation and sequence there are.
 */
function packetOf(length: number): VoicePacket {
  return { codec: VoiceCodec.opus, generation: 15, sequence: 255, payload: Uint8Array.from({ length }, (_unused, index) => (index * 7) & 0xff) };
}

/**
 * Writes the packet part of a message by hand, as a broken or hostile sender could.
 * @param declared The length it says it has.
 * @param sent How many bytes really follow.
 * @returns The buffer, ready to be read.
 */
function forged(declared: number, sent: number): SzBuffer {
  const message = new SzBuffer(2048);

  message.writeByte(VoiceCodec.opus << 4);
  message.writeByte(0);
  message.writeUint16(declared);
  message.write(new Uint8Array(sent), sent);
  message.beginReading();

  return message;
}

void describe('VoiceMessage', () => {
  void test('a packet to the server comes back as it was sent, with nothing left over', () => {
    const message = new SzBuffer(VoiceMessage.MAX_SIZE_TO_SERVER);

    VoiceMessage.writeToServer(message, packetOf(VoiceMessage.MAX_PAYLOAD));
    message.beginReading();

    assert.equal(message.readByte(), Protocol.clc.voicechat);
    assert.deepEqual(VoiceMessage.readFromClient(message), packetOf(VoiceMessage.MAX_PAYLOAD));
    assert.equal(message.readcount, message.cursize);
  });

  void test('packets to a client share a message, with and without a position, each in the size it says', () => {
    const packets = [
      { ...packetOf(40), speaker: 31, origin: null },
      { ...packetOf(1), speaker: 0, origin: new Vector(-128.5, 64, 24) },
      { ...packetOf(63), speaker: 127, origin: null },
    ];
    const message = new SzBuffer(VoiceMessage.MAX_SHARED_SIZE);

    for (const packet of packets) {
      VoiceMessage.writeToClient(message, packet);
    }

    assert.equal(message.cursize, packets.reduce((sum, packet) => sum + VoiceMessage.sizeToClient(packet), 0));
    message.beginReading();

    for (const packet of packets) {
      assert.equal(message.readByte(), Protocol.svc.voicechat);
      assert.deepEqual(VoiceMessage.readFromServer(message), packet);
    }

    assert.equal(message.readcount, message.cursize);
  });

  void test('the sound that was read outlives the buffer it was read from', () => {
    // `net.message` is overwritten by the next message, long before the decoder takes the packet.
    const message = new SzBuffer(64);

    VoiceMessage.writeToServer(message, packetOf(8));
    message.beginReading();
    message.readByte();
    const packet = VoiceMessage.readFromClient(message)!;
    new Uint8Array(message.data).fill(0);

    assert.deepEqual(packet.payload, packetOf(8).payload);
  });

  void test('a packet beyond the limit, one without sound and one cut off are malformed in both directions', () => {
    const lengths: ReadonlyArray<readonly [declared: number, sent: number]> = [[VoiceMessage.MAX_PAYLOAD + 1, VoiceMessage.MAX_PAYLOAD + 1], [0, 0], [40, 39]];

    for (const [declared, sent] of lengths) {
      assert.equal(VoiceMessage.readFromClient(forged(declared, sent)), null, `to the server: ${sent} of ${declared} bytes`);
    }

    const cutOff = new SzBuffer(4);
    cutOff.writeByte(0x80); // a position is announced and does not follow
    cutOff.beginReading();

    assert.equal(VoiceMessage.readFromServer(cutOff), null);
  });
});

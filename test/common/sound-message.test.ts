import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { SzBuffer } from '../../source/engine/network/MSG.ts';
import * as Protocol from '../../source/engine/network/Protocol.ts';
import { SoundField, SoundMessage, type SoundStart } from '../../source/engine/network/SoundMessage.ts';
import Vector from '../../source/shared/Vector.ts';

/** The entity numbers around the limits of the packed short: signed (4095) until protocol 48, unsigned (8191) since. */
const ENTITIES = [0, 1, 4095, 4096, 8191, 8192, 65000, 65535];

/** Channels inside and outside the three bits of the packed short. */
const CHANNELS = [0, 1, 7, 8, 255];

/**
 * @returns A `svc.sound` for the entity and channel, with the given volume and attenuation.
 */
function soundFor(entity: number, channel: number, volume = 255, attenuation = 1.0): SoundStart {
  return { entity, channel, soundIndex: 42, origin: new Vector(128, -64, 24), volume, attenuation };
}

/**
 * @returns The buffer after `write` ran, positioned after the `svc` byte, which must be `command`.
 */
function written(command: number, write: (message: SzBuffer) => void): SzBuffer {
  const message = new SzBuffer(64);

  write(message);
  message.beginReading();
  assert.equal(message.readByte(), command);

  return message;
}

void describe('SoundMessage.writeStart and readStart', () => {
  void test('every entity and channel comes back as it was sent, with nothing left over', () => {
    // Until protocol 48 the client read the packed short signed: entity 4096 came back as -4096.
    for (const entity of ENTITIES) {
      for (const channel of CHANNELS) {
        const message = written(Protocol.svc.sound, (buffer) => { SoundMessage.writeStart(buffer, soundFor(entity, channel)); });
        const sound = SoundMessage.readStart(message);

        assert.deepEqual([sound.entity, sound.channel, sound.soundIndex, [...sound.origin]], [entity, channel, 42, [128, -64, 24]], `entity ${entity} channel ${channel}`);
        assert.equal(message.readcount, message.cursize);
        assert.equal(message.badread, false);
      }
    }
  });

  void test('volume and attenuation come back alongside a large entity', () => {
    const message = written(Protocol.svc.sound, (buffer) => { SoundMessage.writeStart(buffer, soundFor(65000, 9, 100, 2.5)); });
    const sound = SoundMessage.readStart(message);

    assert.deepEqual([sound.entity, sound.channel, sound.volume, sound.attenuation], [65000, 9, 100, 2.5]);
    assert.equal(message.readcount, message.cursize);
  });

  void test('a sound that fits the packed short has protocol 47\'s bytes', () => {
    const message = new SzBuffer(64);
    const expected = new SzBuffer(64);

    SoundMessage.writeStart(message, soundFor(4095, 3, 100, 0.5));
    expected.writeByte(Protocol.svc.sound);
    expected.writeByte(SoundField.volume | SoundField.attenuation);
    expected.writeByte(100);
    expected.writeByte(32);
    expected.writeShort((4095 << 3) + 3);
    expected.writeByte(42);
    expected.writeCoordVector(new Vector(128, -64, 24));

    assert.deepEqual(new Uint8Array(message.data, 0, message.cursize), new Uint8Array(expected.data, 0, expected.cursize));
  });

  void test('only an entity from 8192 on or a channel from 8 on takes the large form, one byte longer', () => {
    const sizes = [[8191, 7], [8192, 7], [8191, 8]].map(([entity, channel]) => {
      const message = new SzBuffer(64);

      SoundMessage.writeStart(message, soundFor(entity, channel, 0, 0));

      return message.cursize;
    });

    assert.deepEqual(sizes, [19, 20, 20]);
    assert.equal(Math.max(...sizes), SoundMessage.MAX_START_SIZE);
  });
});

void describe('SoundMessage.writeStop and readStop', () => {
  void test('every entity and channel comes back as it was sent, with nothing left over', () => {
    for (const entity of ENTITIES) {
      for (const channel of CHANNELS) {
        const message = written(Protocol.svc.stopsound, (buffer) => { SoundMessage.writeStop(buffer, entity, channel); });

        assert.deepEqual(SoundMessage.readStop(message), { entity, channel }, `entity ${entity} channel ${channel}`);
        assert.equal(message.readcount, message.cursize);
      }
    }
  });

  void test('a large entity costs one byte more than a packed one', () => {
    const sizes = [[8191, 7], [8192, 0]].map(([entity, channel]) => {
      const message = new SzBuffer(64);

      SoundMessage.writeStop(message, entity, channel);

      return message.cursize;
    });

    assert.deepEqual(sizes, [4, SoundMessage.MAX_STOP_SIZE]);
  });
});

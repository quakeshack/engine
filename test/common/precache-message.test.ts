import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { HostError } from '../../source/engine/common/Errors.ts';
import { SzBuffer } from '../../source/engine/network/MSG.ts';
import { PrecacheKind, PrecacheMessage } from '../../source/engine/network/PrecacheMessage.ts';
import * as Protocol from '../../source/engine/network/Protocol.ts';
import { ModelPrecacheFlags } from '../../source/shared/ModelPrecacheFlags.ts';

/**
 * @returns A buffer holding a message written by `PrecacheMessage.write`, positioned after its `svc` byte.
 */
function writtenMessage(kind: PrecacheKind, index: number, name: string, flags = ModelPrecacheFlags.none): SzBuffer {
  const message = new SzBuffer(256);

  PrecacheMessage.write(message, kind, index, name, flags);
  message.beginReading();
  assert.equal(message.readByte(), Protocol.svc.precache);

  return message;
}

/**
 * @returns A buffer with a hand-made message body: the index and kind as a little-endian short, then the name.
 */
function rawMessage(code: number, name: string): SzBuffer {
  const message = new SzBuffer(256);

  message.writeUint16(code);
  message.writeString(name);
  message.beginReading();

  return message;
}

void describe('PrecacheMessage', () => {
  void test('a model comes back with its index, name and flags', () => {
    const message = writtenMessage(PrecacheKind.model, 42, 'progs/ogre.mdl', ModelPrecacheFlags.noSidecar | ModelPrecacheFlags.playerColors);

    assert.deepEqual(PrecacheMessage.read(message), {
      kind: PrecacheKind.model,
      index: 42,
      name: 'progs/ogre.mdl',
      flags: ModelPrecacheFlags.noSidecar | ModelPrecacheFlags.playerColors,
    });
    assert.equal(message.readcount, message.cursize);
  });

  void test('a sound has no flags byte, so the next message starts right after its name', () => {
    const message = writtenMessage(PrecacheKind.sound, 255, 'weapons/r_exp3.wav');

    message.writeByte(Protocol.svc.nop);

    assert.deepEqual(PrecacheMessage.read(message), { kind: PrecacheKind.sound, index: 255, name: 'weapons/r_exp3.wav', flags: ModelPrecacheFlags.none });
    assert.equal(message.readByte(), Protocol.svc.nop);
  });

  void test('the kind sits in the top two bits of the index, as in FTE and DarkPlaces', () => {
    const message = writtenMessage(PrecacheKind.sound, 3, 'a.wav');

    // 3 | 0x8000, little-endian.
    assert.equal(message.readByte(), 0x03);
    assert.equal(message.readByte(), 0x80);
  });

  void test('refuses a kind this engine does not know (FTE particles) and an index outside 1 to 255', () => {
    assert.throws(() => PrecacheMessage.read(rawMessage(0x4000 | 1, 'te_explosion')), HostError);
    assert.throws(() => PrecacheMessage.read(rawMessage(0xc000 | 1, 'x')), HostError);
    assert.throws(() => PrecacheMessage.read(rawMessage(PrecacheKind.sound | 0, 'x')), HostError);
    assert.throws(() => PrecacheMessage.read(rawMessage(PrecacheKind.sound | 256, 'x')), HostError);
  });
});

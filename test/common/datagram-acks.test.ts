import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { DatagramAcks } from '../../source/engine/network/DatagramAcks.ts';
import { SzBuffer } from '../../source/engine/network/MSG.ts';
import * as Protocol from '../../source/engine/network/Protocol.ts';

void describe('DatagramAcks', () => {
  void describe('distance', () => {
    void test('counts forwards and backwards across the wrap at 65535', () => {
      assert.equal(DatagramAcks.distance(2, 65534), 4);
      assert.equal(DatagramAcks.distance(65534, 2), -4);
      assert.equal(DatagramAcks.distance(DatagramAcks.advance(65535), 65535), 1);
      assert.equal(DatagramAcks.distance(DatagramAcks.advance(0, -1), 0), -1);
      assert.equal(DatagramAcks.distance(7, 7), 0);
    });
  });

  void describe('isNamed', () => {
    void test('reads the bits from the datagram right before the newest to the 32nd before it, across the wrap', () => {
      // newest 1: bit 0 is sequence 0, bit 1 is 65535, bit 31 is 1 - 32 = 65505
      const ack = { newest: 1, arrived: 0x80000002 };

      assert.equal(DatagramAcks.isNamed(ack, 1), true);
      assert.equal(DatagramAcks.isNamed(ack, 0), false);
      assert.equal(DatagramAcks.isNamed(ack, 65535), true);
      assert.equal(DatagramAcks.isNamed(ack, 65505), true);
    });

    void test('says nothing about one that is newer or older than it reaches', () => {
      const ack = { newest: 100, arrived: 0xffffffff };

      assert.equal(DatagramAcks.isNamed(ack, 101), false);
      assert.equal(DatagramAcks.isNamed(ack, 100 - 33), false);
      assert.equal(DatagramAcks.isNamed(ack, 100 - 32), true);
    });
  });

  void describe('on the wire', () => {
    void test('the header and the acknowledgement read back with every bit set, in the sizes buffers are planned with', () => {
      const message = new SzBuffer(32, 'DatagramAcks');

      DatagramAcks.writeHeader(message, 65535);
      assert.equal(message.cursize, DatagramAcks.HEADER_SIZE);

      DatagramAcks.writeAck(message, { newest: 65535, arrived: 0xffffffff });
      assert.equal(message.cursize, DatagramAcks.HEADER_SIZE + DatagramAcks.ACK_SIZE);

      message.beginReading();
      assert.equal(message.readByte(), Protocol.svc.datagram);
      assert.equal(DatagramAcks.readHeader(message), 65535);
      assert.equal(message.readByte(), Protocol.clc.ack);
      assert.deepEqual(DatagramAcks.readAck(message), { newest: 65535, arrived: 0xffffffff });
      assert.equal(message.readcount, message.cursize);
    });
  });
});

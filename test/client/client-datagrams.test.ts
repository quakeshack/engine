import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import ClientDatagrams from '../../source/engine/client/ClientDatagrams.ts';
import { DatagramAcks, type DatagramAck } from '../../source/engine/network/DatagramAcks.ts';
import { SzBuffer } from '../../source/engine/network/MSG.ts';
import * as Protocol from '../../source/engine/network/Protocol.ts';

/**
 * Reads back the acknowledgements a client writes.
 * @param datagrams The client's record.
 * @returns The acknowledgements, in the order they were written.
 */
function takeAcks(datagrams: ClientDatagrams): DatagramAck[] {
  const message = new SzBuffer(ClientDatagrams.MAX_ACKS_SIZE, 'takeAcks');
  const acks: DatagramAck[] = [];

  datagrams.writeAcks(message);
  message.beginReading();

  while (message.readcount < message.cursize) {
    assert.equal(message.readByte(), Protocol.clc.ack);
    acks.push(DatagramAcks.readAck(message));
  }

  return acks;
}

/**
 * Lists which of some datagrams the acknowledgements name.
 * @param acks The acknowledgements.
 * @param sequences The datagrams.
 * @returns Those that are named.
 */
function namedOf(acks: readonly DatagramAck[], sequences: readonly number[]): number[] {
  return sequences.filter((sequence) => acks.some((ack) => DatagramAcks.isNamed(ack, sequence)));
}

/**
 * Counts up sequences, across the wrap.
 * @param first The first one.
 * @param count How many.
 * @returns The sequences.
 */
function sequencesFrom(first: number, count: number): number[] {
  return Array.from({ length: count }, (_unused, index) => DatagramAcks.advance(first, index));
}

void describe('ClientDatagrams', () => {
  void test('writes nothing before the first datagram, and nothing twice', () => {
    const datagrams = new ClientDatagrams();

    datagrams.restart(0);
    assert.deepEqual(takeAcks(datagrams), []);

    datagrams.take(0);
    assert.equal(takeAcks(datagrams).length, 1);
    assert.deepEqual(takeAcks(datagrams), []);
  });

  void test('names what arrived and leaves out what did not, across the wrap', () => {
    const datagrams = new ClientDatagrams();

    datagrams.restart(65533);

    for (const sequence of [65533, 65535, 0, 3]) {
      datagrams.take(sequence);
    }

    const acks = takeAcks(datagrams);

    assert.equal(acks.at(-1)!.newest, 3);
    assert.deepEqual(namedOf(acks, sequencesFrom(65532, 8)), [65533, 65535, 0, 3]);
  });

  void test('names a datagram again in the acknowledgements after it, so that one of them may be lost', () => {
    const datagrams = new ClientDatagrams();

    datagrams.restart(0);
    datagrams.take(0);
    takeAcks(datagrams); // lost
    datagrams.take(1);

    assert.deepEqual(namedOf(takeAcks(datagrams), [0, 1]), [0, 1]);
  });

  void test('never names a late datagram: the server has taken it as lost', () => {
    const datagrams = new ClientDatagrams();

    datagrams.restart(0);
    datagrams.take(0);
    datagrams.take(2);
    datagrams.take(1);
    assert.deepEqual(namedOf(takeAcks(datagrams), [0, 1, 2]), [0, 2]);

    datagrams.take(1);
    assert.deepEqual(takeAcks(datagrams), [], 'a late one alone is no reason to write');
  });

  void test('keeps the oldest bit apart from the newest when exactly 32 datagrams are missing or were taken', () => {
    // A shift by 32 is a shift by 0 in JavaScript: the bits of the old window would stay where they were.
    const datagrams = new ClientDatagrams();

    datagrams.restart(0);
    datagrams.take(0);
    datagrams.take(1);
    takeAcks(datagrams);
    datagrams.take(33);

    assert.deepEqual(takeAcks(datagrams), [{ newest: 33, arrived: 0x80000000 }]);
  });

  void test('names all of the datagrams one frame took, more than fit into one acknowledgement', () => {
    const datagrams = new ClientDatagrams();
    const sequences = sequencesFrom(65500, Protocol.update_backup);

    datagrams.restart(65500);

    for (const sequence of sequences) {
      datagrams.take(sequence);
    }

    assert.deepEqual(namedOf(takeAcks(datagrams), sequences), sequences);
  });

  void test('names what the server still remembers after a long time in the background, within the planned size', () => {
    const datagrams = new ClientDatagrams();
    const sequences = sequencesFrom(0, 5000);

    datagrams.restart(0);

    // Every third one is missing, so an acknowledgement ends at any position in the pattern.
    const taken = sequences.filter((sequence) => sequence % 3 !== 1);

    for (const sequence of taken) {
      datagrams.take(sequence);
    }

    const remembered = sequences.slice(-Protocol.update_backup);

    // takeAcks reads from a buffer of MAX_ACKS_SIZE bytes, which throws when more is written.
    assert.deepEqual(namedOf(takeAcks(datagrams), remembered), remembered.filter((sequence) => taken.includes(sequence)));
  });

  void test('starts over with a new map: what came before it is neither named nor still waiting', () => {
    const datagrams = new ClientDatagrams();

    datagrams.restart(0);
    datagrams.take(0);
    datagrams.take(1);
    datagrams.restart(5);
    assert.deepEqual(takeAcks(datagrams), []);

    datagrams.take(4); // of the last map, overtaken by the reliable serverdata
    assert.deepEqual(takeAcks(datagrams), []);

    datagrams.take(5);
    assert.deepEqual(takeAcks(datagrams), [{ newest: 5, arrived: 0 }]);
  });
});

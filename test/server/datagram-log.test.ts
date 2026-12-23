import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import * as Protocol from '../../source/engine/network/Protocol.ts';
import { DatagramLog } from '../../source/engine/server/DatagramLog.ts';
import { assertNear } from '../support/assertions.ts';

/**
 * Notes a number of datagrams as sent.
 * @param log The log.
 * @param count How many.
 * @param now Wall-clock seconds.
 */
function recordMany(log: DatagramLog, count: number, now = 0.0): void {
  for (let index = 0; index < count; index++) {
    log.record(now);
  }
}

void describe('DatagramLog', () => {
  void test('has neither ping nor loss before anything was acknowledged', () => {
    const log = new DatagramLog();

    log.record(1.0);

    assert.equal(log.ping, 0);
    assert.equal(log.loss, 0);
  });

  void test('takes what an acknowledgement leaves out as lost, and what is newer as still open', () => {
    const log = new DatagramLog();

    recordMany(log, 5);
    log.acknowledge({ newest: 3, arrived: 0b101 }, 0.0); // 3, 2 and 0 arrived, 1 did not, 4 is still under way

    assertNear(log.loss, 1 / 4);

    log.acknowledge({ newest: 4, arrived: 0b1101 }, 0.0);
    assertNear(log.loss, 1 / 5);
  });

  void test('settles a datagram once, whatever an older or repeated acknowledgement says', () => {
    const log = new DatagramLog();

    recordMany(log, 4);
    log.acknowledge({ newest: 3, arrived: 0b011 }, 0.0); // 0 is lost
    log.acknowledge({ newest: 0, arrived: 0 }, 9.0);
    log.acknowledge({ newest: 3, arrived: 0b111 }, 9.0);

    assertNear(log.loss, 1 / 4);
    assertNear(log.ping, 0.0);
  });

  void test('ignores an acknowledgement of a datagram that was never sent', () => {
    const log = new DatagramLog();

    recordMany(log, 3);
    log.acknowledge({ newest: 3, arrived: 0 }, 1.0);

    assert.equal(log.loss, 0);
    assert.equal(log.ping, 0);
  });

  void test('counts a datagram as lost once its place is needed again', () => {
    const log = new DatagramLog();

    recordMany(log, Protocol.update_backup);
    assert.equal(log.loss, 0);

    log.record(0.0);
    assert.equal(log.loss, 1);
  });

  void test('goes on across the wrap at 65535', () => {
    const log = new DatagramLog();

    for (let index = 0; index < 65535; index++) {
      log.record(0.0);
      log.acknowledge({ newest: index, arrived: 0xffffffff }, 0.0);
    }

    assert.equal(log.nextSequence, 65535);
    recordMany(log, 3, 5.0); // 65535, 0, 1
    assert.equal(log.nextSequence, 2);

    log.acknowledge({ newest: 1, arrived: 0b10 }, 5.0); // 65535 arrived, 0 did not
    assertNear(log.loss, 1 / 64);
  });

  void test('takes the ping from the newest datagram of an acknowledgement, the others waited for it', () => {
    const log = new DatagramLog();

    log.record(1.0);
    log.record(2.0);
    log.acknowledge({ newest: 1, arrived: 1 }, 2.125);

    assertNear(log.ping, 0.125);
  });

  void test('averages the ping over the last 16 round trips', () => {
    const log = new DatagramLog();

    const roundTrip = (seconds: number): void => {
      const sequence = log.nextSequence;

      log.record(10.0);
      log.acknowledge({ newest: sequence, arrived: 0xffffffff }, 10.0 + seconds);
    };

    roundTrip(0.25);
    roundTrip(0.75);
    assertNear(log.ping, 0.5); // over the two there are, not diluted by missing ones

    for (let index = 0; index < 16; index++) {
      roundTrip(0.125);
    }

    assertNear(log.ping, 0.125);
  });

  void test('forgets what is under way on a map change, but keeps the ping, the loss and the count', () => {
    const log = new DatagramLog();

    recordMany(log, 2, 1.0);
    log.acknowledge({ newest: 1, arrived: 0 }, 1.5);
    recordMany(log, 2, 2.0);
    log.forgetOutstanding();
    log.acknowledge({ newest: 3, arrived: 0 }, 9.0);

    assertNear(log.ping, 0.5);
    assertNear(log.loss, 1 / 2);
    assert.equal(log.nextSequence, 4);
  });

  void test('starts the next client of a slot without the ping and loss of the last one, on a new sequence', () => {
    const log = new DatagramLog();

    recordMany(log, 2, 1.0);
    log.acknowledge({ newest: 1, arrived: 0 }, 1.5);
    log.clear();

    assert.equal(log.ping, 0);
    assert.equal(log.loss, 0);
    assert.equal(log.nextSequence, 2);
  });
});

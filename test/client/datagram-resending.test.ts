import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { clientRuntimeState } from '../../source/engine/client/ClientState.ts';
import * as Protocol from '../../source/engine/network/Protocol.ts';
import { effect } from '../../source/shared/Defs.ts';
import type { ServerEntity } from '../../source/shared/ServerEntity.ts';
import { type LossyChannel, withLossyChannel } from '../support/lossyChannel.ts';

/** What the client is expected to hold of an entity it is not shown. */
const GONE = { classname: '', model: 0, frame: 0, colormap: 0, skin: 0, effects: 0, alpha: 1, solid: 0, origin: [0, 0, 0], angles: [0, 0, 0], velocity: [0, 0, 0], mins: [0, 0, 0], maxs: [0, 0, 0], sequence: -1, animtime: 0, framerate: 1, extended: {} };

/**
 * Reads a game field of a server entity.
 * @param entity The entity.
 * @param field The field.
 * @returns Its value.
 */
function gameFieldOf(entity: ServerEntity, field: string): number {
  return (entity as ServerEntity & Record<string, number>)[field];
}

/**
 * Sets a game field of a server entity.
 * @param entity The entity.
 * @param field The field.
 * @param value Its new value.
 */
function setGameField(entity: ServerEntity, field: string, value: number): void {
  (entity as ServerEntity & Record<string, number>)[field] = value;
}

/**
 * Takes what the server has of an entity, in the form of {@link clientViewOf}.
 * @param channel The channel.
 * @param edictNumber The entity.
 * @returns Its state, or that of an entity that is gone when the player does not see it.
 */
function serverViewOf(channel: LossyChannel, edictNumber: number): typeof GONE {
  if (!channel.isVisible(edictNumber)) {
    return GONE;
  }

  const entity = channel.server.server.edicts[edictNumber].entity!;
  const { fields } = channel.server.server.clientEntityFields[entity.classname];

  return {
    classname: entity.classname,
    model: entity.modelindex,
    frame: entity.frame,
    colormap: entity.colormap as number,
    skin: entity.skin,
    effects: entity.effects,
    alpha: Math.floor(entity.alpha * 255) / 255,
    solid: entity.solid,
    origin: [...entity.origin],
    angles: [...entity.angles],
    velocity: [...entity.velocity],
    mins: [...entity.mins],
    maxs: [...entity.maxs],
    sequence: entity.sequence!,
    animtime: entity.animtime!,
    framerate: entity.framerate!,
    extended: Object.fromEntries(fields.map((field) => [field, gameFieldOf(entity, field)])),
  };
}

/**
 * Takes what the client holds of an entity.
 * @param edictNumber The entity.
 * @returns Its state. The angles are rounded: whole degrees do not survive the wire exactly.
 */
function clientViewOf(edictNumber: number): typeof GONE {
  const entity = clientRuntimeState.clientEntities.getEntity(edictNumber);

  return {
    classname: entity.classname ?? '',
    model: entity.modelindex,
    frame: entity.frame,
    colormap: entity.colormap,
    skin: entity.skinnum,
    effects: entity.effects,
    alpha: entity.alpha,
    solid: entity.solid,
    origin: [...entity.msg_origins[0]],
    angles: Array.from(entity.msg_angles[0], (angle) => Math.round(angle)),
    velocity: [...entity.msg_velocity[0]],
    mins: [...entity.mins],
    maxs: [...entity.maxs],
    sequence: entity.sequence,
    animtime: entity.animtime,
    framerate: entity.framerate,
    extended: { ...entity.extended },
  };
}

/**
 * Builds a random number generator that gives the same numbers in every run (mulberry32).
 * @param seed Where it starts.
 * @returns A function that returns the next whole number below its argument.
 */
function createRandom(seed: number): (limit: number) => number {
  let state = seed;

  return (limit: number): number => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;

    return Math.floor((((value ^ (value >>> 14)) >>> 0) / 4294967296) * limit);
  };
}

void describe('an entity over a connection that loses and reorders', () => {
  // The four rows of the table in plans/entity-delta-acks.md: it moves from 0 to 50 to 100 and then stands still.
  for (const [name, delivered] of [
    ['in order', [0, 1, 2, 3]],
    ['one overtaken', [0, 2, 1, 3]],
    ['one late', [0, 2, 3, 1]],
    ['the last move lost', [0, 1, 3]],
  ] as const) {
    void test(`ends where it stopped: ${name}`, () => {
      withLossyChannel((channel) => {
        for (const x of [0, 50, 100, 100]) {
          channel.serverEntity.origin[0] = x;
          channel.send();
        }

        channel.deliver(...delivered);

        assert.equal(clientRuntimeState.clientMessages.mtime[0], Math.fround(channel.server.server.time), 'the time does not go backwards');

        // A round trip and one more datagram.
        channel.deliverAcks(channel.writeAcks());
        channel.deliver(channel.send());

        assert.equal(channel.clientEntity.msg_origins[0][0], 100);
      });
    });
  }

  void test('is sent nothing twice when nothing is lost', () => {
    withLossyChannel((channel) => {
      channel.exchange();
      const idle = channel.sizeOf(channel.send());

      channel.serverEntity.frame = 3;
      const changed = channel.send();
      const after = channel.send();

      assert.ok(channel.sizeOf(changed) > idle);
      assert.equal(channel.sizeOf(after), idle);

      channel.deliver(1, changed, after);
      channel.deliverAcks(channel.writeAcks());
      assert.equal(channel.sizeOf(channel.send()), idle);
    });
  });

  void test('is sent the value of now, not the one that was lost', () => {
    withLossyChannel((channel) => {
      channel.exchange();
      channel.serverEntity.skin = 1;
      channel.send(); // lost
      channel.exchange();
      channel.serverEntity.skin = 2;
      channel.exchange();

      assert.equal(channel.clientEntity.skinnum, 2);
    });
  });

  void test('is sent again until it arrives, also when the repetition is lost', () => {
    withLossyChannel((channel) => {
      channel.exchange();
      channel.serverEntity.skin = 1;

      for (let round = 0; round < 3; round++) {
        channel.send(); // lost: the change, then each repetition
        channel.serverEntity.frame++;
        channel.setVisible(true);
        channel.deliver(channel.send());

        if (round < 2) {
          assert.equal(channel.clientEntity.skinnum, 0);
        }

        channel.deliverAcks(channel.writeAcks());
      }

      channel.exchange();
      assert.equal(channel.clientEntity.skinnum, 1);
    });
  });

  void test('is gone when its removal was lost', () => {
    withLossyChannel((channel) => {
      channel.exchange();
      channel.setVisible(false);
      channel.send(); // lost
      channel.exchange();
      assert.equal(channel.clientEntity.classname, 'test', 'still there');

      channel.exchange();
      assert.deepEqual(clientViewOf(2), GONE);
    });
  });

  void test('comes back without anything of before when its removal was lost', () => {
    withLossyChannel((channel) => {
      channel.serverEntity.skin = 2;
      channel.serverEntity.effects = 8;
      channel.exchange();
      channel.setVisible(false);
      channel.send(); // lost
      channel.setVisible(true);
      channel.serverEntity.skin = 0;
      channel.serverEntity.effects = 0;
      channel.exchange();

      // Both are defaults: only an entity that starts over empty loses them.
      assert.equal(channel.clientEntity.skinnum, 0);
      assert.equal(channel.clientEntity.effects, 0);
    });
  });

  void test('is complete after its first update was lost, and what comes before that is read rightly', () => {
    withLossyChannel((channel) => {
      setGameField(channel.serverEntity, 'items', 5);
      channel.send(); // lost: the client does not know the class, and with it neither the game fields nor their width
      setGameField(channel.serverEntity, 'money', 800);
      channel.server.server.edicts[3].entity!.frame = 7;
      channel.deliver(channel.send());

      assert.equal(clientRuntimeState.clientEntities.getEntity(3).frame, 7, 'the update behind the game fields');

      channel.deliverAcks(channel.writeAcks());
      channel.exchange();

      assert.equal(channel.clientEntity.classname, 'test');
      assert.deepEqual(channel.clientEntity.extended, { items: 5, money: 800 });
    }, 2);
  });

  void test('has nothing of the entity that had its number before', () => {
    withLossyChannel((channel) => {
      setGameField(channel.serverEntity, 'items', 5);
      channel.serverEntity.skin = 2;
      channel.exchange();
      // The slot is freed and used again between two datagrams: no removal is ever sent.
      channel.serverEntity.classname = 'wide';
      channel.serverEntity.skin = 0;
      channel.exchange();

      assert.equal(channel.clientEntity.classname, 'wide');
      assert.equal(channel.clientEntity.skinnum, 0);
      assert.equal(Object.hasOwn(channel.clientEntity.extended, 'items'), false);
    });
  });

  void test('does not get the game fields of another class while it does not know that it is one', () => {
    withLossyChannel((channel) => {
      channel.exchange();
      channel.serverEntity.classname = 'wide';
      channel.send(); // lost
      setGameField(channel.serverEntity, 'wide3', 9);
      channel.exchange();
      assert.deepEqual({ ...channel.clientEntity.extended }, { items: 0, money: 0 });

      channel.exchange();
      assert.equal(channel.clientEntity.extended.wide3, 9);
    });
  });

  void test('carries the last of 16 game fields, whose bit is the sign of the short', () => {
    withLossyChannel((channel) => {
      channel.serverEntity.classname = 'wide';
      channel.exchange();
      setGameField(channel.serverEntity, 'wide15', 9);
      channel.exchange();

      assert.equal(channel.clientEntity.extended.wide15, 9);
    });
  });

  void test('does not flash again when its muzzle flash was lost, and stops when the end of one was', () => {
    withLossyChannel((channel) => {
      channel.exchange();
      channel.serverEntity.effects = effect.EF_MUZZLEFLASH;
      channel.send(); // lost
      channel.serverEntity.effects = 0; // the server clears it after every datagram
      channel.exchange();
      channel.exchange();
      assert.equal(channel.clientEntity.muzzleFlashCount, 0);

      channel.serverEntity.effects = effect.EF_MUZZLEFLASH;
      channel.exchange();
      channel.serverEntity.effects = 0;
      channel.send(); // lost
      channel.exchange();
      channel.exchange();
      assert.equal(channel.clientEntity.muzzleFlashCount, 1);
      assert.equal(channel.clientEntity.effects, 0);
    });
  });

  void test('keeps the start time the game set when only its sequence is sent again', () => {
    withLossyChannel((channel) => {
      channel.serverEntity.sequence = 1;
      channel.serverEntity.animtime = 10;
      channel.exchange();
      channel.serverEntity.sequence = 2;
      channel.send(); // lost
      channel.serverEntity.animtime = 20;
      channel.exchange();
      channel.exchange(); // the client stamps its own start time when it takes the sequence

      assert.equal(channel.clientEntity.sequence, 2);
      assert.equal(channel.clientEntity.animtime, 20);
    });
  });

  void test('of the last map does not get into the new one', () => {
    withLossyChannel((channel) => {
      channel.serverEntity.skin = 2;
      const late = channel.send();
      channel.restartClient();
      channel.deliver(late);

      assert.equal(channel.clientEntity.classname, null);
      assert.equal(channel.clientEntity.skinnum, 0);
    });
  });
});

void describe('a client that acknowledges nothing', () => {
  void test('is sent nothing twice until it is heard again, and then everything it may have missed', () => {
    withLossyChannel((channel) => {
      channel.exchange();
      const idle = channel.sizeOf(channel.send());

      // A page in the background, whose datagrams pile up: the change is long out of the server's memory.
      channel.serverEntity.skin = 1;
      channel.send(); // lost
      const first = channel.send(2 * Protocol.update_backup);
      const last = first + 2 * Protocol.update_backup - 1;

      // The ping of the players is in one datagram a second.
      const sizes = Array.from({ length: 2 * Protocol.update_backup }, (_unused, index) => channel.sizeOf(first + index));
      assert.equal(sizes.filter((size) => size > idle).length, 6);
      assert.equal(channel.sizeOf(last), idle);

      channel.deliver(last);
      assert.equal(channel.clientEntity.skinnum, 0);
      channel.deliverAcks(channel.writeAcks());
      channel.exchange();
      assert.equal(channel.clientEntity.skinnum, 1);
      assert.equal(channel.sizeOf(channel.send()), idle);
    });
  });
});

void describe('the player over a connection that loses', () => {
  void test('gets a clientdata field again that was lost', () => {
    withLossyChannel((channel) => {
      channel.exchange();
      channel.player.health = 25;
      channel.send(); // lost
      channel.exchange();
      assert.equal(clientRuntimeState.gameAPI!.clientdata!.health, 100);

      channel.exchange();
      assert.equal(clientRuntimeState.gameAPI!.clientdata!.health, 25);
    });
  });

  void test('is turned by the next datagram that arrives, once', () => {
    withLossyChannel((channel) => {
      channel.exchange();
      channel.player.angles.setTo(0, 90, 0);
      channel.player.fixangle = true;
      channel.send(); // lost
      channel.player.angles.setTo(0, 45, 0); // the client's moves still turn the player
      channel.deliver(channel.send());
      assert.equal(clientRuntimeState.viewangles[1], 90);

      // The player looks elsewhere while the server still repeats the turn.
      clientRuntimeState.viewangles[1] = 10;
      channel.deliver(channel.send());
      assert.equal(clientRuntimeState.viewangles[1], 10);

      const repeating = channel.sizeOf(channel.send());
      channel.deliverAcks(channel.writeAcks());
      channel.exchange(); // the player's own update, lost with the first turn
      assert.equal(channel.sizeOf(channel.send()), repeating - 8, 'an acknowledged turn (8 bytes) is not repeated');
    });
  });

  void test('is turned again by a second turn to the same angles', () => {
    withLossyChannel((channel) => {
      for (let turn = 0; turn < 2; turn++) {
        clientRuntimeState.viewangles[1] = 10;
        channel.player.angles.setTo(0, 90, 0);
        channel.player.fixangle = true;
        channel.exchange();

        assert.equal(clientRuntimeState.viewangles[1], 90);
      }
    });
  });
});

void describe('a long game over a bad connection', () => {
  /** The first and the last entity that is not the player. */
  const FIRST = 2;
  const LAST = 7;

  /**
   * Changes one thing about an entity, or its place in the player's view.
   * @param channel The channel.
   * @param edictNumber The entity.
   * @param random The generator.
   */
  function changeSomething(channel: LossyChannel, edictNumber: number, random: (limit: number) => number): void {
    const entity = channel.server.server.edicts[edictNumber].entity!;

    switch (random(16)) {
      case 0: channel.setVisible(!channel.isVisible(edictNumber), edictNumber); break;
      case 1: entity.origin[random(3)] = random(2000) - 1000; break;
      case 2: entity.angles[random(3)] = random(180); break;
      case 3: entity.velocity[random(3)] = random(600) - 300; break;
      case 4: entity.frame = random(5); break;
      case 5: entity.skin = random(3); break;
      case 6: entity.effects = random(2) * effect.EF_DIMLIGHT; break;
      case 7: entity.colormap = random(3); break;
      case 8: entity.solid = random(4); break;
      case 9: entity.alpha = random(2) === 0 ? 1 : 0.5; break;
      case 10: entity.maxs.setTo(random(3), 8, 8); break;
      case 11: entity.framerate = 1 + random(3); break;
      case 12:
        // The client stamps a new model or sequence itself, so a game that sets the start time sets a new one with them.
        entity.modelindex = 1 + random(3);
        entity.sequence = random(4);
        entity.animtime!++;
        break;
      case 13: entity.classname = random(2) === 0 ? 'test' : 'wide'; break;
      case 14: entity.nextthink = channel.server.server.time + 0.1; break;
      default: {
        const { fields } = channel.server.server.clientEntityFields[entity.classname];
        setGameField(entity, fields[random(fields.length)], random(4000));
        break;
      }
    }
  }

  for (const seed of [1, 2, 3]) {
    void test(`the client holds what the server has whenever it gets quiet (seed ${seed})`, () => {
      withLossyChannel((channel) => {
        const random = createRandom(seed);
        /** What is under way: a datagram or acknowledgements, and the step they arrive at. */
        let underWay: Array<{ readonly at: number; readonly arrive: () => void }> = [];

        /** Sends something over the connection: a fifth is lost, a fifth late. */
        const transmit = (step: number, arrive: () => void): void => {
          const luck = random(5);

          if (luck !== 0) {
            underWay.push({ at: step + 1 + (luck === 1 ? 1 + random(6) : 0), arrive });
          }
        };

        for (let edictNumber = FIRST; edictNumber <= LAST; edictNumber++) {
          Object.assign(channel.server.server.edicts[edictNumber].entity!, { sequence: 0, animtime: 1, framerate: 1 });
        }

        let time = 0;

        for (let step = 0; step < 3000; step++) {
          for (let change = random(4); change > 0; change--) {
            changeSomething(channel, FIRST + random(LAST - FIRST + 1), random);
          }

          if (random(4) === 0) {
            channel.player.health = random(100);
          }

          const datagram = channel.send();
          transmit(step, () => { channel.deliver(datagram); });

          for (const { arrive } of underWay.filter(({ at }) => at <= step)) {
            arrive();
          }

          underWay = underWay.filter(({ at }) => at > step);

          const acks = channel.writeAcks();

          if (acks.length > 0) {
            transmit(step, () => { channel.deliverAcks(acks); });
          }

          assert.ok(clientRuntimeState.clientMessages.mtime[0] >= time, 'the server time never goes back');
          time = clientRuntimeState.clientMessages.mtime[0];

          if (step % 50 !== 49) {
            continue;
          }

          // Nothing changes any more. What is under way comes last, too late to do harm.
          channel.exchange();
          channel.exchange();
          underWay.forEach(({ arrive }) => { arrive(); });
          underWay = [];

          for (let edictNumber = FIRST; edictNumber <= LAST; edictNumber++) {
            assert.deepEqual(clientViewOf(edictNumber), serverViewOf(channel, edictNumber), `entity ${edictNumber} after step ${step}`);
          }

          assert.equal(clientRuntimeState.gameAPI!.clientdata!.health, channel.player.health);
        }
      }, LAST - FIRST + 1);
    });
  }
});

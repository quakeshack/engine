import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { clientRuntimeState } from '../../source/engine/client/ClientState.ts';
import { ServerClient } from '../../source/engine/server/Client.ts';
import { type LossyChannel, withLossyChannel } from '../support/lossyChannel.ts';
import { createRandom } from '../support/pmoveDeterminism.ts';

/** The first two commands of a map, which the client never sends. */
const UNSENT = [{ forwardmove: -1, impulse: 99 }, { forwardmove: -2, impulse: 98 }];

/**
 * Lists the commands the server runs in its next frame, by the forward speed that tells them apart.
 * @param channel The channel.
 * @returns The forward speed of each, in the order they run.
 */
function commandsToRun(channel: LossyChannel): number[] {
  return channel.client.pendingCmds.map((command) => command.forwardmove);
}

/**
 * Lets the client send commands with these forward speeds, one message each.
 * @param channel The channel.
 * @param speeds The forward speeds.
 * @returns The number of each message.
 */
function sendSpeeds(channel: LossyChannel, ...speeds: number[]): number[] {
  return speeds.map((forwardmove) => channel.sendMoves({ forwardmove }));
}

void describe('moves over a connection that loses and reorders', () => {
  for (const [name, delivered, expected] of [
    ['in order', [0, 1, 2, 3], [1, 2, 3, 4]],
    ['one lost', [0, 2, 3], [1, 2, 3, 4]],
    ['two in a row lost', [0, 3], [1, 2, 3, 4]],
    ['one overtaken', [0, 2, 1, 3], [1, 2, 3, 4]],
    ['one that comes twice', [0, 1, 1, 2, 3], [1, 2, 3, 4]],
    ['the first one lost', [1, 2, 3], [1, 2, 3, 4]],
  ] as const) {
    void test(`runs every command once and in order: ${name}`, () => {
      withLossyChannel((channel) => {
        channel.sendMoves(...UNSENT);
        const numbers = sendSpeeds(channel, 1, 2, 3, 4);

        assert.equal(channel.deliverMoves(...delivered.map((index) => numbers[index])), true);
        assert.deepEqual(commandsToRun(channel), expected);
      });
    });
  }

  void test('a third loss in a row costs one command, and what follows runs', () => {
    withLossyChannel((channel) => {
      channel.sendMoves(...UNSENT);
      const numbers = sendSpeeds(channel, 1, 2, 3, 4, 5, 6);

      channel.deliverMoves(numbers[0], numbers[4], numbers[5]);
      assert.deepEqual(commandsToRun(channel), [1, 3, 4, 5, 6]);
    });
  });

  void test('a late message sets nothing back: not the acknowledged command, the view or the buttons', () => {
    withLossyChannel((channel) => {
      const { cmd } = clientRuntimeState;

      channel.sendMoves(...UNSENT);
      cmd.angles.setTo(0, 45, 0);
      const late = channel.sendMoves({ forwardmove: 1 });
      cmd.angles.setTo(0, 90, 0);
      const newest = channel.sendMoves({ forwardmove: 2 });

      channel.deliverMoves(newest, late);

      assert.deepEqual([...channel.player.v_angle!], [0, 90, 0]);
      assert.equal(channel.client.lastMoveSequence, clientRuntimeState.moveSequence);
      assert.equal(channel.client.cmd.forwardmove, 2);
    });
  });

  void test('the impulse of a lost message arrives with the next one, once', () => {
    withLossyChannel((channel) => {
      channel.sendMoves(...UNSENT);
      channel.sendMoves({ impulse: 7 });
      channel.deliverMoves(channel.sendMoves({}));
      assert.equal(channel.player.impulse, 7);

      // The game takes it; the message after repeats the command, which must not select the weapon again.
      channel.player.impulse = 0;
      channel.deliverMoves(channel.sendMoves({}));
      assert.equal(channel.player.impulse, 0);
    });
  });

  void test('the first two commands of a map are not repeated by the ones after them', () => {
    withLossyChannel((channel) => {
      assert.equal(channel.sendMoves(...UNSENT), -1);
      channel.deliverMoves(...sendSpeeds(channel, 1, 2, 3));

      assert.deepEqual(commandsToRun(channel), [1, 2, 3]);
      assert.equal(channel.player.impulse ?? 0, 0);
    });
  });

  void test('a move of the last map does not keep the player of the new one from moving', () => {
    withLossyChannel((channel) => {
      channel.sendMoves(...UNSENT);
      const lastOfTheMap = sendSpeeds(channel, ...Array.from({ length: 100 }, () => 5)).at(-1)!;

      // What `ServerClient.changelevel` and the new `serverdata` do; the move is still in the server's queue.
      channel.client.lastMoveSequence = 0;
      channel.client.state = ServerClient.STATE.CONNECTED;
      channel.deliverMoves(lastOfTheMap);

      channel.client.state = ServerClient.STATE.SPAWNED;
      channel.restartClient();
      channel.sendMoves(...UNSENT);
      channel.deliverMoves(...sendSpeeds(channel, 1, 2));

      assert.deepEqual(commandsToRun(channel), [1, 2]);
    });
  });

  for (const seed of [1, 2, 3]) {
    void test(`2000 random commands, a fifth of the messages lost and a fifth late: none twice, in order, only a third loss in a row is felt (seed ${seed})`, () => {
      withLossyChannel((channel) => {
        const random = createRandom(seed);
        const waiting: Array<{ due: number; number: number }> = [];
        /** The newest command each command could still arrive with. */
        const expected: number[] = [];
        let newestDelivered = 0;

        const deliver = (command: number, number: number): void => {
          channel.deliverMoves(number);

          for (let repeated = Math.max(1, command - 2); repeated <= command; repeated++) {
            if (repeated > newestDelivered) {
              expected.push(repeated);
            }
          }

          newestDelivered = Math.max(newestDelivered, command);
        };

        channel.sendMoves(...UNSENT);

        for (let command = 1; command <= 2000; command++) {
          const number = channel.sendMoves({ forwardmove: command });
          const fate = Math.floor(random() * 5);

          if (fate === 1) {
            waiting.push({ due: command + 1 + Math.floor(random() * 20), number });
          } else if (fate !== 0) {
            deliver(command, number);
          }

          for (const late of waiting.filter(({ due }) => due === command)) {
            deliver(late.number + 1, late.number);
          }
        }

        const run = commandsToRun(channel);

        assert.deepEqual(run, expected);
        assert.deepEqual(run, [...new Set(run)].sort((left, right) => left - right));
        // Two of five messages do not come in time, so three in a row fail for about 6 % of the commands, not for 40 %.
        assert.ok(run.length > 1800, `${run.length} of 2000 ran`);
        assert.equal(channel.client.lastMoveSequence, (newestDelivered + 2) & 0xff);
      });
    });
  }

  void test('a message stays small: what a command shares with the one before it is not sent', () => {
    withLossyChannel((channel) => {
      channel.sendMoves(...UNSENT);
      const { cmd } = clientRuntimeState;
      let largest = 0;

      for (let frame = 0; frame < 10; frame++) {
        cmd.angles.setTo(frame, 2 * frame, 0);
        largest = Math.max(largest, channel.sizeOfMove(channel.sendMoves({ forwardmove: 400 })));
      }

      assert.ok(largest <= 23, `${largest} bytes`);
    });
  });
});

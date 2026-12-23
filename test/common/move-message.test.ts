import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { MoveMessage } from '../../source/engine/network/MoveMessage.ts';
import { SzBuffer } from '../../source/engine/network/MSG.ts';
import * as Protocol from '../../source/engine/network/Protocol.ts';

/**
 * Builds a command that differs from another number's in every field. The angles survive the wire exactly.
 * @param number Which command.
 * @returns The command.
 */
function commandOf(number: number): Protocol.UserCmd {
  const command = new Protocol.UserCmd();

  command.msec = 255 - number;
  command.forwardmove = -400 + number;
  command.sidemove = 350 - number;
  command.upmove = -200 - number;
  command.angles.setTo(-45 * number, 45 * number, 90 * number);
  command.buttons = number;
  command.impulse = 200 + number;

  return command;
}

/**
 * Writes a move and gets it ready to be read.
 * @param sequence The sequence of the newest command.
 * @param commands The commands.
 * @returns The message, positioned after the `clc` byte.
 */
function written(sequence: number, commands: readonly Protocol.UserCmd[]): SzBuffer {
  const message = new SzBuffer(MoveMessage.MAX_SIZE);

  MoveMessage.write(message, { sequence, commands });
  message.beginReading();
  assert.equal(message.readByte(), Protocol.clc.move);

  return message;
}

void describe('MoveMessage', () => {
  for (const count of [1, 2, 3]) {
    void test(`brings ${count} command(s) back as they were sent, within MAX_SIZE and with nothing left over`, () => {
      const commands = Array.from({ length: count }, (_unused, index) => commandOf(index + 1));
      const message = written(250, commands);

      assert.deepEqual(MoveMessage.read(message), { sequence: 250, commands });
      assert.equal(message.readcount, message.cursize);
    });
  }

  void test('takes a field back to 0 when the next command no longer has it', () => {
    const commands = [commandOf(1), new Protocol.UserCmd()];

    assert.deepEqual(MoveMessage.read(written(2, commands))!.commands, commands);
  });

  void test('refuses a number of commands no client sends, and a message that is cut off', () => {
    for (const count of [0, MoveMessage.MAX_COMMANDS + 1, 255]) {
      const message = written(1, [commandOf(1)]);

      new Uint8Array(message.data)[2] = count;
      assert.equal(MoveMessage.read(message), null, `${count} commands`);
    }

    const cutOff = written(3, [commandOf(1), commandOf(2), commandOf(3)]);

    cutOff.cursize -= 1;
    assert.equal(MoveMessage.read(cutOff), null);
  });

  void test('compares sequences across the wrap', () => {
    assert.equal(MoveMessage.advance(255), 0);
    assert.equal(MoveMessage.advance(1, -2), 255);
    assert.equal(MoveMessage.distance(1, 254), 3);
    assert.equal(MoveMessage.distance(254, 1), -3);
    assert.equal(MoveMessage.distance(7, 7), 0);
    assert.equal(MoveMessage.distance(127, 0), 127);
    assert.equal(MoveMessage.distance(128, 0), -128);
  });
});

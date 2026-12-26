import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { SzBuffer } from '../../source/engine/network/MSG.ts';
import { MoveMessage } from '../../source/engine/network/MoveMessage.ts';
import * as Protocol from '../../source/engine/network/Protocol.ts';
import { ServerClient } from '../../source/engine/server/Client.ts';

import type Server from '../../source/engine/server/Server.ts';
import type { ServerDependencies } from '../../source/engine/server/ServerDependencies.ts';
import { createMockEdict, createMockEntity, createTestServer, type MockEntity } from '../support/fixtures.ts';

/**
 * @param options Test options.
 * @returns The test context.
 */
function createReadClientMoveContext({ paused }: { paused: boolean }): { sv: Server; client: ServerClient; entity: MockEntity; message: SzBuffer } {
  const entity = createMockEntity();
  const worldEdict = createMockEdict(createMockEntity());
  const playerEdict = createMockEdict(entity, 1);

  const message = new SzBuffer(256, 'ReadClientMove');
  // Only the message is read; the rest of the network layer is not used by ReadClientMove.
  const sv = createTestServer({ net: { message } as unknown as ServerDependencies['net'] });

  sv.server.paused = paused;
  sv.server.edicts = [worldEdict, playerEdict];

  const client = new ServerClient(0, sv);
  client.state = ServerClient.STATE.SPAWNED;

  return { sv, client, entity, message };
}

/**
 * Puts a `clc.move` into a message, ready to be read as `ReadClientMove` gets it: after its `clc` byte.
 * @param message The message.
 */
function writeMove(message: SzBuffer): void {
  const command = new Protocol.UserCmd();

  command.msec = 40;
  command.angles.setTo(45, 90, -45);
  command.buttons = Protocol.button.attack | Protocol.button.jump;
  command.impulse = 7;

  message.clear();
  MoveMessage.write(message, { sequence: 9, commands: [command] });
  message.beginReading();
  message.readByte();
}

void describe('SV.ReadClientMove', () => {
  void test('queues movement commands while the server is running', () => {
    const context = createReadClientMoveContext({ paused: false });

    writeMove(context.message);
    assert.equal(context.sv.ReadClientMove(context.client), true);

    assert.equal(context.client.pendingCmds.length, 1);
    assert.equal(context.client.cmd.msec, 40);
    assert.equal(context.client.lastMoveSequence, 9);
    assert.equal(context.entity.button0, true);
    assert.equal(context.entity.button1, false);
    assert.equal(context.entity.button2, true);
    assert.equal(context.entity.impulse, 7);
    assert.deepEqual([...context.entity.v_angle!], [45, 90, -45]);
  });

  void test('does not enqueue paused movement backlog', () => {
    const context = createReadClientMoveContext({ paused: true });

    writeMove(context.message);
    assert.equal(context.sv.ReadClientMove(context.client), true);

    assert.equal(context.client.pendingCmds.length, 0);
    assert.equal(context.client.cmd.msec, 40);
    assert.equal(context.client.lastMoveSequence, 9);
    assert.equal(context.entity.button0, true);
    assert.equal(context.entity.button1, false);
    assert.equal(context.entity.button2, true);
    assert.equal(context.entity.impulse, 7);
    assert.deepEqual([...context.entity.v_angle!], [45, 90, -45]);
  });

  void test('takes no command of a client that has not spawned, the last map\'s would make the new ones look old', () => {
    const { sv, client, entity, message } = createReadClientMoveContext({ paused: false });

    client.state = ServerClient.STATE.CONNECTED;
    writeMove(message);

    assert.equal(sv.ReadClientMove(client), true);
    assert.equal(message.readcount, message.cursize, 'the move is read, whatever follows it is still understood');
    assert.equal(client.pendingCmds.length, 0);
    assert.equal(client.lastMoveSequence, 0);
    assert.notEqual(entity.impulse, 7);
  });

  void test('refuses a move that is cut off, and takes nothing of it', () => {
    const { sv, client, message } = createReadClientMoveContext({ paused: false });

    writeMove(message);
    message.cursize -= 1;

    assert.equal(sv.ReadClientMove(client), false);
    assert.equal(client.pendingCmds.length, 0);
  });
});

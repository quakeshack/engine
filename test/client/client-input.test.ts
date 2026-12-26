import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import ClientInput, { kbutton, kbuttons } from '../../source/engine/client/ClientInput.ts';
import ClientDatagrams from '../../source/engine/client/ClientDatagrams.ts';
import { DatagramAcks } from '../../source/engine/network/DatagramAcks.ts';
import type { SzBuffer } from '../../source/engine/network/MSG.ts';
import * as Protocol from '../../source/engine/network/Protocol.ts';
import '../support/consoleBridge.ts';
import { clientRuntimeState } from '../../source/engine/client/ClientState.ts';
import { withEngineMocks } from '../support/withEngineMocks.ts';

/**
 * Installs the client state, console and host that reading the input commands needs, for the duration of a callback.
 * @param callback The test callback.
 */
function withMockClientInputRegistry(callback: () => void): void {
  withEngineMocks({
    CL: {
      cls: { signon: 4 },
      state: {
        cmd: {
          sidemove: 0,
          upmove: 0,
          forwardmove: 0,
          impulse: 0,
          angles: { set() {} },
          msec: 0,
        },
        viewangles: [0, 0, 0],
        time: 0,
      },
      anglespeedkey: { value: 1 },
      backspeed: { value: 200 },
      forwardspeed: { value: 200 },
      movespeedkey: { value: 1 },
      pitchspeed: { value: 1 },
      sidespeed: { value: 200 },
      upspeed: { value: 200 },
      yawspeed: { value: 1 },
    },
    Con: { Print() {}, DPrint() {} },
    Host: { frametime: 0.1 },
    NET: { SendUnreliableMessage() { return 0; } },
    V: { startPitchDrift() {} },
  }, callback);
}

void describe('ClientInput', () => {
  void test('maps the jump key to a positive upmove for pmove', () => {
    withMockClientInputRegistry(() => {
      for (let index = 0; index < kbuttons.length; index++) {
        kbuttons[index] = { down: [0, 0], state: 0 };
      }

      kbuttons[kbutton.jump].state = 3;

      ClientInput.BaseMove();

      assert.equal(clientRuntimeState.cmd.upmove, 20);
    });
  });

  void describe('SendMove', () => {
    /**
     * Sends the moves of some frames, a datagram of the server having arrived before the first.
     * @param frames How many frames.
     * @returns The commands of each message that was sent, in order.
     */
    function sendMoves(frames: number): number[][] {
      const datagrams = new ClientDatagrams();
      const sent: number[][] = [];

      datagrams.restart(7);
      datagrams.take(7);

      withEngineMocks({
        CL: {
          cls: { signon: 4 },
          state: { movemessages: 0 },
          connection: { datagrams },
        },
        Host: { frametime: 0.016 },
        NET: {
          SendUnreliableMessage(_socket: null, message: SzBuffer) {
            const commands: number[] = [];

            message.beginReading();
            const first: Protocol.clc = message.readByte();
            commands.push(first);

            if (first === Protocol.clc.ack) {
              assert.equal(DatagramAcks.readAck(message).newest, 7);
              commands.push(message.readByte());
            }

            sent.push(commands);

            return 1;
          },
        },
      }, () => {
        for (let frame = 0; frame < frames; frame++) {
          ClientInput.SendMove();
        }
      });

      return sent;
    }

    void test('acknowledges the datagrams in front of the first move that is sent, and only once', () => {
      // The first two moves of a connection are not sent: the acknowledgement has to wait for the third.
      assert.deepEqual(sendMoves(4), [[Protocol.clc.ack, Protocol.clc.move], [Protocol.clc.move]]);
    });
  });
});

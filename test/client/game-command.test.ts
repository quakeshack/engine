import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { clientStaticState } from '../../source/engine/client/ClientState.ts';
import Cmd, { ConsoleCommand } from '../../source/engine/common/Cmd.ts';
import { clientConnectionState } from '../../source/engine/common/Def.ts';
import { SzBuffer } from '../../source/engine/network/MSG.ts';
import { ServerClient } from '../../source/engine/server/Client.ts';
import { createClientEngineApi } from '../support/clientEngineApi.ts';
import { type LossyChannel, withLossyChannel } from '../support/lossyChannel.ts';

/** What the game was asked: the number of the player's edict, the name and the arguments. */
type GameCommand = [number, string, readonly string[]];

/** The commands of a test, from the client's engine API to the game of the server. */
interface CommandChannel {
  readonly channel: LossyChannel;
  /** What reached the game, in order. */
  readonly received: GameCommand[];
  /** What the server printed. */
  readonly prints: string[];
  /** Calls the client's API and hands the server whatever it wrote. */
  readonly send: (name: string, ...args: Array<string | number>) => void;
}

/**
 * Runs a test with a client that sends commands and a server whose game knows all but one named `unknown`.
 * @param callback The test body.
 */
function withCommandChannel(callback: (commands: CommandChannel) => void): void {
  withLossyChannel((channel) => {
    const received: GameCommand[] = [];
    const prints: string[] = [];
    const message = new SzBuffer(1024, 'game-command.test');
    const engineApi = createClientEngineApi();

    Object.assign(clientStaticState, { message });
    Object.assign(channel.server.con, { Print: (text: string) => { prints.push(text); } });
    Object.assign(channel.server.server, {
      gameAPI: {
        time: 0,
        ClientCommand: (edict: { num: number }, name: string, args: readonly string[]) => {
          received.push([edict.num, name, args]);

          return name !== 'unknown';
        },
      },
    });

    callback({
      channel,
      received,
      prints,
      send: (name, ...args) => {
        message.clear();
        engineApi.SendCommand(name, ...args);
        assert.equal(channel.deliverAcks(new Uint8Array(message.data, 0, message.cursize).slice()), true);
      },
    });
  });
}

void describe('a command from a game\'s client to its server', () => {
  void test('arrives with its arguments, numbers to the last bit and texts with their spaces', () => {
    withCommandChannel(({ received, prints, send }) => {
      const number = Math.fround(-1234.56789);

      send('place', number, 1e-7, 'two words', '', '//x');

      assert.deepEqual(received, [[1, 'place', [String(number), '1e-7', 'two words', '', '//x']]]);
      assert.equal(Number(received[0]![2][0]), number);
      assert.deepEqual(prints, []);
    });
  });

  void test('comes with the time of the server, which the game may look at', () => {
    withCommandChannel(({ channel, send }) => {
      channel.server.server.time = 12.5;
      send('place');

      assert.equal(channel.server.server.gameAPI!.time, 12.5);
    });
  });

  void test('is noted in the console when the game does not know it, or has no commands', () => {
    withCommandChannel(({ channel, received, prints, send }) => {
      send('unknown');
      assert.equal(received.length, 1);
      assert.equal(prints.length, 1);

      Object.assign(channel.server.server, { gameAPI: { time: 0 } });
      send('place');
      assert.equal(prints.length, 2);
    });
  });

  void test('does not reach the game from a client whose player is not on the map yet', () => {
    withCommandChannel(({ channel, received, send }) => {
      channel.client.state = ServerClient.STATE.CONNECTED;
      send('place');

      assert.deepEqual(received, []);
    });
  });

  void test('goes to the engine when it is one of its own, by the whole name', () => {
    const ran: string[] = [];

    class PingCommand extends ConsoleCommand {
      override run(): void {
        ran.push(this.command!);
      }
    }

    const { functions } = Cmd;
    Cmd.functions = [{ name: 'ping', command: PingCommand }] as unknown as typeof Cmd.functions;

    try {
      withCommandChannel(({ received, send }) => {
        send('PING');
        send('pingpong');

        assert.deepEqual(ran, ['ping']);
        assert.deepEqual(received.map(([, name]) => name), ['pingpong']);
      });
    } finally {
      Cmd.functions = functions;
    }
  });

  void test('is not sent without a connection, nor during a demo', () => {
    withCommandChannel(({ received, send }) => {
      clientStaticState.state = clientConnectionState.disconnected;
      send('place');

      Object.assign(clientStaticState, { state: clientConnectionState.connected, demoplayback: true });
      send('place');

      assert.deepEqual(received, []);
    });
  });
});

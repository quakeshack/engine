import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, mock, test } from 'node:test';

import { clientConnectionState } from '../../source/engine/common/Def.ts';
import Cmd from '../../source/engine/common/Cmd.ts';
import { eventBus } from '../../source/engine/common/EventBus.ts';
import IN from '../../source/engine/client/IN.ts';
import M from '../../source/engine/client/Menu.ts';
import VoiceChat from '../../source/engine/client/voice/VoiceChat.ts';
import type { SzBuffer } from '../../source/engine/network/MSG.ts';
import * as Protocol from '../../source/engine/network/Protocol.ts';
import { VoiceCodec, VoiceMessage, type VoicePacket } from '../../source/engine/network/VoiceMessage.ts';
import '../support/consoleBridge.ts';
import { eventually } from '../support/assertions.ts';
import { ABSENT, installGlobals } from '../support/globals.ts';
import { installEngineMocks } from '../support/withEngineMocks.ts';
import { FakeAudioContext, FakeAudioEncoder, FakeMicrophone, FakeWorkletNode, installWebAudio } from '../support/webAudio.ts';

void describe('VoiceChat', () => {
  /** What the page's `window` tells: only `blur` matters here. */
  const page = new EventTarget();
  let restores: Array<() => void> = [];
  let microphone: FakeMicrophone;
  let printed: string[] = [];
  /** The packets of each message the server was sent. */
  let sent: VoicePacket[][] = [];
  let serverInfo: Record<string, string>;
  let restoreWindow: () => void;

  before(() => {
    restoreWindow = installGlobals({ window: page });
    VoiceChat.Init();
  });

  after(() => {
    VoiceChat.Shutdown();
    restoreWindow();
  });

  beforeEach(() => {
    microphone = new FakeMicrophone();
    printed = [];
    sent = [];
    serverInfo = { sv_voip: '1', sv_voip_echo: '0' };
    restores = [installWebAudio(microphone)];
    // the menu opens when a player leaves a game, and here is none
    mock.method(M.menuStack, 'pushRoot', () => {});
    joinGame(4);
  });

  afterEach(() => {
    eventBus.publish('client.disconnected');
    VoiceChat.test.set('0');
    VoiceChat.play.set('1');
    VoiceChat.bitrate.set('24000');
    mock.restoreAll();

    for (const restore of restores.reverse()) {
      restore();
    }
  });

  /**
   * Puts the client into a game.
   * @param maxclients How many can play in it.
   */
  function joinGame(maxclients: number): void {
    const print = (message: string): void => { printed.push(message); };

    restores.push(installEngineMocks({
      CL: {
        state: { maxclients },
        cls: { state: clientConnectionState.connected, signon: 4, demoplayback: false, serverInfo, netcon: null },
      },
      Con: { Print: print, PrintWarning: print, DPrint() {} },
      NET: {
        SendUnreliableMessage(_socket: unknown, message: SzBuffer): number {
          sent.push(readPackets(message));

          return 1;
        },
      },
    }));
  }

  /**
   * Reads a message as the server does.
   * @param message The message.
   * @returns Its packets.
   */
  function readPackets(message: SzBuffer): VoicePacket[] {
    const packets: VoicePacket[] = [];

    message.beginReading();

    while (message.readcount < message.cursize) {
      assert.equal(message.readByte(), Protocol.clc.voicechat);
      packets.push(VoiceMessage.readFromClient(message)!);
    }

    return packets;
  }

  /**
   * Presses the talk key and waits until the microphone is open.
   * @returns The microphone's end of it, for the test to speak into.
   */
  async function openMicrophone(): Promise<FakeWorkletNode> {
    FakeWorkletNode.latest = null;
    await Cmd.ExecuteString('+voip 103');
    await eventually(() => { assert.ok(VoiceChat.isSending); });

    return FakeWorkletNode.latest!;
  }

  void describe('talking', () => {
    void test('sends what the microphone hears while the key is held, and nothing else', async () => {
      const heard = await openMicrophone();

      heard.hear();
      heard.hear();
      VoiceChat.Send();

      await Cmd.ExecuteString('-voip 103');
      heard.hear();
      VoiceChat.Send();

      assert.equal(VoiceChat.isSending, false);
      assert.deepEqual(sent.map((packets) => packets.map(({ codec, sequence }) => [codec, sequence])), [[[VoiceCodec.opus, 0], [VoiceCodec.opus, 1]]]);
    });

    void test('starts a new generation each time, from the first sequence number on', async () => {
      const heard = await openMicrophone();

      heard.hear();
      await Cmd.ExecuteString('-voip 103');
      heard.hear();
      await Cmd.ExecuteString('+voip 103');
      heard.hear();
      VoiceChat.Send();

      const [first, second] = sent[0];

      assert.equal(second.generation, (first.generation + 1) & 15);
      assert.equal(second.sequence, 0);
    });

    void test('goes on until both keys that are bound to it are up', async () => {
      await openMicrophone();
      await Cmd.ExecuteString('+voip 104');
      await Cmd.ExecuteString('-voip 103');
      assert.equal(VoiceChat.isSending, true);

      await Cmd.ExecuteString('-voip 104');
      assert.equal(VoiceChat.isSending, false);
    });

    void test('stops when the window loses the keyboard, where the release of the key never arrives', async () => {
      await openMicrophone();
      page.dispatchEvent(new Event('blur'));

      assert.equal(VoiceChat.isSending, false);
    });

    void test('fits several packets into a message, but no more than a network carries in one piece', async () => {
      const heard = await openMicrophone();

      FakeAudioEncoder.packet = new Uint8Array(400).fill(9 << 3);

      for (let count = 0; count < 5; count++) {
        heard.hear();
      }

      VoiceChat.Send();

      assert.deepEqual(sent.map((packets) => packets.length), [2, 2, 1]);
    });

    void test('leaves out the oldest after a stall, and lets the others know by their numbers', async () => {
      const heard = await openMicrophone();

      for (let count = 0; count < 100; count++) {
        heard.hear();
      }

      VoiceChat.Send();

      const sequences = sent.flat().map(({ sequence }) => sequence);

      assert.equal(sequences[sequences.length - 1], 99);
      assert.ok(sequences.length <= 50, 'no more than the server takes at once');
    });

    void test('takes a changed bitrate with the next sentence', async () => {
      const heard = await openMicrophone();

      heard.hear();
      await Cmd.ExecuteString('-voip 103');
      heard.hear();
      VoiceChat.bitrate.set('12000');
      await Cmd.ExecuteString('+voip 103');
      heard.hear();

      assert.deepEqual(FakeAudioEncoder.configs.map(({ bitrate }) => bitrate), [24000, 12000]);
    });

    void test('works with a browser that does not know the options of Opus', async () => {
      FakeAudioEncoder.takesOptions = false;

      const heard = await openMicrophone();

      heard.hear();
      VoiceChat.Send();

      assert.equal(sent.length, 1);
      assert.equal('opus' in FakeAudioEncoder.configs[0], false);
    });

    void test('gives up on an encoder whose packets are not 20 ms long, and sends none of them', async () => {
      const heard = await openMicrophone();

      FakeAudioEncoder.packet = new Uint8Array([11 << 3]); // 60 ms
      heard.hear();
      VoiceChat.Send();

      assert.deepEqual(sent, []);
      assert.equal(VoiceChat.isSending, false);
      assert.equal(microphone.tracks[0].isStopped, true);
      assert.match(printed.join(''), /60 ms/);
    });
  });

  void describe('the microphone', () => {
    void test('is not opened before the player talks', async () => {
      VoiceChat.Update();
      await Promise.resolve();

      assert.equal(microphone.tracks.length, 0);
    });

    void test('is opened once for a game, and let go of when the player leaves it', async () => {
      await openMicrophone();
      await Cmd.ExecuteString('-voip 103');
      await Cmd.ExecuteString('+voip 103');

      assert.equal(microphone.tracks.length, 1);
      assert.equal(microphone.tracks[0].isStopped, false);

      eventBus.publish('client.disconnected');

      assert.equal(microphone.tracks[0].isStopped, true);
      assert.equal(FakeAudioContext.created[0].state, 'closed');
    });

    void test('is let go of when the browser gives it out after the player has left', async () => {
      let allow = (): void => {};

      microphone.answer = new Promise((resolve) => { allow = resolve; });
      await Cmd.ExecuteString('+voip 103');
      await new Promise((resolve) => { setImmediate(resolve); });
      eventBus.publish('client.disconnected');
      allow();

      await eventually(() => { assert.equal(microphone.tracks[0]?.isStopped, true); });
      assert.equal(VoiceChat.isSending, false);
    });

    void test('frees the mouse for the browser\'s question, and does not send before the key is pressed again', async () => {
      const release = mock.method(IN, 'ReleasePointerLock', () => {});

      microphone.permission = 'prompt';
      await Cmd.ExecuteString('+voip 103');
      await eventually(() => { assert.match(printed.join(''), /ready/); });

      assert.equal(release.mock.callCount(), 1);
      assert.equal(VoiceChat.isSending, false);

      await Cmd.ExecuteString('+voip 103');
      assert.equal(VoiceChat.isSending, true);
    });

    void test('says why when the browser refuses it, and asks again the next time', async () => {
      microphone.error = Object.assign(new Error('denied'), { name: 'NotAllowedError' });
      await Cmd.ExecuteString('+voip 103');
      await eventually(() => { assert.match(printed.join(''), /not allowed/); });
      await Cmd.ExecuteString('-voip 103');

      microphone.error = null;
      await openMicrophone();
    });

    void test('says so when it is unplugged', async () => {
      await openMicrophone();
      microphone.tracks[0].onended!();

      assert.equal(VoiceChat.isSending, false);
      assert.match(printed.join(''), /gone/);
    });
  });

  void describe('where nobody would hear it', () => {
    /**
     * Presses the key and checks that the microphone stays closed.
     * @param reason What the player is told.
     */
    async function assertRefused(reason: RegExp): Promise<void> {
      await Cmd.ExecuteString('+voip 103');
      await new Promise((resolve) => { setImmediate(resolve); });

      assert.equal(microphone.tracks.length, 0);
      assert.match(printed.join(''), reason);
    }

    void test('stays closed in single player', async () => {
      joinGame(1);
      await assertRefused(/single player/);
    });

    void test('stays closed when the server has voice chat switched off', async () => {
      serverInfo.sv_voip = '0';
      await assertRefused(/switched off/);
    });

    void test('stays closed on a page that is not secure', async () => {
      restores.push(installGlobals({ isSecureContext: false, AudioEncoder: ABSENT }));
      await assertRefused(/https/);
    });

    void test('is opened in single player when the server sends the voice back', async () => {
      joinGame(1);
      serverInfo.sv_voip_echo = '1';

      (await openMicrophone()).hear();
      VoiceChat.Send();

      assert.equal(sent.length, 1);
    });

    void test('stops sending when the host switches voice chat off', async () => {
      const heard = await openMicrophone();

      serverInfo.sv_voip = '0';
      heard.hear();
      VoiceChat.Send();

      assert.equal(VoiceChat.isSending, false);
      assert.deepEqual(sent, []);
    });
  });

  void describe('hearing', () => {
    /**
     * Lets a player say something.
     * @param speaker Their slot.
     * @returns How many pieces of sound were played.
     */
    function hear(speaker: number): number {
      const [context] = FakeAudioContext.created;

      VoiceChat.Receive({ codec: VoiceCodec.opus, generation: 1, sequence: 0, payload: new Uint8Array([1]), speaker, origin: null });
      VoiceChat.Update();

      return context.sources.length;
    }

    void test('plays each player on their own', () => {
      VoiceChat.Update();

      assert.equal(hear(1), 1);
      assert.equal(hear(2), 2);
    });

    void test('decodes nothing at volume 0', () => {
      VoiceChat.play.set('0');
      VoiceChat.Update();

      assert.equal(hear(1), 0);
    });

    void test('tells a player once when their browser cannot play voice', () => {
      restores.push(installGlobals({ AudioDecoder: ABSENT }));
      VoiceChat.Update();
      VoiceChat.Update();

      assert.equal(printed.filter((message) => message.includes('no voice chat')).length, 1);
    });
  });

  void describe('cl_voip_test', () => {
    void test('plays the own voice without a key and sends it to nobody', async () => {
      VoiceChat.test.set('1');
      VoiceChat.Update();
      await eventually(() => { assert.notEqual(FakeWorkletNode.latest, null); });

      FakeWorkletNode.latest!.hear();
      VoiceChat.Update();
      VoiceChat.Send();
      await Cmd.ExecuteString('+voip 103');

      assert.equal(FakeAudioContext.created[0].sources.length, 1);
      assert.equal(VoiceChat.isSending, false);
      assert.deepEqual(sent, []);
    });

    void test('switches itself off when there is no microphone, instead of asking in every frame', async () => {
      microphone.error = Object.assign(new Error('none'), { name: 'NotFoundError' });
      VoiceChat.test.set('1');
      VoiceChat.Update();
      await eventually(() => { assert.match(printed.join(''), /no microphone/); });

      assert.equal(VoiceChat.test.value, 0);
    });
  });
});

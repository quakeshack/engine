import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, mock, test } from 'node:test';

import { voiceStatus } from '../../source/shared/Defs.ts';
import { ScoreSlot } from '../../source/engine/client/ClientState.ts';
import Sound from '../../source/engine/client/Sound.ts';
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
import Vector from '../../source/shared/Vector.ts';
import { eventually } from '../support/assertions.ts';
import { createCvarStub } from '../support/cvarStub.ts';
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
  let scores: ScoreSlot[] = [];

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
    scores = ['me', 'Loud One', 'other', ''].map((name, index) => Object.assign(new ScoreSlot(index), { name }));
    serverInfo = { sv_voip: '1', sv_voip_echo: '0' };
    restores = [installWebAudio(microphone)];
    // the menu opens when a player leaves a game, and here is none
    mock.method(M.menuStack, 'pushRoot', () => {});
    joinGame(4);
  });

  afterEach(() => {
    eventBus.publish('client.disconnected');

    for (const cvar of [VoiceChat.test, VoiceChat.play, VoiceChat.bitrate, VoiceChat.send, VoiceChat.captureDevice]) {
      cvar.reset();
    }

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
        state: { maxclients, scores },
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

    void test('drops packets of another length, which would lie on top of each other', () => {
      VoiceChat.Update();

      // one frame of 60 ms, and three of 20 ms
      for (const payload of [[3 << 3], [(1 << 3) | 3, 3]]) {
        VoiceChat.Receive({ codec: VoiceCodec.opus, generation: 1, sequence: 0, payload: new Uint8Array(payload), speaker: 1, origin: null });
      }

      VoiceChat.Update();

      assert.equal(FakeAudioContext.created[0].sources.length, 0);
    });

    void test('tells a player once when their browser cannot play voice', () => {
      restores.push(installGlobals({ AudioDecoder: ABSENT }));
      VoiceChat.Update();
      VoiceChat.Update();

      assert.equal(printed.filter((message) => message.includes('no voice chat')).length, 1);
    });
  });

  void describe('voice activation', () => {
    /**
     * Joins the game with voice activation on and waits for the microphone.
     * @returns The microphone's end of it.
     */
    async function listenForVoice(): Promise<FakeWorkletNode> {
      VoiceChat.send.set('1');
      VoiceChat.Update();
      await eventually(() => { assert.equal(VoiceChat.status, voiceStatus.ready); });

      return FakeWorkletNode.latest!;
    }

    void test('sends a voice with the moment before it, and nothing of the silence', async () => {
      const heard = await listenForVoice();

      for (let count = 0; count < 10; count++) {
        heard.hear(0);
      }

      assert.equal(VoiceChat.isSending, false);
      heard.hear(0.5);
      assert.equal(VoiceChat.isSending, true);
      VoiceChat.Send();

      // the loud frame and the two before it
      assert.deepEqual(sent.map((packets) => packets.map(({ sequence }) => sequence)), [[0, 1, 2]]);
    });

    void test('does not send what was said before a key was pressed', async () => {
      const heard = await openMicrophone();

      await Cmd.ExecuteString('-voip 103');
      heard.hear();
      heard.hear();
      await Cmd.ExecuteString('+voip 103');
      heard.hear();
      VoiceChat.Send();

      assert.equal(sent.flat().length, 1);
    });

    void test('asks once when the browser refuses the microphone, not in every frame', async () => {
      const ask = mock.method(microphone, 'getUserMedia', () => Promise.reject(Object.assign(new Error('denied'), { name: 'NotAllowedError' })));

      VoiceChat.send.set('1');
      VoiceChat.Update();
      await eventually(() => { assert.match(printed.join(''), /not allowed/); });
      VoiceChat.Update();
      VoiceChat.Update();
      await new Promise((resolve) => { setImmediate(resolve); });

      assert.equal(ask.mock.callCount(), 1);
    });

    void test('leaves the microphone closed in single player', async () => {
      joinGame(1);
      VoiceChat.send.set('1');
      VoiceChat.Update();
      await new Promise((resolve) => { setImmediate(resolve); });

      assert.equal(microphone.tracks.length, 0);
    });
  });

  void describe('muting', () => {
    /**
     * Lets the player in slot 1 say something.
     * @returns The slots that can be heard then.
     */
    function hearLoudOne(): number[] {
      VoiceChat.Update();
      VoiceChat.Receive({ codec: VoiceCodec.opus, generation: 1, sequence: 0, payload: new Uint8Array([1]), speaker: 1, origin: null });
      VoiceChat.Update();

      return [...VoiceChat.IterateSpeakers()];
    }

    void test('silences a player by name, whatever the case, and hears them again', async () => {
      assert.deepEqual(hearLoudOne(), [1]);

      await Cmd.ExecuteString('cl_voip_mute loud one');
      assert.deepEqual([...VoiceChat.IterateSpeakers()], [], 'in the middle of the sentence');
      assert.deepEqual(hearLoudOne(), []);

      await Cmd.ExecuteString('cl_voip_unmute Loud One');
      assert.deepEqual(hearLoudOne(), [1]);
    });

    void test('takes the number that status shows', async () => {
      await Cmd.ExecuteString('cl_voip_mute # 2');

      assert.equal(VoiceChat.IsMuted(1), true);
    });

    void test('says so when there is no such player', async () => {
      await Cmd.ExecuteString('cl_voip_mute nobody');

      assert.match(printed.join(''), /no player nobody/);
    });

    void test('ends with the game', async () => {
      await Cmd.ExecuteString('cl_voip_mute loud one');
      eventBus.publish('client.disconnected');

      assert.equal(VoiceChat.IsMuted(1), false);
    });
  });

  void describe('ducking', () => {
    void test('turns the game down by as much as the voice is heard', () => {
      const duck = mock.method(Sound, 'SetDucking', () => {});

      restores.push(installEngineMocks({ S: { _listenerOrigin: new Vector() }, CL: { state: { worldmodel: null, maxclients: 4, scores }, areaportals: createCvarStub(0) } }));
      VoiceChat.Update();
      assert.deepEqual(duck.mock.calls.at(-1)!.arguments, [1]);

      // three quarters of the range away
      VoiceChat.Receive({ codec: VoiceCodec.opus, generation: 1, sequence: 0, payload: new Uint8Array([1]), speaker: 1, origin: new Vector(750, 0, 0) });
      VoiceChat.Update();
      VoiceChat.Update();

      assert.deepEqual(duck.mock.calls.at(-1)!.arguments, [1 - 0.5 * 0.25]);
    });
  });

  void describe('for menus', () => {
    void test('tells what can be done with the microphone', async () => {
      assert.equal(VoiceChat.status, voiceStatus.closed);

      const heard = await openMicrophone();

      assert.equal(VoiceChat.status, voiceStatus.talking);
      heard.hear();
      assert.ok(VoiceChat.inputLevel > 50);

      await Cmd.ExecuteString('-voip 103');
      assert.equal(VoiceChat.status, voiceStatus.ready);

      serverInfo.sv_voip = '0';
      assert.equal(VoiceChat.status, voiceStatus.unavailable);
      assert.match(VoiceChat.unavailableReason!, /switched off/);
    });

    void test('asks for the microphone outside of a game without keeping it', async () => {
      restores.push(installEngineMocks({ CL: { cls: { state: clientConnectionState.disconnected, signon: 0 } } }));

      assert.equal(await VoiceChat.OpenMicrophone(), true);
      assert.equal(microphone.tracks[0].isStopped, true);
    });

    void test('lists microphones, and not the loudspeakers', async () => {
      assert.deepEqual(await VoiceChat.GetMicrophones(), [{ id: 'a', name: 'Headset' }]);
    });

    void test('goes on with another microphone when the player chooses one while talking', async () => {
      await openMicrophone();
      VoiceChat.captureDevice.set('a');
      await eventually(() => { assert.equal(microphone.tracks.length, 2); });
      await eventually(() => { assert.equal(VoiceChat.isSending, true); });

      assert.equal(microphone.tracks[0].isStopped, true);
      // `ideal` is not enough: Chromium opens the default microphone then
      assert.deepEqual(microphone.requested.deviceId, { exact: 'a' });
    });

    void test('takes the browser\'s choice when the chosen microphone is not there any more', async () => {
      VoiceChat.captureDevice.set('unplugged');
      await openMicrophone();

      assert.equal(microphone.requested.deviceId, undefined);
    });
  });

  void describe('cl_voip_test', () => {
    void test('lets go of the microphone when it ends in the menu', async () => {
      restores.push(installEngineMocks({ CL: { cls: { state: clientConnectionState.disconnected, signon: 0 } } }));
      VoiceChat.test.set('1');
      VoiceChat.Update();
      await eventually(() => { assert.equal(VoiceChat.status, voiceStatus.ready); });

      VoiceChat.test.set('0');
      VoiceChat.Update();

      assert.equal(microphone.tracks[0].isStopped, true);
    });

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

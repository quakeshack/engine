import Cmd, { ConsoleCommand } from '../../common/Cmd.ts';
import Con from '../../common/Console.ts';
import Cvar from '../../common/Cvar.ts';
import { clientConnectionState } from '../../common/Def.ts';
import { HostError } from '../../common/Errors.ts';
import { eventBus } from '../../common/EventBus.ts';
import Host from '../../common/Host.ts';
import { SzBuffer } from '../../network/MSG.ts';
import { VoiceCodec, VoiceMessage, type HeardVoicePacket, type VoicePacket } from '../../network/VoiceMessage.ts';
import { clientRuntimeState, clientStaticState } from '../ClientState.ts';
import IN from '../IN.ts';
import { net } from '../PageServices.ts';
import VoiceActivation from './VoiceActivation.ts';
import VoiceCapture from './VoiceCapture.ts';
import { VOICE_SAMPLE_RATE } from './VoiceFormat.ts';
import VoiceSpeaker from './VoiceSpeaker.ts';

/**
 * Voice chat on the page: the talk key and the settings, the microphone on its way to the server, and what the server
 * sends of the others on its way to the loudspeakers. See `docs/voice-chat.md`.
 *
 * It has an audio context of its own: the one of the game's sounds (`Sound`) has another rate and stands still while the
 * game is paused, which is when players want to talk.
 */
export default class VoiceChat {
  /** `cl_voip_play`: the volume of the others. */
  static play: Cvar = null!;

  /** `cl_voip_micamp`: how much the microphone is amplified. */
  static micamp: Cvar = null!;

  /** `cl_voip_bitrate`: bits a second of the own voice. */
  static bitrate: Cvar = null!;

  /** `cl_voip_test`: the player hears themselves, and nobody else does. */
  static test: Cvar = null!;

  /**
   * Packets that may wait for the next frame, half a second. After a longer stall the oldest go: the others would not
   * play them any more.
   */
  static readonly #MAX_OUTGOING = 25;

  /** Seconds between two attempts to start the audio context. */
  static readonly #RESUME_INTERVAL = 1.0;

  static #context: AudioContext | null = null;

  /** All voices go through here, on to the loudspeakers. */
  static #output: GainNode | null = null;

  static readonly #activation = new VoiceActivation();

  /** The microphone, `null` until the player talks or tests it for the first time in a game. */
  static #capture: VoiceCapture | null = null;

  /** Everybody who has talked in this game, by slot. */
  static readonly #speakers = new Map<number, VoiceSpeaker>();

  /** The player's own voice, while they test it. */
  static #self: VoiceSpeaker | null = null;

  /** What waits for {@link VoiceChat.Send}. */
  static readonly #outgoing: VoicePacket[] = [];

  static readonly #message = new SzBuffer(VoiceMessage.MAX_SHARED_SIZE, 'VoiceChat.Send');

  /** Of the packets the microphone makes, see {@link VoicePacket}. */
  static #generation = 0;
  static #sequence = 0;

  /** Whether the last frame of the microphone was encoded, so that the next one goes on with the sentence. */
  static #isEncoding = false;

  /** When the audio context was last asked to start. */
  static #resumedAt = -Infinity;

  /** Whether the player was told that they will hear nobody. */
  static #hasWarned = false;

  static readonly #unsubscribe: Array<() => void> = [];

  /** Creates the commands and the variables. */
  static Init(): void {
    VoiceChat.play = new Cvar('cl_voip_play', '1', Cvar.FLAG.ARCHIVE, 'Volume of the other players\' voices, 0 switches them off', { min: 0, max: 2 });
    VoiceChat.micamp = new Cvar('cl_voip_micamp', '1', Cvar.FLAG.ARCHIVE, 'Amplification of the microphone', { min: 0, max: 10 });
    VoiceChat.bitrate = new Cvar('cl_voip_bitrate', '24000', Cvar.FLAG.ARCHIVE, 'Bits a second your voice is sent with', { min: 6000, max: 48000, integer: true });
    VoiceChat.test = new Cvar('cl_voip_test', '0', Cvar.FLAG.NONE, 'Hear your own microphone. Nobody else hears it meanwhile');

    Cmd.AddCommand('+voip', class TalkCommand extends ConsoleCommand {
      override run(key = ''): void {
        VoiceChat.#startTalking(key);
      }
    });
    Cmd.AddCommand('-voip', class StopTalkingCommand extends ConsoleCommand {
      override run(key = ''): void {
        VoiceChat.#activation.release(key);
      }
    });

    VoiceChat.#unsubscribe.push(eventBus.subscribe('client.disconnected', () => { VoiceChat.#close(); }));
    window.addEventListener('blur', VoiceChat.#onBlur);
  }

  /** Lets go of the microphone and the loudspeakers. */
  static Shutdown(): void {
    for (const unsubscribe of VoiceChat.#unsubscribe) {
      unsubscribe();
    }

    VoiceChat.#unsubscribe.length = 0;
    window.removeEventListener('blur', VoiceChat.#onBlur);
    VoiceChat.#close();
  }

  /** @returns Whether what the microphone hears right now goes to the server. The player always gets to see that. */
  static get isSending(): boolean {
    return VoiceChat.#capture !== null && VoiceChat.#capture.isOpen && VoiceChat.#isMeantForOthers();
  }

  /**
   * Takes a packet of somebody's voice from the server. It is heard after the next {@link VoiceChat.Update}.
   * @param packet The packet.
   */
  static Receive(packet: HeardVoicePacket): void {
    const context = VoiceChat.#context;
    const output = VoiceChat.#output;

    if (context === null || output === null || context.state !== 'running') {
      return;
    }

    if (VoiceChat.play.value === 0 || packet.codec !== VoiceCodec.opus as number || packet.speaker >= clientRuntimeState.maxclients) {
      return;
    }

    let speaker = VoiceChat.#speakers.get(packet.speaker);

    if (speaker === undefined) {
      speaker = new VoiceSpeaker(context, output);
      VoiceChat.#speakers.set(packet.speaker, speaker);
    }

    speaker.take(packet);
  }

  /** Runs once per frame, right after the messages of the server were read. */
  static Update(): void {
    const isTesting = VoiceChat.test.value !== 0;

    // before anybody talks: a context takes a moment to start, which would cost the first word
    if (isTesting || VoiceChat.#isAmongOthers()) {
      VoiceChat.#openContext();
    }

    if (isTesting && VoiceChat.#capture === null) {
      void VoiceChat.#openMicrophone();
    } else if (!isTesting && VoiceChat.#self !== null) {
      VoiceChat.#endTest();
    }

    const context = VoiceChat.#context;

    if (context === null) {
      return;
    }

    if (context.state !== 'running') {
      VoiceChat.#resume(context);
      return;
    }

    const output = VoiceChat.#output!;

    // compared in single precision, which is what the parameter keeps
    if (output.gain.value !== Math.fround(VoiceChat.play.value)) {
      output.gain.value = VoiceChat.play.value;
    }

    VoiceChat.#capture?.setGain(VoiceChat.micamp.value);
    VoiceChat.#self?.update();

    for (const speaker of VoiceChat.#speakers.values()) {
      speaker.update();
    }
  }

  /** Sends what the microphone heard since the last frame. */
  static Send(): void {
    const message = VoiceChat.#message;
    const outgoing = VoiceChat.#outgoing;
    let sent = 0;

    while (sent < outgoing.length) {
      message.clear();

      do {
        VoiceMessage.writeToServer(message, outgoing[sent++]);
      } while (sent < outgoing.length && message.cursize + VoiceMessage.sizeToServer(outgoing[sent]) <= VoiceMessage.MAX_SHARED_SIZE);

      if (net.SendUnreliableMessage(clientStaticState.netcon, message) === -1) {
        throw new HostError('VoiceChat.Send: lost server connection');
      }
    }

    outgoing.length = 0;
  }

  /**
   * The release of a key that happens in another window never gets here, and the engine lets go of its keys only once the
   * player is back (`Sys`). For a microphone that is too late.
   */
  static readonly #onBlur = (): void => {
    VoiceChat.#activation.releaseAll();
  };

  static #startTalking(key: string): void {
    const reason = VoiceChat.#silenceReason ?? VoiceCapture.unavailableReason;

    if (reason !== null) {
      Con.Print(`You cannot talk: ${reason}.\n`);
      return;
    }

    VoiceChat.#activation.press(key);

    if (VoiceChat.#capture === null) {
      void VoiceChat.#openMicrophone();
    }
  }

  /** @returns Why nobody would hear the player, `null` when somebody could. */
  static get #silenceReason(): string | null {
    const { state, signon, demoplayback, serverInfo } = clientStaticState;

    if (state !== clientConnectionState.connected || signon !== 4 || demoplayback) {
      return 'you are not in a game';
    }

    if (Number(serverInfo.sv_voip ?? 0) === 0) {
      return 'voice chat is switched off on this server';
    }

    if (!VoiceChat.#isAmongOthers() && Number(serverInfo.sv_voip_echo ?? 0) === 0) {
      return 'nobody else is in a single player game';
    }

    return null;
  }

  /** @returns Whether the player is in a game that others can join. */
  static #isAmongOthers(): boolean {
    return clientStaticState.state === clientConnectionState.connected && clientStaticState.signon === 4
      && !clientStaticState.demoplayback && clientRuntimeState.maxclients > 1;
  }

  static #isMeantForOthers(): boolean {
    return VoiceChat.#activation.isOpen && VoiceChat.test.value === 0 && VoiceChat.#silenceReason === null;
  }

  static #openContext(): AudioContext | null {
    if (VoiceChat.#context !== null) {
      return VoiceChat.#context;
    }

    const reason = VoiceChat.#deafnessReason;

    if (reason !== null) {
      VoiceChat.#warnOnce(reason);
      return null;
    }

    try {
      const context = new AudioContext({ sampleRate: VOICE_SAMPLE_RATE, latencyHint: 'interactive' });

      VoiceChat.#output = context.createGain();
      VoiceChat.#output.connect(context.destination);
      VoiceChat.#context = context;
    } catch (error) {
      VoiceChat.#warnOnce((error as Error).message);
    }

    return VoiceChat.#context;
  }

  /** @returns Why this browser or this page cannot play voice, `null` when it can. */
  static get #deafnessReason(): string | null {
    // the decoder is only there on secure pages, so this has to come first
    if (!globalThis.isSecureContext) {
      return 'it needs a secure page (https)';
    }

    return typeof AudioDecoder === 'undefined' ? 'this browser cannot decode it' : null;
  }

  static #warnOnce(reason: string): void {
    if (!VoiceChat.#hasWarned) {
      VoiceChat.#hasWarned = true;
      Con.PrintWarning(`There is no voice chat: ${reason}.\n`);
    }
  }

  static #resume(context: AudioContext): void {
    if (Host.realtime - VoiceChat.#resumedAt < VoiceChat.#RESUME_INTERVAL) {
      return;
    }

    VoiceChat.#resumedAt = Host.realtime;
    // refused until the player has clicked or pressed a key on the page
    context.resume().catch(() => {});
  }

  static async #openMicrophone(): Promise<void> {
    const context = VoiceChat.#openContext();

    if (context === null) {
      VoiceChat.test.set('0');
      return;
    }

    const capture = new VoiceCapture(context, {
      onFrame: (samples) => { VoiceChat.#takeFrame(samples); },
      onPacket: (payload) => { VoiceChat.#takePacket(payload); },
      onFailure: (reason) => {
        VoiceChat.#capture = null;
        VoiceChat.#activation.releaseAll();
        VoiceChat.test.set('0');
        Con.PrintWarning(`You cannot talk: ${reason}.\n`);
      },
    });

    VoiceChat.#capture = capture;

    const asks = await VoiceChat.#willAsk();

    if (asks) {
      // the question cannot be answered while the mouse belongs to the game
      IN.ReleasePointerLock();
      Con.Print('Voice chat needs your microphone, please allow it in the browser.\n');
    }

    await capture.open(VoiceChat.bitrate.value);

    if (asks && capture.isOpen) {
      // answering took a while and maybe the release of the key; nobody expects to be on the air now
      VoiceChat.#activation.releaseAll();
      Con.Print('The microphone is ready.\n');
    }
  }

  /** @returns Whether the browser is going to ask the player for the microphone; true when it does not tell. */
  static async #willAsk(): Promise<boolean> {
    try {
      const { state } = await navigator.permissions.query({ name: 'microphone' });

      return state === 'prompt';
    } catch {
      return true;
    }
  }

  static #takeFrame(samples: Float32Array<ArrayBuffer>): void {
    const isWanted = VoiceChat.test.value !== 0 || VoiceChat.#isMeantForOthers();

    if (isWanted && !VoiceChat.#isEncoding) {
      VoiceChat.#generation = (VoiceChat.#generation + 1) & 15;
      VoiceChat.#sequence = 0;
      VoiceChat.#capture?.setBitrate(VoiceChat.bitrate.value);
    }

    VoiceChat.#isEncoding = isWanted;

    if (isWanted) {
      VoiceChat.#capture?.encode(samples);
    }
  }

  static #takePacket(payload: Uint8Array): void {
    const packet: VoicePacket = { codec: VoiceCodec.opus, generation: VoiceChat.#generation, sequence: VoiceChat.#sequence, payload };

    VoiceChat.#sequence = (VoiceChat.#sequence + 1) & 255;

    if (VoiceChat.test.value !== 0) {
      VoiceChat.#self ??= new VoiceSpeaker(VoiceChat.#context!, VoiceChat.#output!);
      VoiceChat.#self.take(packet);
      return;
    }

    // the last packet of a sentence comes when the key is up already, and one of a game that is over nobody wants
    if (VoiceChat.#silenceReason !== null || payload.length > VoiceMessage.MAX_PAYLOAD) {
      return;
    }

    VoiceChat.#outgoing.push(packet);

    if (VoiceChat.#outgoing.length > VoiceChat.#MAX_OUTGOING) {
      VoiceChat.#outgoing.shift();
    }
  }

  static #endTest(): void {
    VoiceChat.#self?.dispose();
    VoiceChat.#self = null;

    // in a game the microphone stays open for the next time the player talks
    if (clientStaticState.state !== clientConnectionState.connected) {
      VoiceChat.#close();
    }
  }

  /** Ends everything that belongs to one game. */
  static #close(): void {
    VoiceChat.#activation.releaseAll();
    VoiceChat.#capture?.close();
    VoiceChat.#capture = null;
    VoiceChat.#isEncoding = false;
    VoiceChat.#outgoing.length = 0;
    VoiceChat.#self?.dispose();
    VoiceChat.#self = null;

    for (const speaker of VoiceChat.#speakers.values()) {
      speaker.dispose();
    }

    VoiceChat.#speakers.clear();
    VoiceChat.#output = null;
    VoiceChat.#resumedAt = -Infinity;
    VoiceChat.#context?.close().catch(() => {});
    VoiceChat.#context = null;
  }
}

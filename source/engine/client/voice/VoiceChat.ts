import { voiceStatus } from '../../../shared/Defs.ts';
import Q from '../../../shared/Q.ts';
import Cmd, { ConsoleCommand } from '../../common/Cmd.ts';
import Con from '../../common/Console.ts';
import Cvar from '../../common/Cvar.ts';
import { clientConnectionState } from '../../common/Def.ts';
import { HostError } from '../../common/Errors.ts';
import { eventBus } from '../../common/EventBus.ts';
import Host from '../../common/Host.ts';
import { SzBuffer } from '../../network/MSG.ts';
import { VoiceCodec, VoiceMessage, type HeardVoicePacket, type VoicePacket } from '../../network/VoiceMessage.ts';
import { clientRuntimeState, clientStaticState, type ScoreSlot } from '../ClientState.ts';
import IN from '../IN.ts';
import { net } from '../PageServices.ts';
import Sound from '../Sound.ts';
import OpusPacket from './OpusPacket.ts';
import VoiceActivation from './VoiceActivation.ts';
import VoiceCapture from './VoiceCapture.ts';
import { VOICE_FRAME_SECONDS, VOICE_SAMPLE_RATE } from './VoiceFormat.ts';
import VoiceMutes from './VoiceMutes.ts';
import VoiceOutput from './VoiceOutput.ts';

/** A microphone the player can choose. */
export interface VoiceMicrophone {
  /** The value of `cl_voip_capturedevice` that chooses it. */
  readonly id: string;
  /** Its name, empty as long as the player has not allowed the page to use a microphone. */
  readonly name: string;
}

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

  /** `cl_voip_send`: 0 to talk with the key, 1 by voice activation as well. */
  static send: Cvar = null!;

  /** `cl_voip_vad_threshold`: the level that opens voice activation, on the scale of {@link VoiceChat.inputLevel}. */
  static threshold: Cvar = null!;

  /** `cl_voip_vad_delay`: seconds voice activation stays open. */
  static delay: Cvar = null!;

  /** `cl_voip_ducking`: the volume of the game while somebody talks. */
  static ducking: Cvar = null!;

  /** `cl_voip_capturedevice`: the microphone, empty for the browser's choice. */
  static captureDevice: Cvar = null!;

  /**
   * Packets that may wait for the next frame, half a second. After a longer stall the oldest go: the others would not
   * play them any more.
   */
  static readonly #MAX_OUTGOING = 25;

  /** Seconds between two attempts to start the audio context. */
  static readonly #RESUME_INTERVAL = 1.0;

  /** Frames from before a voice was loud enough that are sent with it: many words begin with a quiet sound. */
  static readonly #LEAD_FRAMES = 2;

  /** How much {@link VoiceChat.inputLevel} falls per frame of the microphone, so that an eye can follow it. */
  static readonly #LEVEL_FALL = 3;

  /** How far a voice by proximity carries when the server does not say. */
  static readonly #DEFAULT_RANGE = 1000;

  static #context: AudioContext | null = null;

  /** The others, `null` as long as there is no context. */
  static #output: VoiceOutput | null = null;

  static readonly #mutes = new VoiceMutes();

  static readonly #activation = new VoiceActivation();

  /** The microphone, `null` until the player talks or tests it for the first time in a game. */
  static #capture: VoiceCapture | null = null;

  /** Whether voice activation got no microphone in this game, and is not to ask for it in every frame. */
  static #hasFailed = false;

  /** The last frames that were not sent, for {@link VoiceChat.#LEAD_FRAMES}. */
  static readonly #lead: Array<Float32Array<ArrayBuffer>> = [];

  static #inputLevel = 0;

  static #wasTesting = false;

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
    VoiceChat.send = new Cvar('cl_voip_send', '0', Cvar.FLAG.ARCHIVE, '0 = talk while +voip is held, 1 = also when your voice is loud enough', { min: 0, max: 1, integer: true, onChange: () => { VoiceChat.#hasFailed = false; } });
    VoiceChat.threshold = new Cvar('cl_voip_vad_threshold', '35', Cvar.FLAG.ARCHIVE, 'How loud your voice has to be for cl_voip_send 1', { min: 0, max: 100 });
    VoiceChat.delay = new Cvar('cl_voip_vad_delay', '0.3', Cvar.FLAG.ARCHIVE, 'Seconds cl_voip_send 1 goes on sending after you went quiet', { min: 0, max: 5 });
    VoiceChat.ducking = new Cvar('cl_voip_ducking', '0.5', Cvar.FLAG.ARCHIVE, 'Volume of the game while somebody talks, 1 leaves it alone', { min: 0, max: 1 });
    VoiceChat.captureDevice = new Cvar('cl_voip_capturedevice', '', Cvar.FLAG.ARCHIVE, 'The microphone, empty for the one the browser takes', { onChange: () => { VoiceChat.#changeMicrophone(); } });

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
    Cmd.AddCommand('cl_voip_mute', class MuteCommand extends ConsoleCommand {
      override run(...player: string[]): void {
        VoiceChat.#mute(player, true);
      }
    });
    Cmd.AddCommand('cl_voip_unmute', class UnmuteCommand extends ConsoleCommand {
      override run(...player: string[]): void {
        VoiceChat.#mute(player, false);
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

  /** @returns What the player can do with their microphone. */
  static get status(): voiceStatus {
    if (VoiceChat.isSending) {
      return voiceStatus.talking;
    }

    if (VoiceChat.unavailableReason !== null) {
      return voiceStatus.unavailable;
    }

    return VoiceChat.#capture?.isOpen === true ? voiceStatus.ready : voiceStatus.closed;
  }

  /** @returns Why the player cannot talk, in this browser or on this server; `null` when they can. */
  static get unavailableReason(): string | null {
    const isSwitchedOff = VoiceChat.#isAmongOthers() && !VoiceChat.#isAllowedByServer();

    return VoiceCapture.unavailableReason ?? VoiceChat.#deafnessReason ?? (isSwitchedOff ? 'voice chat is switched off on this server' : null);
  }

  /** @returns How loud the open microphone is, 0 to 100. */
  static get inputLevel(): number {
    return VoiceChat.#capture?.isOpen === true ? VoiceChat.#inputLevel : 0;
  }

  /**
   * Walks the players who can be heard right now. One whose voice the distance has taken away is not among them: they
   * would give away that they are around.
   * @yields The slot of each.
   */
  static *IterateSpeakers(): Generator<number, void, void> {
    if (VoiceChat.#output !== null) {
      yield* VoiceChat.#output.iterateAudible();
    }
  }

  /**
   * Whether the player has muted another one.
   * @param slot The other one's slot.
   * @returns True when their voice is not played.
   */
  static IsMuted(slot: number): boolean {
    return VoiceChat.#mutes.has(slot);
  }

  /**
   * Mutes a player for this one only, until they leave.
   * @param slot The player's slot. Nothing happens when nobody is in it.
   * @param muted Whether they are to be muted.
   */
  static SetMuted(slot: number, muted: boolean): void {
    const player = clientRuntimeState.scores[slot];

    if (player === undefined) {
      return;
    }

    VoiceChat.#mutes.set(player, muted);

    if (VoiceChat.#mutes.has(slot)) {
      VoiceChat.#output?.silence(slot);
    }
  }

  /**
   * Opens the microphone without sending anything, so that the browser's question comes at a quiet moment, such as from a
   * menu. Outside of a game it is closed again once the player has answered.
   * @returns Whether the page may use it.
   */
  static async OpenMicrophone(): Promise<boolean> {
    if (VoiceChat.#capture === null) {
      if (VoiceChat.unavailableReason !== null) {
        return false;
      }

      await VoiceChat.#openMicrophone();
    }

    const isOpen = VoiceChat.#capture?.isOpen === true;

    if (clientStaticState.state !== clientConnectionState.connected && VoiceChat.test.value === 0) {
      VoiceChat.#close();
    }

    return isOpen;
  }

  /**
   * Finds the microphones the player can choose from.
   * @returns The microphones. As long as the page may not use any, browsers leave out the names, or all but one.
   */
  static async GetMicrophones(): Promise<VoiceMicrophone[]> {
    if (VoiceCapture.unavailableReason !== null) {
      return [];
    }

    const devices = await navigator.mediaDevices.enumerateDevices();

    return devices.filter(({ kind }) => kind === 'audioinput').map(({ deviceId, label }) => ({ id: deviceId, name: label }));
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

    if (VoiceChat.#mutes.has(packet.speaker)) {
      return;
    }

    if (VoiceChat.play.value === 0 || packet.codec !== VoiceCodec.opus as number || packet.speaker >= clientRuntimeState.maxclients) {
      return;
    }

    // Nobody but a modified client sends another length. It would lie on top of the next packets and be louder than any voice.
    if (OpusPacket.duration(packet.payload) !== VOICE_FRAME_SECONDS * 1000) {
      return;
    }

    output.take(packet.speaker, packet, packet.origin);
  }

  /** Runs once per frame, right after the messages of the server were read. */
  static Update(): void {
    const isTesting = VoiceChat.test.value !== 0;
    const isAmongOthers = VoiceChat.#isAmongOthers();

    VoiceChat.#mutes.update(isAmongOthers ? clientRuntimeState.scores : null);

    // before anybody talks: a context takes a moment to start, which would cost the first word
    if (isTesting || isAmongOthers) {
      VoiceChat.#openContext();
    }

    if (VoiceChat.#capture === null && (isTesting || VoiceChat.#isListeningForVoice())) {
      void VoiceChat.#openMicrophone();
    }

    if (VoiceChat.#wasTesting && !isTesting) {
      VoiceChat.#endTest();
    }

    VoiceChat.#wasTesting = isTesting;
    VoiceChat.#play();
  }

  /** Plays what came in, and turns the game down for it. */
  static #play(): void {
    const context = VoiceChat.#context;
    const output = VoiceChat.#output;

    if (context === null || output === null) {
      return;
    }

    if (context.state !== 'running') {
      Sound.SetDucking(1);
      VoiceChat.#resume(context);
      return;
    }

    VoiceChat.#capture?.setGain(VoiceChat.micamp.value);
    output.update(VoiceChat.play.value, Number(clientStaticState.serverInfo.sv_voip_range ?? VoiceChat.#DEFAULT_RANGE));

    // for one who is far away the game stays as loud as they are quiet
    Sound.SetDucking(1 - (1 - VoiceChat.ducking.value) * output.loudest);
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
    const reason = VoiceChat.#silenceReason ?? VoiceChat.unavailableReason;

    if (reason !== null) {
      Con.Print(`You cannot talk: ${reason}.\n`);
      return;
    }

    VoiceChat.#activation.press(key);
    VoiceChat.#hasFailed = false;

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

    if (!VoiceChat.#isAllowedByServer()) {
      return 'voice chat is switched off on this server';
    }

    if (!VoiceChat.#isAmongOthers() && Number(serverInfo.sv_voip_echo ?? 0) === 0) {
      return 'nobody else is in a single player game';
    }

    return null;
  }

  /** @returns Whether the server has voice chat. */
  static #isAllowedByServer(): boolean {
    return Number(clientStaticState.serverInfo.sv_voip ?? 0) !== 0;
  }

  /** @returns Whether voice activation is on and somebody would hear it, so that the microphone has to be open. */
  static #isListeningForVoice(): boolean {
    return VoiceChat.send.value !== 0 && !VoiceChat.#hasFailed && VoiceChat.#isAmongOthers()
      && VoiceChat.#silenceReason === null && VoiceChat.unavailableReason === null;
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

      VoiceChat.#output = new VoiceOutput(context);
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
        VoiceChat.#hasFailed = true;
        VoiceChat.#activation.reset();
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

    await capture.open(VoiceChat.bitrate.value, VoiceChat.captureDevice.string);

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

  /** Goes on with another microphone, when one is open. */
  static #changeMicrophone(): void {
    if (VoiceChat.#capture === null) {
      return;
    }

    VoiceChat.#capture.close();
    VoiceChat.#capture = null;
    VoiceChat.#stopEncoding();
    void VoiceChat.#openMicrophone();
  }

  static #takeFrame(samples: Float32Array<ArrayBuffer>): void {
    const isTesting = VoiceChat.test.value !== 0;
    const byLevel = VoiceChat.send.value !== 0;
    const level = VoiceActivation.measure(samples);

    VoiceChat.#inputLevel = Math.max(level, VoiceChat.#inputLevel - VoiceChat.#LEVEL_FALL);
    VoiceChat.#activation.hear(level, { byLevel, threshold: VoiceChat.threshold.value, delay: VoiceChat.delay.value });

    // the test plays what would be sent; with the key alone that is everything, or the key would be needed in the menu
    const isWanted = isTesting ? !byLevel || VoiceChat.#activation.isOpen : VoiceChat.#isMeantForOthers();

    if (!isWanted) {
      VoiceChat.#isEncoding = false;
      VoiceChat.#keepLead(samples);
      return;
    }

    if (!VoiceChat.#isEncoding) {
      VoiceChat.#beginSentence();
    }

    VoiceChat.#capture?.encode(samples);
  }

  /**
   * Keeps a frame that is not sent, in case the next one is loud enough.
   * @param samples The frame.
   */
  static #keepLead(samples: Float32Array<ArrayBuffer>): void {
    VoiceChat.#lead.push(samples);

    if (VoiceChat.#lead.length > VoiceChat.#LEAD_FRAMES) {
      VoiceChat.#lead.shift();
    }
  }

  static #beginSentence(): void {
    VoiceChat.#isEncoding = true;
    VoiceChat.#generation = (VoiceChat.#generation + 1) & 15;
    VoiceChat.#sequence = 0;
    VoiceChat.#capture?.setBitrate(VoiceChat.bitrate.value);

    // never with the key: what was said before it was pressed is nobody's business
    if (!VoiceChat.#activation.isHeld) {
      for (const samples of VoiceChat.#lead) {
        VoiceChat.#capture?.encode(samples);
      }
    }

    VoiceChat.#lead.length = 0;
  }

  static #stopEncoding(): void {
    VoiceChat.#isEncoding = false;
    VoiceChat.#lead.length = 0;
    VoiceChat.#inputLevel = 0;
    VoiceChat.#outgoing.length = 0;
  }

  static #takePacket(payload: Uint8Array): void {
    const packet: VoicePacket = { codec: VoiceCodec.opus, generation: VoiceChat.#generation, sequence: VoiceChat.#sequence, payload };

    VoiceChat.#sequence = (VoiceChat.#sequence + 1) & 255;

    if (VoiceChat.test.value !== 0) {
      VoiceChat.#output?.takeOwn(packet);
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
    VoiceChat.#output?.silenceOwn();
    VoiceChat.#isEncoding = false;

    // in a game the microphone stays open for the next time the player talks
    if (clientStaticState.state !== clientConnectionState.connected) {
      VoiceChat.#close();
    }
  }

  /**
   * The commands `cl_voip_mute` and `cl_voip_unmute`.
   * @param player The arguments: a name, or `#` and the number `status` shows.
   * @param muted Whether to mute.
   */
  static #mute(player: readonly string[], muted: boolean): void {
    const { scores } = clientRuntimeState;

    if (player.length === 0) {
      const names = scores.filter(({ index }) => VoiceChat.IsMuted(index)).map(({ name }) => name);

      Con.Print(`Usage: ${muted ? 'cl_voip_mute' : 'cl_voip_unmute'} <player>, or # and their number\n`);
      Con.Print(`Muted: ${names.length > 0 ? names.join(', ') : 'nobody'}\n`);
      return;
    }

    const target = VoiceChat.#findPlayer(scores, player);

    if (target === null) {
      Con.Print(`There is no player ${player.join(' ')}\n`);
      return;
    }

    VoiceChat.SetMuted(target.index, muted);
    Con.Print(`${target.name} is ${muted ? 'muted' : 'not muted any more'}\n`);
  }

  static #findPlayer(scores: readonly ScoreSlot[], player: readonly string[]): ScoreSlot | null {
    const isNumber = player.length > 1 && player[0] === '#';
    const name = player.join(' ').toLowerCase();
    const isMeant = isNumber
      ? ({ index }: ScoreSlot): boolean => index === Q.atoi(player[1]) - 1
      : (candidate: ScoreSlot): boolean => candidate.name.toLowerCase() === name;

    return scores.find((candidate) => candidate.isActive && isMeant(candidate)) ?? null;
  }

  /** Ends everything that belongs to one game. */
  static #close(): void {
    VoiceChat.#activation.reset();
    VoiceChat.#capture?.close();
    VoiceChat.#capture = null;
    VoiceChat.#stopEncoding();
    VoiceChat.#hasFailed = false;
    VoiceChat.#mutes.clear();
    VoiceChat.#output?.dispose();
    VoiceChat.#output = null;
    VoiceChat.#resumedAt = -Infinity;
    VoiceChat.#context?.close().catch(() => {});
    VoiceChat.#context = null;
    Sound.SetDucking(1);
  }
}

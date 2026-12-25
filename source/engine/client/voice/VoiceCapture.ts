import OpusPacket from './OpusPacket.ts';
import { VOICE_FRAME_SAMPLES, VOICE_FRAME_SECONDS, VOICE_SAMPLE_RATE } from './VoiceFormat.ts';

/** What {@link VoiceCapture} tells its owner. */
export interface VoiceCaptureListener {
  /** The microphone heard another 20 ms. Give it to {@link VoiceCapture.encode} when it is to be sent. */
  readonly onFrame: (samples: Float32Array<ArrayBuffer>) => void;
  /** An encoded frame, in the order they were given to {@link VoiceCapture.encode}. */
  readonly onPacket: (payload: Uint8Array) => void;
  /** The capture is over, and closed: the microphone was not given out, is gone, or cannot be encoded. */
  readonly onFailure: (reason: string) => void;
}

/** The options of Opus the DOM types do not have yet. */
interface VoiceOpusConfig extends OpusEncoderConfig {
  /** What the encoder is tuned for. */
  readonly application?: 'voip' | 'audio' | 'lowdelay';
  /** What it can expect. */
  readonly signal?: 'auto' | 'music' | 'voice';
}

const MICROSECONDS = 1e6;

/**
 * The microphone: opens it, hands out what it hears in frames of 20 ms, and encodes those its owner wants to send.
 *
 * It takes no part in deciding what is sent. A capture is opened once and closed once; the next one is a new object.
 */
export default class VoiceCapture {
  readonly #context: AudioContext;
  readonly #listener: VoiceCaptureListener;
  readonly #gain: GainNode;

  #stream: MediaStream | null = null;
  #source: MediaStreamAudioSourceNode | null = null;
  #worklet: AudioWorkletNode | null = null;
  #encoder: AudioEncoder | null = null;
  #config: AudioEncoderConfig | null = null;

  /** Frames encoded so far, for the timestamps. */
  #encodedFrames = 0;
  #isOpen = false;
  #isClosed = false;

  /**
   * @param context The context the microphone is heard in, at {@link VOICE_SAMPLE_RATE}.
   * @param listener Who gets the frames and the packets.
   */
  constructor(context: AudioContext, listener: VoiceCaptureListener) {
    this.#context = context;
    this.#listener = listener;
    this.#gain = context.createGain();
  }

  /** @returns Why this browser or this page cannot open a microphone, `null` when it can. */
  static get unavailableReason(): string | null {
    // both are only there on secure pages, so this has to come first
    if (!globalThis.isSecureContext) {
      return 'the browser gives out the microphone on secure pages (https) only';
    }

    if (typeof AudioEncoder === 'undefined' || navigator.mediaDevices === undefined) {
      return 'this browser cannot encode voice';
    }

    return null;
  }

  /** @returns Whether the microphone is open and its frames are coming. */
  get isOpen(): boolean {
    return this.#isOpen;
  }

  /**
   * Asks the browser for the microphone, which may ask the player, and starts listening. A failure goes to
   * {@link VoiceCaptureListener.onFailure}.
   * @param bitrate Bits a second.
   * @param device The `deviceId` of the microphone, empty for the browser's choice. One that is not there any more is
   * replaced by the browser's choice as well.
   */
  async open(bitrate: number, device: string): Promise<void> {
    try {
      await this.#open(bitrate, device);
    } catch (error) {
      this.#fail(VoiceCapture.#describe(error as Error));
    }
  }

  /**
   * Encodes a frame. Its packet comes a moment later.
   * @param samples The frame, as {@link VoiceCaptureListener.onFrame} brought it.
   */
  encode(samples: Float32Array<ArrayBuffer>): void {
    if (this.#encoder === null) {
      return;
    }

    const audio = new AudioData({
      format: 'f32-planar',
      sampleRate: VOICE_SAMPLE_RATE,
      numberOfFrames: samples.length,
      numberOfChannels: 1,
      timestamp: Math.round(this.#encodedFrames * VOICE_FRAME_SECONDS * MICROSECONDS),
      data: samples,
    });

    this.#encodedFrames++;
    this.#encoder.encode(audio);
    audio.close();
  }

  /**
   * Changes how much of the line the voice takes.
   * @param bitrate Bits a second.
   */
  setBitrate(bitrate: number): void {
    if (this.#encoder === null || this.#config === null || this.#config.bitrate === bitrate) {
      return;
    }

    this.#config = { ...this.#config, bitrate };
    this.#encoder.configure(this.#config);
  }

  /**
   * Changes how much the microphone is amplified.
   * @param gain The factor.
   */
  setGain(gain: number): void {
    // a write to a context that does not run stays in its list for good, see `Channel.updateVol`
    if (this.#context.state === 'running' && this.#gain.gain.value !== Math.fround(gain)) {
      this.#gain.gain.value = gain;
    }
  }

  /** Lets go of the microphone; the browser's recording sign goes away. */
  close(): void {
    this.#isClosed = true;
    this.#isOpen = false;

    for (const track of this.#stream?.getTracks() ?? []) {
      track.onended = null;
      track.stop();
    }

    if (this.#worklet !== null) {
      this.#worklet.port.onmessage = null;
      this.#worklet.port.close();
    }

    this.#source?.disconnect();
    this.#gain.disconnect();

    if (this.#encoder !== null && this.#encoder.state !== 'closed') {
      this.#encoder.close();
    }

    this.#stream = null;
    this.#source = null;
    this.#worklet = null;
    this.#encoder = null;
  }

  async #open(bitrate: number, device: string): Promise<void> {
    if (this.#isClosed) {
      return;
    }

    const config = await VoiceCapture.#findConfig(bitrate);

    if (config === null) {
      this.#fail('this browser cannot encode Opus');
      return;
    }

    const stream = await VoiceCapture.#request(device);

    // the player may have left the game while the browser asked
    if (this.#isClosed) {
      for (const track of stream.getTracks()) {
        track.stop();
      }

      return;
    }

    this.#stream = stream;

    for (const track of stream.getTracks()) {
      track.onended = () => { this.#fail('the microphone is gone'); };
    }

    // imported when it is needed, because the file itself only runs in the audio thread
    const { default: workletUrl } = await import('./VoiceCaptureWorklet.ts?worker&url');

    await this.#context.audioWorklet.addModule(workletUrl);

    if (this.#isClosed) {
      return;
    }

    this.#startEncoder(config);
    this.#connect(stream);
    this.#isOpen = true;
  }

  #startEncoder(config: AudioEncoderConfig): void {
    this.#encoder = new AudioEncoder({
      output: (chunk) => { this.#takePacket(chunk); },
      error: (error) => { this.#fail(error.message); },
    });
    this.#config = config;
    this.#encoder.configure(config);
  }

  #connect(stream: MediaStream): void {
    this.#worklet = new AudioWorkletNode(this.#context, 'voice-capture', {
      numberOfInputs: 1,
      numberOfOutputs: 0,
      channelCount: 1,
      channelCountMode: 'explicit',
    });
    this.#worklet.port.onmessage = (event: MessageEvent<Float32Array<ArrayBuffer>>) => { this.#listener.onFrame(event.data); };
    this.#source = this.#context.createMediaStreamSource(stream);
    this.#source.connect(this.#gain);
    this.#gain.connect(this.#worklet);
  }

  /**
   * Passes a packet on. An encoder that makes packets of another length is of no use: every packet counts as 20 ms, so what
   * it says would be torn apart or piled up on the other side.
   * @param chunk What the encoder made.
   */
  #takePacket(chunk: EncodedAudioChunk): void {
    if (this.#isClosed) {
      return;
    }

    const payload = new Uint8Array(chunk.byteLength);

    chunk.copyTo(payload);

    const duration = OpusPacket.duration(payload);

    if (duration !== VOICE_FRAME_SECONDS * 1000) {
      this.#fail(`this browser's encoder makes packets of ${duration} ms, not ${VOICE_FRAME_SECONDS * 1000}`);
      return;
    }

    this.#listener.onPacket(payload);
  }

  #fail(reason: string): void {
    if (this.#isClosed) {
      return;
    }

    this.close();
    this.#listener.onFailure(reason);
  }

  /**
   * Finds a way to have the browser encode voice, from the one made for it to the plain one.
   * @param bitrate Bits a second.
   * @returns The configuration, `null` when there is none.
   */
  static async #findConfig(bitrate: number): Promise<AudioEncoderConfig | null> {
    const plain: AudioEncoderConfig = { codec: 'opus', sampleRate: VOICE_SAMPLE_RATE, numberOfChannels: 1, bitrate };
    const frame: OpusEncoderConfig = { frameDuration: (VOICE_FRAME_SAMPLES / VOICE_SAMPLE_RATE) * MICROSECONDS };
    const voice: VoiceOpusConfig = { ...frame, application: 'voip', signal: 'voice' };

    for (const config of [{ ...plain, opus: voice }, { ...plain, opus: frame }, plain]) {
      try {
        const { supported } = await AudioEncoder.isConfigSupported(config);

        if (supported === true) {
          return config;
        }
      } catch {
        // an option the browser does not know can also be an error; the next configuration has fewer
      }
    }

    return null;
  }

  /**
   * Asks the browser for a microphone.
   * @param device The one the player chose, empty for none.
   * @returns What it hears.
   */
  static async #request(device: string): Promise<MediaStream> {
    const audio: MediaTrackConstraints = { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true };

    if (device !== '') {
      try {
        // not `ideal`: Chromium opens the default one then, whatever is asked for
        return await navigator.mediaDevices.getUserMedia({ audio: { ...audio, deviceId: { exact: device } } });
      } catch (error) {
        if ((error as Error).name !== 'OverconstrainedError') {
          throw error;
        }
      }
    }

    return navigator.mediaDevices.getUserMedia({ audio });
  }

  static #describe(error: Error): string {
    switch (error.name) {
      case 'NotAllowedError':
        return 'the browser was not allowed to use the microphone';

      case 'NotFoundError':
        return 'there is no microphone';

      case 'NotReadableError':
        return 'the microphone is in use or does not answer';

      default:
        return `${error.name}: ${error.message}`;
    }
  }
}

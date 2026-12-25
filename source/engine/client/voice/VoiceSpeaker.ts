import type { VoicePacket } from '../../network/VoiceMessage.ts';
import { VOICE_FRAME_SECONDS, VOICE_SAMPLE_RATE } from './VoiceFormat.ts';
import VoiceJitterBuffer from './VoiceJitterBuffer.ts';

/** Seconds a voice takes to come in and to go away around a gap, against the click a cut makes. */
const FADE_SECONDS = 0.005;

/**
 * One player who talks: puts their packets in order, decodes them and plays them one behind the other.
 */
export default class VoiceSpeaker {
  readonly #context: AudioContext;
  /** Is at zero wherever there is nothing to play. */
  readonly #fade: GainNode;
  readonly #buffer = new VoiceJitterBuffer();
  /** What is scheduled or playing. */
  readonly #sources = new Set<AudioBufferSourceNode>();
  /** When the sound of each packet that is being decoded is heard, oldest first: the decoder keeps the order. */
  readonly #decoding: number[] = [];

  #decoder: AudioDecoder | null = null;
  #decodedPackets = 0;

  /** When the last scheduled sound ends. */
  #end = -Infinity;

  /**
   * @param context The context it is heard in, at {@link VOICE_SAMPLE_RATE}.
   * @param destination Where the sound goes.
   */
  constructor(context: AudioContext, destination: AudioNode) {
    this.#context = context;
    this.#fade = context.createGain();
    this.#fade.connect(destination);
  }

  /** @returns Whether there is sound to be heard, now or in a moment. */
  get isTalking(): boolean {
    return this.#context.currentTime < this.#end;
  }

  /**
   * Takes a packet from the network. It is heard after the next {@link VoiceSpeaker.update}.
   * @param packet The packet.
   */
  take(packet: VoicePacket): void {
    this.#buffer.take(packet, this.#context.currentTime);
  }

  /** Decodes what is due. Called once per frame, while the context runs. */
  update(): void {
    for (const { payload, time } of this.#buffer.release(this.#context.currentTime)) {
      this.#decode(payload, time);
    }
  }

  /** Silences the player for good. */
  dispose(): void {
    for (const source of this.#sources) {
      source.onended = null;
      source.stop();
      source.disconnect();
    }

    this.#sources.clear();
    this.#closeDecoder();
    this.#fade.disconnect();
  }

  #decode(payload: Uint8Array, time: number): void {
    this.#decoder ??= this.#createDecoder();
    this.#decoding.push(time);
    this.#decoder.decode(new EncodedAudioChunk({
      type: 'key',
      // The decoder's own count, it does not know of lost packets. When the sound is heard comes from `#decoding`.
      timestamp: Math.round(this.#decodedPackets++ * VOICE_FRAME_SECONDS * 1e6),
      data: payload as Uint8Array<ArrayBuffer>,
    }));
  }

  #createDecoder(): AudioDecoder {
    const decoder = new AudioDecoder({
      output: (audio) => {
        this.#takeSound(audio);
        audio.close();
      },
      // Anybody can send a broken packet. The decoder is closed then, and the next packet gets a new one.
      error: (error) => {
        console.warn('VoiceSpeaker: a packet could not be decoded', error);
        this.#closeDecoder();
      },
    });

    decoder.configure({ codec: 'opus', sampleRate: VOICE_SAMPLE_RATE, numberOfChannels: 1 });

    return decoder;
  }

  #closeDecoder(): void {
    if (this.#decoder !== null && this.#decoder.state !== 'closed') {
      this.#decoder.close();
    }

    this.#decoder = null;
    this.#decoding.length = 0;
  }

  #takeSound(audio: AudioData): void {
    const time = this.#decoding.shift();

    if (time === undefined) {
      return;
    }

    const buffer = this.#context.createBuffer(1, audio.numberOfFrames, audio.sampleRate);

    audio.copyTo(buffer.getChannelData(0), { planeIndex: 0, format: 'f32-planar' });
    this.#schedule(buffer, time);
  }

  /**
   * Plays a piece of sound at its time, and what is left of it when that has passed.
   * @param buffer The sound.
   * @param time When it starts.
   */
  #schedule(buffer: AudioBuffer, time: number): void {
    const now = this.#context.currentTime;
    const end = time + buffer.duration;

    if (end <= now) {
      return;
    }

    const start = Math.max(time, now);
    const source = this.#context.createBufferSource();

    source.buffer = buffer;
    source.connect(this.#fade);
    source.onended = () => {
      source.disconnect();
      this.#sources.delete(source);
    };
    source.start(start, start - time);
    this.#sources.add(source);
    this.#fadeAround(start, end, now);
    this.#end = end;
  }

  /**
   * Fades the voice out at the end of each piece, and takes that back once another one follows without a gap.
   * @param start When the piece starts.
   * @param end When it ends.
   * @param now The time.
   */
  #fadeAround(start: number, end: number, now: number): void {
    const { gain } = this.#fade;
    const fadeOut = this.#end - FADE_SECONDS;
    const follows = Math.abs(start - this.#end) < 1 / VOICE_SAMPLE_RATE && now < fadeOut;

    if (follows) {
      gain.cancelScheduledValues(fadeOut);
    } else {
      gain.setValueAtTime(0, start);
      gain.linearRampToValueAtTime(1, start + FADE_SECONDS);
    }

    gain.setValueAtTime(1, Math.max(end - FADE_SECONDS, start + FADE_SECONDS));
    gain.linearRampToValueAtTime(0, end);
  }
}

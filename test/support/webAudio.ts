import { installGlobals } from './globals.ts';

/** One entry of an audio parameter's automation. */
interface AutomationEvent {
  readonly type: 'set' | 'ramp' | 'target';
  readonly value: number;
  readonly time: number;
  /** Of a `target`: seconds until about two thirds of the way are done. */
  readonly constant?: number;
}

/** An `AudioParam` that knows what its automation makes of it at any time. */
export class FakeAudioParam {
  #events: AutomationEvent[] = [];

  constructor(public value = 1) {}

  setValueAtTime(value: number, time: number): void {
    this.#add({ type: 'set', value, time });
  }

  linearRampToValueAtTime(value: number, time: number): void {
    this.#add({ type: 'ramp', value, time });
  }

  setTargetAtTime(value: number, time: number, constant: number): void {
    this.#add({ type: 'target', value, time, constant });
  }

  cancelScheduledValues(time: number): void {
    this.#events = this.#events.filter((event) => event.time < time);
  }

  /**
   * What the parameter is at a time, by the rules of the Web Audio specification.
   * @param time The time.
   * @returns The value.
   */
  valueAt(time: number): number {
    let value = this.value;
    let since = 0;
    let approach: AutomationEvent | null = null;
    const valueUntil = (end: number): number => (approach === null
      ? value
      : approach.value + (value - approach.value) * Math.exp(-(end - since) / approach.constant!));

    for (const event of this.#events) {
      if (event.time > time) {
        return event.type === 'ramp' ? value + (event.value - value) * (time - since) / (event.time - since) : valueUntil(time);
      }

      value = event.type === 'target' ? valueUntil(event.time) : event.value;
      approach = event.type === 'target' ? event : null;
      since = event.time;
    }

    return valueUntil(time);
  }

  #add(event: AutomationEvent): void {
    this.#events.push(event);
    this.#events.sort((one, other) => one.time - other.time);
  }
}

/** Any node of the audio graph. */
class FakeAudioNode {
  isConnected = false;
  readonly gain = new FakeAudioParam();
  readonly pan = new FakeAudioParam(0);

  connect(): void {
    this.isConnected = true;
  }

  disconnect(): void {
    this.isConnected = false;
  }
}

/** A piece of sound on its way to the loudspeakers. */
export class FakeBufferSource extends FakeAudioNode {
  buffer: { readonly duration: number } | null = null;
  onended: (() => void) | null = null;
  startTime = NaN;
  offset = 0;
  isStopped = false;

  start(time: number, offset = 0): void {
    this.startTime = time;
    this.offset = offset;
  }

  stop(): void {
    this.isStopped = true;
  }
}

/** The audio context of a page, with a clock the test sets. */
export class FakeAudioContext {
  /** Every context that was created since {@link installWebAudio}. */
  static created: FakeAudioContext[] = [];

  state: 'running' | 'suspended' | 'closed' = 'running';
  currentTime = 0;
  readonly destination = new FakeAudioNode();
  readonly gains: FakeAudioNode[] = [];
  readonly panners: FakeAudioNode[] = [];
  readonly sources: FakeBufferSource[] = [];
  readonly audioWorklet = { addModule: (): Promise<void> => Promise.resolve() };

  constructor() {
    FakeAudioContext.created.push(this);
  }

  createGain(): FakeAudioNode {
    const gain = new FakeAudioNode();

    this.gains.push(gain);

    return gain;
  }

  createStereoPanner(): FakeAudioNode {
    const panner = new FakeAudioNode();

    this.panners.push(panner);

    return panner;
  }

  createMediaStreamSource(): FakeAudioNode {
    return new FakeAudioNode();
  }

  createBuffer(_channels: number, length: number, sampleRate: number): { readonly duration: number; readonly getChannelData: () => Float32Array } {
    const samples = new Float32Array(length);

    return { duration: length / sampleRate, getChannelData: () => samples };
  }

  createBufferSource(): FakeBufferSource {
    const source = new FakeBufferSource();

    this.sources.push(source);

    return source;
  }

  resume(): Promise<void> {
    this.state = 'running';

    return Promise.resolve();
  }

  close(): Promise<void> {
    this.state = 'closed';

    return Promise.resolve();
  }
}

/** The node of an audio worklet, whose processor the test plays. */
export class FakeWorkletNode extends FakeAudioNode {
  static latest: FakeWorkletNode | null = null;

  readonly port = { onmessage: null as ((event: { readonly data: Float32Array }) => void) | null, close(): void {} };

  constructor() {
    super();
    FakeWorkletNode.latest = this;
  }

  /**
   * Lets the microphone hear 20 ms, if it is open.
   * @param level How loud, 0 to 1.
   */
  hear(level = 0.5): void {
    this.port.onmessage?.({ data: new Float32Array(960).fill(level) });
  }
}

interface CodecCallbacks<TOutput> {
  readonly output: (output: TOutput) => void;
  readonly error: (error: Error) => void;
}

/** An encoder that answers every frame at once with a packet of the bytes in {@link FakeAudioEncoder.packet}. */
export class FakeAudioEncoder {
  /** The first byte says 20 ms of speech in one frame (configuration 9). */
  static packet: Uint8Array = new Uint8Array([9 << 3, 1, 2, 3]);
  static configs: Array<{ readonly bitrate: number }> = [];
  /** Whether it takes the options of Opus; one that does not throws, as WebCodecs does for a value it does not know. */
  static takesOptions = true;

  state = 'configured';
  readonly #callbacks: CodecCallbacks<unknown>;

  constructor(callbacks: CodecCallbacks<unknown>) {
    this.#callbacks = callbacks;
  }

  static isConfigSupported(config: { readonly opus?: object }): Promise<{ readonly supported: boolean }> {
    return config.opus !== undefined && !FakeAudioEncoder.takesOptions
      ? Promise.reject(new TypeError('unknown option'))
      : Promise.resolve({ supported: true });
  }

  configure(config: { readonly bitrate: number }): void {
    FakeAudioEncoder.configs.push(config);
  }

  encode(): void {
    const { packet } = FakeAudioEncoder;

    this.#callbacks.output({ byteLength: packet.length, copyTo(target: Uint8Array) { target.set(packet); } });
  }

  close(): void {
    this.state = 'closed';
  }
}

/** A decoder that answers every packet at once with 20 ms of sound, and breaks at one that starts with 0xff. */
export class FakeAudioDecoder {
  static created = 0;

  state = 'configured';
  readonly #callbacks: CodecCallbacks<unknown>;

  constructor(callbacks: CodecCallbacks<unknown>) {
    this.#callbacks = callbacks;
    FakeAudioDecoder.created++;
  }

  configure(): void {}

  decode(chunk: { readonly data: Uint8Array }): void {
    if (chunk.data[0] === 0xff) {
      this.state = 'closed';
      this.#callbacks.error(new Error('broken packet'));
      return;
    }

    this.#callbacks.output({ numberOfFrames: 960, sampleRate: 48000, copyTo(): void {}, close(): void {} });
  }

  close(): void {
    this.state = 'closed';
  }
}

/** One track of a microphone. */
export class FakeTrack {
  onended: (() => void) | null = null;
  isStopped = false;

  stop(): void {
    this.isStopped = true;
  }
}

/** The microphone of a page: whether the browser gives it out, and what became of it. */
export class FakeMicrophone {
  readonly tracks: FakeTrack[] = [];
  /** What `navigator.permissions` says. */
  permission: 'granted' | 'prompt' = 'granted';
  /** Set to have the browser refuse. */
  error: Error | null = null;
  /** The constraints of the last request. There is one device, `a`. */
  requested: MediaTrackConstraints = {};
  /** Set to keep the browser asking until it settles. */
  answer: Promise<void> = Promise.resolve();

  enumerateDevices(): Promise<Array<{ readonly kind: string; readonly deviceId: string; readonly label: string }>> {
    return Promise.resolve([
      { kind: 'audioinput', deviceId: 'a', label: 'Headset' },
      { kind: 'audiooutput', deviceId: 'b', label: 'Loudspeakers' },
    ]);
  }

  async getUserMedia({ audio }: { readonly audio: MediaTrackConstraints }): Promise<{ readonly getTracks: () => FakeTrack[] }> {
    this.requested = audio;
    await this.answer;

    const { exact } = (audio.deviceId ?? {}) as ConstrainDOMStringParameters;

    if (exact !== undefined && exact !== 'a') {
      throw Object.assign(new Error('no such device'), { name: 'OverconstrainedError' });
    }

    if (this.error !== null) {
      throw this.error;
    }

    const track = new FakeTrack();

    this.tracks.push(track);

    return { getTracks: () => [track] };
  }
}

/** Takes the place of `AudioData` and `EncodedAudioChunk`: keeps what it is given. */
class FakeMediaChunk {
  constructor(init: object) {
    Object.assign(this, init);
  }

  close(): void {}
}

/**
 * Gives the test a page with a microphone, loudspeakers and an Opus codec.
 * @param microphone The microphone.
 * @returns A function that takes it all away again.
 */
export function installWebAudio(microphone: FakeMicrophone): () => void {
  FakeAudioContext.created = [];
  FakeWorkletNode.latest = null;
  FakeAudioEncoder.packet = new Uint8Array([9 << 3, 1, 2, 3]);
  FakeAudioEncoder.configs = [];
  FakeAudioEncoder.takesOptions = true;
  FakeAudioDecoder.created = 0;

  return installGlobals({
    isSecureContext: true,
    AudioContext: FakeAudioContext,
    AudioWorkletNode: FakeWorkletNode,
    AudioEncoder: FakeAudioEncoder,
    AudioDecoder: FakeAudioDecoder,
    AudioData: FakeMediaChunk,
    EncodedAudioChunk: FakeMediaChunk,
    // what the worklet's own file needs: without Vite its import runs it
    AudioWorkletProcessor: class {},
    registerProcessor(): void {},
    navigator: {
      mediaDevices: microphone,
      permissions: { query: () => Promise.resolve({ state: microphone.permission }) },
    },
  });
}

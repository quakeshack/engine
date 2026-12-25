import { VOICE_FRAME_SAMPLES } from './VoiceFormat.ts';

/* This file runs in the audio thread. Import it only as `./VoiceCaptureWorklet.ts?worker&url`, see `VoiceCapture`. */

/** What of the audio worklet's global scope is used here, the DOM types leave it out. */
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;

/** Cuts what the microphone hears into frames as long as a voice packet and posts each to the page. */
class VoiceCaptureProcessor extends AudioWorkletProcessor {
  #frame = new Float32Array(VOICE_FRAME_SAMPLES);

  /** How many samples of the frame are filled. */
  #filled = 0;

  /**
   * Called by the browser for every 128 samples.
   * @param inputs The channels of each input: there is one input, with one channel.
   * @returns True, the node lives until it is disconnected.
   */
  process(inputs: Float32Array[][]): boolean {
    const samples = inputs[0]?.[0];

    if (samples === undefined) {
      return true;
    }

    let read = 0;

    while (read < samples.length) {
      const count = Math.min(samples.length - read, VOICE_FRAME_SAMPLES - this.#filled);

      this.#frame.set(samples.subarray(read, read + count), this.#filled);
      this.#filled += count;
      read += count;

      if (this.#filled === VOICE_FRAME_SAMPLES) {
        // handed over, not copied
        this.port.postMessage(this.#frame, [this.#frame.buffer]);
        this.#frame = new Float32Array(VOICE_FRAME_SAMPLES);
        this.#filled = 0;
      }
    }

    return true;
  }
}

registerProcessor('voice-capture', VoiceCaptureProcessor);

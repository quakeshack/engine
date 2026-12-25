/** The one form voice has on its way between the players: Opus, 48 kHz mono, 20 ms to a packet. */

/** Samples a second, of the microphone, the codec and the audio context alike. */
export const VOICE_SAMPLE_RATE = 48000;

/** Samples in a packet. */
export const VOICE_FRAME_SAMPLES = 960;

/** Seconds in a packet. A sequence number counts these. */
export const VOICE_FRAME_SECONDS = VOICE_FRAME_SAMPLES / VOICE_SAMPLE_RATE;

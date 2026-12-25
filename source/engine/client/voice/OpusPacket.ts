/** Milliseconds of a frame by the lower two bits of the configuration, for the speech codec (SILK). */
const SPEECH_FRAMES: readonly number[] = [10, 20, 40, 60];

/** Milliseconds of a frame by the lowest bit of the configuration, for both codecs together. */
const HYBRID_FRAMES: readonly number[] = [10, 20];

/** Milliseconds of a frame by the lower two bits of the configuration, for the music codec (CELT). */
const MUSIC_FRAMES: readonly number[] = [2.5, 5, 10, 20];

/** Reads what an Opus packet says about itself (RFC 6716, section 3). */
export default class OpusPacket {
  /**
   * How much sound a packet holds. A sequence number stands for 20 ms, so an encoder that packs more or less into a packet
   * would put everything after it in the wrong place.
   * @param packet The packet.
   * @returns Milliseconds, 0 for a packet without sound.
   */
  static duration(packet: Uint8Array): number {
    if (packet.length === 0) {
      return 0;
    }

    return OpusPacket.#frameDuration(packet[0] >> 3) * OpusPacket.#frameCount(packet);
  }

  static #frameDuration(configuration: number): number {
    if (configuration < 12) {
      return SPEECH_FRAMES[configuration & 3];
    }

    return configuration < 16 ? HYBRID_FRAMES[configuration & 1] : MUSIC_FRAMES[configuration & 3];
  }

  static #frameCount(packet: Uint8Array): number {
    switch (packet[0] & 3) {
      case 0:
        return 1;

      case 3:
        return packet.length > 1 ? packet[1] & 63 : 0;

      default:
        return 2;
    }
  }
}

import type { VoicePacket } from '../../network/VoiceMessage.ts';
import type Vector from '../../../shared/Vector.ts';
import VoiceSpeaker from './VoiceSpeaker.ts';

/** The voices the player hears: everybody who has talked in this game, and their own while they test it. */
export default class VoiceOutput {
  readonly #context: AudioContext;
  /** All voices go through here, on to the loudspeakers. */
  readonly #gain: GainNode;
  readonly #speakers = new Map<number, VoiceSpeaker>();
  #self: VoiceSpeaker | null = null;

  /** @param context The context they are heard in. */
  constructor(context: AudioContext) {
    this.#context = context;
    this.#gain = context.createGain();
    this.#gain.connect(context.destination);
  }

  /** @returns How loud the loudest of the others is right now, 0 to 1. */
  get loudest(): number {
    let loudest = 0;

    for (const speaker of this.#speakers.values()) {
      if (speaker.isTalking) {
        loudest = Math.max(loudest, speaker.volume);
      }
    }

    return loudest;
  }

  /**
   * Walks the others who can be heard right now.
   * @yields The slot of each.
   */
  *iterateAudible(): Generator<number, void, void> {
    for (const [slot, speaker] of this.#speakers) {
      if (speaker.isAudible) {
        yield slot;
      }
    }
  }

  /**
   * Takes a packet of another player.
   * @param slot Their slot.
   * @param packet The packet.
   * @param origin Where it comes from, `null` for everywhere.
   */
  take(slot: number, packet: VoicePacket, origin: Vector | null): void {
    let speaker = this.#speakers.get(slot);

    if (speaker === undefined) {
      speaker = new VoiceSpeaker(this.#context, this.#gain);
      this.#speakers.set(slot, speaker);
    }

    speaker.take(packet, origin);
  }

  /**
   * Takes a packet of the player themselves, for the test.
   * @param packet The packet.
   */
  takeOwn(packet: VoicePacket): void {
    this.#self ??= new VoiceSpeaker(this.#context, this.#gain);
    this.#self.take(packet, null);
  }

  /** Ends the test: the player's own voice is silent at once. */
  silenceOwn(): void {
    this.#self?.dispose();
    this.#self = null;
  }

  /**
   * Silences one player at once.
   * @param slot Their slot.
   */
  silence(slot: number): void {
    this.#speakers.get(slot)?.dispose();
    this.#speakers.delete(slot);
  }

  /**
   * Plays what came in. Called once per frame, while the context runs.
   * @param volume The volume of all of them.
   * @param range How far a voice from somewhere carries, in units.
   */
  update(volume: number, range: number): void {
    // compared in single precision, which is what the parameter keeps
    if (this.#gain.gain.value !== Math.fround(volume)) {
      this.#gain.gain.value = volume;
    }

    this.#self?.update(range);

    for (const speaker of this.#speakers.values()) {
      speaker.update(range);
    }
  }

  /** Silences everybody for good. */
  dispose(): void {
    this.silenceOwn();

    for (const speaker of this.#speakers.values()) {
      speaker.dispose();
    }

    this.#speakers.clear();
    this.#gain.disconnect();
  }
}

import type { SzBuffer } from './MSG.ts';
import * as Protocol from './Protocol.ts';

/** A `clc.move` message, as the server reads it. */
export interface Moves {
  /** The sequence of the newest command, 0 to 255; the ones before it have the sequences before it. */
  readonly sequence: number;
  /** The commands, oldest first. */
  readonly commands: readonly Protocol.UserCmd[];
}

/**
 * `clc.move`: the newest command of a client and the ones right before it, which the server runs only when the messages
 * that carried them first are lost (QuakeWorld's way, since protocol 49). The commands have an 8-bit sequence that wraps,
 * so two of them are only ever compared with {@link MoveMessage.distance}: 127 commands ahead is the furthest that is
 * still newer. Each command goes as the difference to the one before it, the first as the difference to an empty one.
 */
export class MoveMessage {
  /** How many commands a message carries at most, the newest one included: two lost messages in a row cost nothing. */
  static readonly MAX_COMMANDS = 3;

  /** The most bytes {@link MoveMessage.write} writes, its `clc` byte included. */
  static readonly MAX_SIZE = 3 + MoveMessage.MAX_COMMANDS * 16;

  /**
   * The sequence after another one.
   * @param sequence A sequence.
   * @param steps How many commands further, negative for earlier ones.
   * @returns The sequence, wrapped into 8 bits.
   */
  static advance(sequence: number, steps = 1): number {
    return (sequence + steps) & 0xff;
  }

  /**
   * How many commands lie between two sequences, across the wrap.
   * @param sequence A sequence.
   * @param reference The sequence to measure from.
   * @returns Positive when `sequence` is newer than `reference`, 0 for the same one, negative when it is older.
   */
  static distance(sequence: number, reference: number): number {
    return ((sequence - reference) << 24) >> 24;
  }

  /**
   * Writes a whole `clc.move`, its `clc` byte first.
   * @param message Where to write, with room for {@link MoveMessage.MAX_SIZE} bytes.
   * @param moves One to {@link MoveMessage.MAX_COMMANDS} commands and the sequence of the last.
   */
  static write(message: SzBuffer, moves: Moves): void {
    const { sequence, commands } = moves;

    console.assert(commands.length >= 1 && commands.length <= MoveMessage.MAX_COMMANDS, 'number of commands out of range', commands.length);

    message.writeByte(Protocol.clc.move);
    message.writeByte(sequence);
    message.writeByte(commands.length);

    let previous = new Protocol.UserCmd();

    for (const command of commands) {
      message.writeDeltaUsercmd(previous, command);
      previous = command;
    }
  }

  /**
   * Reads a `clc.move` after its `clc` byte.
   * @param message Where to read from.
   * @returns The commands, `null` when the message is malformed or cut off.
   */
  static read(message: SzBuffer): Moves | null {
    const sequence = message.readByte();
    const count = message.readByte();

    if (count < 1 || count > MoveMessage.MAX_COMMANDS) {
      return null;
    }

    const commands: Protocol.UserCmd[] = [];
    let previous = new Protocol.UserCmd();

    for (let index = 0; index < count; index++) {
      previous = message.readDeltaUsercmd(previous);
      commands.push(previous);
    }

    return message.badread ? null : { sequence, commands };
  }
}

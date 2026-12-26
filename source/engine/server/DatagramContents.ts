/** Which fields of an entity an update carries, as it says so itself. */
export class EntityDeltaFields {
  /** `Protocol.u` bits. */
  bits = 0;
  /** `Protocol.sequenceField` bits. */
  sequenceFields = 0;
  /** The game's own fields, a bit for each of its class's `clientEntityFields`. */
  gameFields = 0;

  /** Empties the selection. */
  clear(): void {
    this.bits = 0;
    this.sequenceFields = 0;
    this.gameFields = 0;
  }
}

/**
 * What a datagram to a client carried of the state that is sent once, when it changes: enough to send it again, with the
 * values of that later moment, when the datagram is lost (`PendingResends`). Everything else in a datagram is either
 * whole in each of them or not made up for.
 */
export class DatagramContents {
  /** Numbers an entity takes in {@link DatagramContents.#entities}. */
  static readonly #ENTITY_STRIDE = 4;

  /** Per entity its number and its {@link EntityDeltaFields}, flat: a datagram can carry a thousand of them. */
  readonly #entities: number[] = [];

  /** The `clientdata` fields, a bit for each of `clientdataFields`. */
  clientdataFields = 0;

  /** The serial of the `svc.setangle`, `null` when there was none. */
  turnSerial: number | null = null;

  /**
   * Notes an entity update.
   * @param edictNumber The entity.
   * @param fields What the update carries of it; copied.
   */
  addEntity(edictNumber: number, fields: Readonly<EntityDeltaFields>): void {
    this.#entities.push(edictNumber, fields.bits, fields.sequenceFields, fields.gameFields);
  }

  /**
   * Hands out every entity update.
   * @param callback Called with the entity and what the update carried of it.
   */
  forEachEntity(callback: (edictNumber: number, bits: number, sequenceFields: number, gameFields: number) => void): void {
    const entities = this.#entities;

    for (let index = 0; index < entities.length; index += DatagramContents.#ENTITY_STRIDE) {
      callback(entities[index], entities[index + 1], entities[index + 2], entities[index + 3]);
    }
  }

  /** Empties it for the next datagram. */
  clear(): void {
    this.#entities.length = 0;
    this.clientdataFields = 0;
    this.turnSerial = null;
  }
}

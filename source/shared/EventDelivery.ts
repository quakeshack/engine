/** How a client event gets to the clients: what it costs to lose it decides. */
export enum EventDelivery {
  /**
   * Arrives once and in the order the events were sent in, maybe a message later than the entity updates of its frame:
   * for state the client keeps (a counter, a phase of the game) and for what the player has to read.
   */
  reliable,
  /** Sent once, in front of the entity updates of the next datagram, and gone with it: for what is over in a moment. */
  expedited,
  /** Sent once, behind the entity updates, and the first thing dropped from a full datagram: for effects in the world. */
  effect,
}

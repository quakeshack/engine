/**
 * Hints a server gives with each model of its precache list, sent to the clients in the `serverdata` message
 * (one byte after every model name, since protocol 43). A flag only saves work, a client that ignored it would
 * still see the same model.
 */
export enum ModelPrecacheFlags {
  none = 0,
  /** The model has no sidecar file (`<model>.json`), so nobody needs to look for it. */
  noSidecar = 1 << 0,
  /**
   * The model's skins get each player's shirt and pants colors (Quake's palette rows 1 and 6), for the models players
   * wear. Player updates leave out the model index of a player wearing one (`PF_MODEL`).
   */
  playerColors = 1 << 1,
}

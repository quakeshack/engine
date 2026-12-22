/**
 * Name of this fun project.
 */
export const productName = 'QuakeShack';

/**
 * Version string.
 */
export const productVersion = '2.0.0-dev';

/**
 * Default game directory.
 */
export const defaultGame = 'id1';

/**
 * Default base directory.
 */
export const defaultBasedir = 'id1';

/**
 * Engine limitations.
 */
export const limits = Object.freeze({
  edicts: 64,
  clients: 32,
  dlights: 32,
  lightstyles: 64,
  beams: 24,
  entities: 1024,
});

/**
 * High-level client connection states.
 */
export enum clientConnectionState {
  disconnected = 0,
  connecting = 1,
  connected = 2,
}

/**
 * Version used for savegames. Bumped to 3 when `SavegameState` gained `clientEntities`
 * (persistent client-only entity save/load, `ClientEntities.serialize()`/`deserialize()`).
 */
export const gamestateVersion = 3;

import type { GameModuleIdentification, GameModuleInterface } from '../../shared/GameInterfaces.ts';

import { gameCapabilities } from '../../shared/Defs.ts';
import type { ServerEngineAPI } from '../server/ServerEngineAPI.ts';
import Con from './Console.ts';
import type COM from './Com.ts';
import { SysError } from './Errors.ts';

// The module contract lives in shared/ so game code can check itself against it without importing the engine.
export type { GameModuleIdentification, GameModuleInterface } from '../../shared/GameInterfaces.ts';

interface GameModuleContractCandidate {
  readonly identification?: unknown;
  readonly ServerGameAPI?: unknown;
  readonly ClientGameAPI?: unknown;
}

type GameModuleLoader = () => Promise<GameModuleInterface>;

const supportedGameModuleCapabilities = new Set<string>(Object.values(gameCapabilities));

let gameModules: Record<string, GameModuleLoader> = {};

// Do not tune this import.meta.glob. Vite resolves it at build time, so the pattern stays a literal, and it stays lazy:
// every game is a chunk of its own, loaded only when it is the one chosen.
try {
  // @ts-ignore Vite-specific import.meta.glob
  gameModules = import.meta.glob('../../game/**/main.ts');
} catch (_error) {
  // Not in Vite environment
}

/**
 * Loads a game module by directory name.
 * @returns The loaded game module.
 */
export async function loadGameModule(gameDir: string): Promise<GameModuleInterface> {
  const modulePath = `../../game/${gameDir}/main.ts`;

  if (gameModules[modulePath] !== undefined) {
    return await gameModules[modulePath]();
  }

  try {
    return await import(/* @vite-ignore */ modulePath) as GameModuleInterface;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new SysError(`Game module not found: ${gameDir} (${message})`);
  }
}

/**
 * Validates the runtime shape of a loaded game module.
 * @returns The validated game module.
 */
export function validateGameModuleContract(gameModule: unknown): GameModuleInterface {
  if (gameModule === null || typeof gameModule !== 'object') {
    throw new TypeError('Game module must export an object contract.');
  }

  const candidate = gameModule as GameModuleContractCandidate;

  if (candidate.identification === null || typeof candidate.identification !== 'object') {
    throw new TypeError('Game module must export identification metadata.');
  }

  const identification = candidate.identification as Partial<GameModuleIdentification>;

  if (!Array.isArray(identification.capabilities)) {
    throw new TypeError('Game module identification must export capabilities.');
  }

  const capabilities = identification.capabilities as string[];
  const unsupportedCapabilities = capabilities.filter((capability) => !supportedGameModuleCapabilities.has(capability));

  if (unsupportedCapabilities.length > 0) {
    throw new TypeError(`Game module exports unsupported capabilities: ${unsupportedCapabilities.join(', ')}.`);
  }

  if (typeof candidate.ServerGameAPI !== 'function') {
    throw new TypeError('Game module must export ServerGameAPI.');
  }

  if (typeof candidate.ClientGameAPI !== 'function') {
    throw new TypeError('Game module must export ClientGameAPI.');
  }

  return candidate as GameModuleInterface;
}

/**
 * Returns the initialized active game module.
 * @returns The active game module.
 */
export function requireActiveGameModule(): GameModuleInterface {
  if (GameModule.active === null) {
    throw new SysError('Active game module has not been initialized.');
  }

  return GameModule.active;
}

/**
 * Tracks the currently active game module.
 */
export default class GameModule {
  static active: GameModuleInterface | null = null;

  /** The file system of the realm, which tells which game directory to load and learns the game's version. Set by the composition root before `Init()`. */
  static com: Pick<COM, 'gamedir' | 'SetGameVersion'> | null = null;

  /**
   * Loads the active game module for the current COM game directory and hands its server side the engine API.
   * @param serverEngineAPI What the game's server side sees of the engine, owned by the server of this realm.
   *   `null` in a realm without a server, which only needs the client side of the game.
   */
  static async Init(serverEngineAPI: ServerEngineAPI | null): Promise<void> {
    GameModule.active = null;

    const com = GameModule.com!;
    const gameDirectory = com.gamedir?.[0] ?? null;

    if (gameDirectory === null) {
      throw new SysError('GameModule.Init: no active game directory configured');
    }

    const activeGameModule = validateGameModuleContract(await loadGameModule(gameDirectory.filename));
    if (serverEngineAPI !== null) {
      activeGameModule.ServerGameAPI.Init(serverEngineAPI);
    }

    // Init runs once per realm, nothing else assigns this while the module loads.
    // eslint-disable-next-line require-atomic-updates
    GameModule.active = activeGameModule;

    const identification = activeGameModule.identification;
    await com.SetGameVersion(identification.version.join('.'));
    Con.Print(`GameModule.Init: ${identification.name} v${identification.version.join('.')} by ${identification.author} loaded.\n`);
  }
}

import type { GLTexture } from '../../client/GL.ts';
import type { ConsoleOutput } from '../Services.ts';
import type { SpriteImageDecoding } from './sprite/SpriteImageDecoding.ts';

/** The file access a model loader needs. */
export interface ModelFiles {
  /**
   * Reads a binary file from the game's search path.
   * @returns The file, `null` when it does not exist.
   */
  LoadFile(filename: string): Promise<ArrayBuffer | null>;
  /**
   * Reads a text file from the game's search path.
   * @returns The file's text, `null` when it does not exist.
   */
  LoadTextFile(filename: string): Promise<string | null>;
  /**
   * Reads a text file that may well not exist, such as the sidecar of a sprite. A miss is not reported, but it
   * can still cost a request in a browser, so ask only for a file that is likely to be there.
   * @returns The file's text, `null` when it does not exist.
   */
  LoadOptionalTextFile(filename: string): Promise<string | null>;
}

/** Creates the textures of models in a realm that draws. */
export interface ModelTextures {
  /**
   * Reads an image file from the game's search path and uploads it as a texture. Asking again for a file gives
   * the same texture.
   * @returns The texture, `null` when the file does not exist. A miss is not reported: callers probe for files.
   */
  loadImage(filename: string): Promise<GLTexture | null>;
}

/**
 * What a model loader gets from the realm it runs in. A realm that never draws anything (the
 * server, a worker) loads without render data: no textures, lightmaps or other GL resources.
 */
export interface ModelLoadContext {
  readonly files: ModelFiles;
  readonly con: ConsoleOutput;
  /** Whether textures and the other data only a renderer needs are created while loading. */
  readonly loadRenderData: boolean;
  /** Decodes the pixels of image sprites (GIF, PNG, WebP). `null` in a realm that does not draw. */
  readonly spriteImages: SpriteImageDecoding | null;
  /** Creates the textures of skeletal models. `null` in a realm that does not draw. */
  readonly textures: ModelTextures | null;
}

/**
 * What one load asks for beyond what the realm gives every load.
 */
export interface ModelLoadOptions {
  /**
   * Keep the per-vertex data collision code traces against (alias poses and triangles). Only matters
   * to a realm that loads without render data: a renderer needs that data to draw, so such a realm
   * always keeps it.
   */
  readonly collisionGeometry: boolean;
  /**
   * Look for the sidecar settings of an image sprite (`<file>.json`). `false` is the hint of a game that knows
   * there is none, and saves the lookup, which costs a request per realm in a browser.
   */
  readonly sidecar: boolean;
  /**
   * Build the shirt and pants translation of an alias model's skins, for each player's colors. Only a realm with a
   * renderer builds it; other model types ignore it.
   */
  readonly playerColors: boolean;
}

/** The options of a plain load: bounds and metadata only where the realm allows it. */
export const DEFAULT_MODEL_LOAD_OPTIONS: ModelLoadOptions = Object.freeze({ collisionGeometry: false, sidecar: true, playerColors: false });

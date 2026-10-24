import { MaterialFlags } from '../../client/renderer/models/Materials.ts';
import { CorruptedResourceError } from '../Errors.ts';

/** The image file kinds a material entry can name, in the order they are loaded. */
export const MATERIAL_TEXTURE_CATEGORIES = ['luminance', 'diffuse', 'specular', 'normal'] as const;

export type MaterialTextureCategory = typeof MATERIAL_TEXTURE_CATEGORIES[number];

/** One entry of a `.qsmat.json` file, as it is meant (see `docs/qsmat-format.md`). */
export interface MaterialDefinition {
  /** Image paths on the search path, by kind. */
  readonly images: Readonly<Partial<Record<MaterialTextureCategory, string>>>;

  /** The resolved {@link MaterialFlags} bits. */
  readonly flags: MaterialFlags;

  /**
   * Flag names of the entry that are not a {@link MaterialFlags} member; they are not part of `flags`.
   */
  readonly unknownFlags: readonly string[];

  /**
   * Optional explicit texel-space tiling dimensions, overriding whatever the
   * base texture (or the loaded diffuse image) would otherwise supply. Needed
   * for formats such as BSP38 that have no base texture to derive a size
   * from, and useful whenever a replacement diffuse image isn't pixel-for-
   * pixel identical to the original compiled texture's size.
   */
  readonly width: number | null;
  readonly height: number | null;
}

/** A parsed `.qsmat.json` file. */
export interface MaterialFileDefinition {
  readonly version: number;

  /** Material entries by texture name, in the order of the file. */
  readonly materials: ReadonlyMap<string, MaterialDefinition>;
}

/** The shape of an entry in the JSON text. */
interface RawMaterialDefinition {
  readonly diffuse?: string;
  readonly luminance?: string;
  readonly specular?: string;
  readonly normal?: string;
  readonly flags?: string[];
  readonly width?: number;
  readonly height?: number;
}

/** The shape of the JSON text. */
interface RawMaterialFile {
  readonly version?: number;
  readonly materials?: Record<string, RawMaterialDefinition>;
}

/**
 * Reads `.qsmat.json` text into definitions. This is the one place that says what a material file means:
 * the game's `QSMatLoader` applies the result to a brush model, and the editor lists it in its texture
 * browser. It touches no GL, no model and no file system.
 */
export class QSMatParser {
  /** The only file version there is. */
  static readonly VERSION = 1;

  private constructor() {
    // Static-only helper class.
  }

  /**
   * @param text - The contents of the file.
   * @param filename - The file's name, for error messages.
   * @throws {CorruptedResourceError} when the text is not JSON, is not a version 1 material file, or an entry is not an object.
   * @returns the definitions
   */
  static parse(text: string, filename: string): MaterialFileDefinition {
    let raw: RawMaterialFile;

    try {
      raw = JSON.parse(text) as RawMaterialFile;
    } catch (error) {
      throw new CorruptedResourceError(filename, error instanceof Error ? error.message : String(error));
    }

    if (raw === null || typeof raw !== 'object') {
      throw new CorruptedResourceError(filename, 'not a material file');
    }

    if (raw.version !== QSMatParser.VERSION) {
      throw new CorruptedResourceError(filename, `unsupported version ${String(raw.version)}, expected ${QSMatParser.VERSION}`);
    }

    const materials = new Map<string, MaterialDefinition>();

    for (const [name, entry] of Object.entries(raw.materials ?? {})) {
      if (entry === null || typeof entry !== 'object') {
        throw new CorruptedResourceError(filename, `material ${name} is not an object`);
      }

      materials.set(name, QSMatParser.#parseEntry(entry));
    }

    return { version: raw.version, materials };
  }

  static #parseEntry(entry: RawMaterialDefinition): MaterialDefinition {
    const images: Partial<Record<MaterialTextureCategory, string>> = {};

    for (const category of MATERIAL_TEXTURE_CATEGORIES) {
      const path = entry[category];

      if (path) {
        images[category] = path;
      }
    }

    let flags = MaterialFlags.MF_NONE;
    const unknownFlags: string[] = [];

    for (const flagName of entry.flags ?? []) {
      const flagValue = Object.hasOwn(MaterialFlags, flagName) ? MaterialFlags[flagName as keyof typeof MaterialFlags] : undefined;

      if (typeof flagValue === 'number') {
        flags |= flagValue;
      } else {
        unknownFlags.push(flagName);
      }
    }

    return { images, flags, unknownFlags, width: entry.width ?? null, height: entry.height ?? null };
  }
}

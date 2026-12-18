import { GLTexture } from '../../client/GL.ts';
import { type BaseMaterial, MaterialFlags, PBRMaterial, QuakeMaterial } from '../../client/renderer/models/Materials.ts';
import type { BrushModel } from './BSP.ts';
import type { ModelLoadContext } from './ModelLoadContext.ts';

export interface MaterialDefinition {
  readonly diffuse?: string;
  readonly luminance?: string;
  readonly specular?: string;
  readonly normal?: string;

  /**
   * Image path of the reflection mask (FTE's `reflectmask`): where the surface reflects, counted by its luminance. Only
   * a material with a `reflectivity` above 0 reflects; without a mask it does so
   * evenly. See {@link PBRMaterial.reflectMask}.
   */
  readonly reflectmask?: string;
  readonly flags?: string[];

  /**
   * How opaque the surface is, 0..1. Anything below 1 makes a surface that is not a liquid `MF_TRANSPARENT`. On top
   * of the diffuse image's alpha channel; a liquid takes it unless the map sets its own alpha key on the worldspawn.
   */
  readonly alpha?: number;

  /** How strongly the surface refracts what is behind it, 0 or more, and it makes the material `MF_REFRACT`. */
  readonly refraction?: number;

  /** GGX roughness, 0.05 (sharp) to 1 (matte). Values outside are clamped. Without it 0.577 (`DEFAULT_ROUGHNESS`). */
  readonly roughness?: number;

  /**
   * Reflectance at normal incidence (Fresnel F0), 0 to 1: the material reflects its surroundings when it is above 0. 0
   * turns reflections off. Without it the material does not reflect.
   */
  readonly reflectivity?: number;

  /**
   * The surface reflects a picture of the scene mirrored about its plane, and this is how far its normal map shifts the
   * picture: 0 or more, 0 a flat mirror, 1 as a liquid's waves (DarkPlaces' `dp_reflect` distortion; formerly
   * `reflect`). See {@link BaseMaterial.mirrorDistort}.
   */
  readonly mirrorDistort?: number;

  /**
   * Light from the probe's surroundings added to a world surface, 0 to 1 (formerly `environmentLight`). Without it the
   * `r_envprobe_environment` cvar.
   */
  readonly probeLight?: number;

  /**
   * How much the highlights of lights contribute on a brush surface, 0 to 1 (dynamic lights, and the lightstyles where no
   * reflection probe is bound; FTE's `specularfactor`, formerly `lightSpecular`). Default 1.
   */
  readonly specularFactor?: number;

  /**
   * Optional explicit texel-space tiling dimensions, overriding whatever the
   * base texture (or the loaded diffuse image) would otherwise supply. Needed
   * for formats such as BSP38 that have no base texture to derive a size
   * from, and useful whenever a replacement diffuse image isn't pixel-for-
   * pixel identical to the original compiled texture's size.
   */
  readonly width?: number;
  readonly height?: number;
}

/** Keys renamed on 2026-12-18, still read where the new name is missing. */
interface FormerMaterialKeys {
  readonly reflect?: number;
  readonly environmentLight?: number;
  readonly lightSpecular?: number;
}

/** A material entry as a file may have it, with keys under their former names. */
export type MaterialEntry = MaterialDefinition & FormerMaterialKeys;

interface MaterialFile {
  readonly version: number;
  readonly materials: Record<string, MaterialEntry>;
}

type MaterialTextureKey = 'luminance' | 'diffuse' | 'specular' | 'normal' | 'reflectmask';
type MaterialTextureLayer = 'luminance' | 'diffuse' | 'specular' | 'normal' | 'reflectMask';

/** The image keys of a material entry, each with the layer of {@link PBRMaterial} it is loaded into. */
const MATERIAL_TEXTURE_LAYERS: readonly (readonly [MaterialTextureKey, MaterialTextureLayer])[] = [
  ['luminance', 'luminance'],
  ['diffuse', 'diffuse'],
  ['specular', 'specular'],
  ['normal', 'normal'],
  ['reflectmask', 'reflectMask'],
];

/**
 * Loads `.qsmat.json` PBR material overrides declared via a map's worldspawn
 * `_qs_mat` key. Shared by every BSP loader (BSP29, BSP2, BSP38): this only
 * touches `loadmodel.textures` (matched by `.name`) and
 * `loadmodel.worldspawnInfo._qs_mat`, with no format-specific logic, so it
 * must not be duplicated per loader.
 */
export class QSMatLoader {
  private constructor() {
    // Static-only helper class.
  }

  /**
   * Applies the `alpha`, `refraction`, `roughness`, `reflectivity`, `mirrorDistort`, `probeLight` and `specularFactor` of
   * a material entry. A number that is missing or not finite is skipped, the rest is clamped: alpha to 0..1, refraction
   * and mirrorDistort to 0 or more, roughness to 0.05..1, the others to 0..1. Other keys are ignored, so a file that still has a key the engine
   * dropped (`reflectionFloor`) loads.
   * @param material The material built from the entry.
   * @param definition The entry.
   * @param inheritedAlpha The alpha the replaced material already had (a BSP loader sets one for the Quake 2
   * translucency flags), used when the entry has none.
   */
  static applySurfaceParameters(material: BaseMaterial, definition: MaterialDefinition, inheritedAlpha: number | null): void {
    material.alpha = Number.isFinite(definition.alpha) ? Math.max(0.0, Math.min(definition.alpha!, 1.0)) : inheritedAlpha;

    if (material.alpha !== null && material.alpha < 1.0 && (material.flags & MaterialFlags.MF_TURBULENT) === 0) {
      material.flags |= MaterialFlags.MF_TRANSPARENT;
    }

    if (Number.isFinite(definition.refraction)) {
      material.refraction = Math.max(0.0, definition.refraction!);
      material.flags |= MaterialFlags.MF_REFRACT;
    }

    if (Number.isFinite(definition.roughness)) {
      material.roughness = Math.max(0.05, Math.min(definition.roughness!, 1.0));
    }

    if (Number.isFinite(definition.reflectivity)) {
      material.reflectivity = Math.max(0.0, Math.min(definition.reflectivity!, 1.0));
    }

    if (Number.isFinite(definition.mirrorDistort)) {
      material.mirrorDistort = Math.max(0.0, definition.mirrorDistort!);
    }

    if (Number.isFinite(definition.probeLight)) {
      material.probeLight = Math.max(0.0, Math.min(definition.probeLight!, 1.0));
    }

    if (Number.isFinite(definition.specularFactor)) {
      material.specularFactor = Math.max(0.0, Math.min(definition.specularFactor!, 1.0));
    }
  }

  /**
   * A material entry with the keys it has under a former name ({@link FormerMaterialKeys}) moved to their current one;
   * where an entry has both, the current one wins.
   * @param entry The entry as the file has it.
   * @param formerKeys Collects each former name the entry uses, with its current one.
   * @returns The entry under the current names.
   */
  static renameFormerKeys(entry: MaterialEntry, formerKeys: Map<string, string>): MaterialDefinition {
    const { reflect, environmentLight, lightSpecular, ...definition } = entry;

    if (reflect !== undefined) {
      formerKeys.set('reflect', 'mirrorDistort');
    }

    if (environmentLight !== undefined) {
      formerKeys.set('environmentLight', 'probeLight');
    }

    if (lightSpecular !== undefined) {
      formerKeys.set('lightSpecular', 'specularFactor');
    }

    return {
      ...definition,
      mirrorDistort: definition.mirrorDistort ?? reflect,
      probeLight: definition.probeLight ?? environmentLight,
      specularFactor: definition.specularFactor ?? lightSpecular,
    };
  }

  /**
   * Load and apply `.qsmat.json` overrides onto `loadmodel.textures`,
   * replacing matched entries with `PBRMaterial` instances.
   */
  static async load(loadmodel: BrushModel, context: ModelLoadContext): Promise<void> {
    if (!context.loadRenderData) {
      return;
    }

    const filenames: string[] = [];

    for (const qsMat of (loadmodel.worldspawnInfo._qs_mat?.split(/;\s*/) ?? [])) {
      const filename = qsMat.trim();

      if (filename === '') {
        continue;
      }

      filenames.push(filename);
    }

    const matfiles = await Promise.all(filenames.map((filename) => context.files.LoadTextFile(filename)));

    for (let i = 0; i < filenames.length; i++) {
      const filename = filenames[i];
      const matfile = matfiles[i];

      if (!matfile) {
        continue;
      }

      context.con.DPrint(`QSMatLoader: loaded material file ${filename}\n`);
      const materialData = JSON.parse(matfile) as MaterialFile;
      console.assert(materialData.version === 1);

      const formerKeys = new Map<string, string>();

      for (const [txName, entry] of Object.entries(materialData.materials)) {
        const textures = QSMatLoader.renameFormerKeys(entry, formerKeys);
        const textureEntry = Array.from(loadmodel.textures.entries()).find(([, t]) => t.name === txName);

        if (!textureEntry) {
          continue;
        }

        const [txIndex, texture] = textureEntry;

        // Explicit width/height always win. Otherwise fall back to the base
        // texture's own size (correct for BSP29/BSP2, where that size comes
        // from the decoded miptex); a base-less texture (e.g. BSP38 before
        // native .wal loading exists) falls back further to the loaded
        // diffuse image's own pixel size below, which is only an
        // approximation of the map's true compiled texel scale.
        const pbr = new PBRMaterial(texture.name, textures.width ?? texture.width, textures.height ?? texture.height);

        for (const [key, layer] of MATERIAL_TEXTURE_LAYERS) {
          const texturePath = textures[key];

          if (!texturePath) {
            continue;
          }

          try {
            const loadedTexture = await GLTexture.FromImageFile(texturePath);

            if (loadedTexture !== null) {
              pbr[layer] = loadedTexture;

              const hasBaseTextureSize = texture instanceof QuakeMaterial && texture.texture !== null;

              if (key === 'diffuse' && textures.width === undefined && textures.height === undefined && !hasBaseTextureSize) {
                context.con.DPrint(`QSMatLoader: ${texture.name} has no base texture and no explicit width/height in ${filename}; `
                  + `approximating tiling scale from the diffuse image's own size ${loadedTexture.width}x${loadedTexture.height} `
                  + '(specify width/height in the material entry for correct tiling)\n');
                pbr.width = loadedTexture.width;
                pbr.height = loadedTexture.height;
              }
            }

            context.con.DPrint(`QSMatLoader: loaded ${key} texture for ${texture.name} from ${texturePath} (material file ${filename})\n`);
          } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            context.con.PrintError(`QSMatLoader: failed to load ${texturePath} (material file ${filename}): ${errorMessage}\n`);
          }
        }

        if (textures.flags) {
          for (const flagName of textures.flags) {
            const flagValue = MaterialFlags[flagName as keyof typeof MaterialFlags];
            console.assert(typeof flagValue === 'number', `QSMatLoader: unknown material flag ${flagName} in ${loadmodel.name} (material file ${filename})`);
            if (typeof flagValue === 'number') {
              pbr.flags |= flagValue;
            }
          }
        }

        QSMatLoader.applySurfaceParameters(pbr, textures, texture.alpha);

        if (!textures.diffuse && texture instanceof QuakeMaterial && texture.texture !== null) {
          pbr.diffuse = texture.texture; // keep original diffuse as base
        }

        loadmodel.textures[txIndex] = pbr; // replace with PBR material
      }

      for (const [formerKey, key] of formerKeys) {
        context.con.PrintWarning(`QSMatLoader: ${filename} uses the former key ${formerKey}, now ${key}\n`);
      }
    }
  }
}

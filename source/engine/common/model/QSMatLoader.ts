import { GLTexture } from '../../client/GL.ts';
import { PBRMaterial, QuakeMaterial } from '../../client/renderer/models/Materials.ts';
import type { BrushModel } from './BSP.ts';
import type { ModelLoadContext } from './ModelLoadContext.ts';
import { MATERIAL_TEXTURE_CATEGORIES, QSMatParser } from './QSMatParser.ts';

/**
 * Loads `.qsmat.json` PBR material overrides declared via a map's worldspawn
 * `_qs_mat` key. Shared by every BSP loader (BSP29, BSP2, BSP38): this only
 * touches `loadmodel.textures` (matched by `.name`) and
 * `loadmodel.worldspawnInfo._qs_mat`, with no format-specific logic, so it
 * must not be duplicated per loader. What a file means is decided by
 * {@link QSMatParser}; this class only applies it.
 */
export class QSMatLoader {
  private constructor() {
    // Static-only helper class.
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
      const materialData = QSMatParser.parse(matfile, filename);

      for (const [txName, textures] of materialData.materials) {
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

        for (const category of MATERIAL_TEXTURE_CATEGORIES) {
          const texturePath = textures.images[category];

          if (!texturePath) {
            continue;
          }

          try {
            const loadedTexture = await GLTexture.FromImageFile(texturePath);

            if (loadedTexture !== null) {
              pbr[category] = loadedTexture;

              const hasBaseTextureSize = texture instanceof QuakeMaterial && texture.texture !== null;

              if (category === 'diffuse' && textures.width === null && textures.height === null && !hasBaseTextureSize) {
                context.con.DPrint(`QSMatLoader: ${texture.name} has no base texture and no explicit width/height in ${filename}; `
                  + `approximating tiling scale from the diffuse image's own size ${loadedTexture.width}x${loadedTexture.height} `
                  + '(specify width/height in the material entry for correct tiling)\n');
                pbr.width = loadedTexture.width;
                pbr.height = loadedTexture.height;
              }
            }

            context.con.DPrint(`QSMatLoader: loaded ${category} texture for ${texture.name} from ${texturePath} (material file ${filename})\n`);
          } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            context.con.PrintError(`QSMatLoader: failed to load ${texturePath} (material file ${filename}): ${errorMessage}\n`);
          }
        }

        for (const flagName of textures.unknownFlags) {
          console.assert(false, `QSMatLoader: unknown material flag ${flagName} in ${loadmodel.name} (material file ${filename})`);
        }

        pbr.flags |= textures.flags;

        if (!textures.images.diffuse && texture instanceof QuakeMaterial && texture.texture !== null) {
          pbr.diffuse = texture.texture; // keep original diffuse as base
        }

        loadmodel.textures[txIndex] = pbr; // replace with PBR material
      }
    }
  }
}

import GL, { GLRenderTexture, GLTextureArray, type GLProgramInfo } from '../../GL.ts';
import { eventBus } from '../../../common/EventBus.ts';
import Frame from '../frame/Frame.ts';
import RenderTarget from '../frame/RenderTarget.ts';
import DefaultTextures from '../resources/DefaultTextures.ts';
import type { EnvProbe } from './EnvProbes.ts';

let gl: WebGL2RenderingContext = null!;

eventBus.subscribe('gl.ready', () => {
  gl = GL.gl;
});

// the context is gone with everything it held: the handles are dropped, not freed
eventBus.subscribe('gl.shutdown', () => {
  EnvProbeAtlas.forget();
  gl = null!;
});

/**
 * Texels in a probe's row of the data texture: 0 the origin and the last mip level, 1 the box's minimum corner and the
 * light at the probe, 2 the box's maximum corner and whether the probe is shown, 3 to 8 the six colors of the ambient
 * cube, 9 the influence box's minimum corner and its blend distance (outside the box), 10 its maximum corner. `envprobe.glsl` reads them by
 * these numbers.
 */
export const PROBE_DATA_TEXELS = 11;

/**
 * The most probes a map has: a layer each, and WebGL 2 guarantees 256 layers (`MAX_ARRAY_TEXTURE_LAYERS`). The placement
 * is capped to it.
 */
export const MAX_PROBE_LAYERS = 256;

/** Bytes of a texel of the data texture (`RGBA32F`). */
const DATA_TEXEL_BYTES = 16;

/** The format the layers are stored in: `RGBA16F` with the distance in alpha, or `RGBA8` on a context without float targets. */
export interface EnvProbeAtlasFormat {
  /** The sized internal format. */
  readonly internal: number;

  /** Bytes per texel. */
  readonly bytes: number;
}

/**
 * One bake of a probe: the light state it was made for is the key `EnvProbeVariantCache` keeps it under. A bake that is
 * shown lives in its probe's layer of the atlas; a bake that is kept and not shown has a 2D octahedral texture of its own.
 */
export interface EnvProbeBake {
  /** The bake's own texture while it is kept and not shown, `null` while it is in its probe's layer. */
  texture: GLRenderTexture | null;

  /**
   * The ambient cube of the bake: six RGB colors (+X, -X, +Y, -Y, +Z, -Z), all zero until measured (`EnvProbeAmbient`
   * writes into this array a few frames after the bake).
   */
  readonly ambient: Float32Array;
}

/** A place a bake's levels are copied from or to: a layer of the atlas by its index, or a bake's own texture. */
export type EnvProbeBakePlace = number | GLRenderTexture;

/**
 * The storage of the reflection probes of a map: one `TEXTURE_2D_ARRAY` of octahedral maps (`octahedral.glsl`), a layer
 * per probe, prefiltered by roughness into its mip levels, and an `RGBA32F` data texture with a row of
 * {@link PROBE_DATA_TEXELS} texels per probe that the shaders read by index. WebGL 2 has no cube map arrays, and a shader
 * can pick a cube map only with a constant index; one array lets a draw name its probes by index.
 *
 * The baker owns what goes in (`EnvProbeBaker`): it creates the atlas for a probe size and count, filters a finished
 * bake into a layer and copies kept bakes in and out of it ({@link EnvProbeAtlas.copy}).
 */
export class EnvProbeAtlas {
  static #array: GLTextureArray | null = null;
  static #data: GLRenderTexture | null = null;
  static #edge = 0;
  static #levels = 0;
  static #layers = 0;
  static #format: EnvProbeAtlasFormat | null = null;
  static #copySource: RenderTarget | null = null;
  static #copyTarget: RenderTarget | null = null;

  /** @returns The edge of level 0 of a layer, in texels; 0 without an atlas. */
  static get edge(): number {
    return EnvProbeAtlas.#edge;
  }

  /** @returns The mip levels of a layer. */
  static get levels(): number {
    return EnvProbeAtlas.#levels;
  }

  /** @returns The number of layers, one per probe; 0 without an atlas. */
  static get layers(): number {
    return EnvProbeAtlas.#layers;
  }

  /** @returns The array texture, `null` before {@link EnvProbeAtlas.create}. */
  static get array(): GLTextureArray | null {
    return EnvProbeAtlas.#array;
  }

  /**
   * Creates the atlas and the data texture for the probes of a map, freeing the ones before. The layers hold nothing
   * until a bake is filtered into them; every data row is zero (no probe shown).
   * @param edge The edge of level 0 of a layer: twice the bake's cube face, so an octahedral map has about as many
   * texels as the cube.
   * @param levels Mip levels of a layer.
   * @param layers One per probe, at least 1.
   * @param format The texel format of the layers.
   */
  static create(edge: number, levels: number, layers: number, format: EnvProbeAtlasFormat): void {
    console.assert(layers > 0 && layers <= MAX_PROBE_LAYERS, 'a layer per probe within the limit WebGL 2 guarantees required');

    EnvProbeAtlas.free();

    const array = new GLTextureArray();

    array.bind(0);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, levels, format.internal, edge, edge, layers);
    EnvProbeAtlas.#setSampling(gl.TEXTURE_2D_ARRAY, levels);

    const data = new GLRenderTexture();

    data.bind(0);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, PROBE_DATA_TEXELS, layers);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, PROBE_DATA_TEXELS, layers, gl.RGBA, gl.FLOAT, new Float32Array(PROBE_DATA_TEXELS * 4 * layers));

    EnvProbeAtlas.#array = array;
    EnvProbeAtlas.#data = data;
    EnvProbeAtlas.#edge = edge;
    EnvProbeAtlas.#levels = levels;
    EnvProbeAtlas.#layers = layers;
    EnvProbeAtlas.#format = format;
  }

  /**
   * Frees the atlas, the data texture and the copy targets, for a new map, a new probe size and `gl.shutdown`.
   */
  static free(): void {
    EnvProbeAtlas.#array?.free();
    EnvProbeAtlas.#data?.free();
    EnvProbeAtlas.#copySource?.free();
    EnvProbeAtlas.#copyTarget?.free();
    EnvProbeAtlas.forget();
  }

  /**
   * Drops the atlas without freeing it, for a context that is gone.
   */
  static forget(): void {
    EnvProbeAtlas.#array = null;
    EnvProbeAtlas.#data = null;
    EnvProbeAtlas.#copySource = null;
    EnvProbeAtlas.#copyTarget = null;
    EnvProbeAtlas.#edge = 0;
    EnvProbeAtlas.#levels = 0;
    EnvProbeAtlas.#layers = 0;
    EnvProbeAtlas.#format = null;
  }

  /**
   * Binds the atlas and the data texture on a program's `tEnvProbes` and `tEnvProbeData`, or a black one-layer array and
   * an empty row without an atlas.
   * @param program A program that includes `envprobe.glsl`.
   */
  static bind(program: GLProgramInfo): void {
    (EnvProbeAtlas.#array ?? DefaultTextures.blackProbeArray).bind(program.tEnvProbes!);
    (EnvProbeAtlas.#data ?? DefaultTextures.emptyProbeData).bind(program.tEnvProbeData!);
  }

  /**
   * Writes a probe's row of the data texture: what the shaders know of it. Run when its bake, light or ambient cube
   * changes, never per draw.
   * @param index The probe's index, its layer and row.
   * @param probe The probe.
   */
  static writeRow(index: number, probe: EnvProbe): void {
    if (EnvProbeAtlas.#data === null || index >= EnvProbeAtlas.#layers) {
      return;
    }

    const row = new Float32Array(PROBE_DATA_TEXELS * 4);
    const { origin, boxMins, boxMaxs, ambient } = probe;

    row.set([origin[0], origin[1], origin[2], probe.maxLod], 0);
    row.set([boxMins[0], boxMins[1], boxMins[2], probe.light], 4);
    row.set([boxMaxs[0], boxMaxs[1], boxMaxs[2], probe.bake === null ? 0 : 1], 8);

    for (let side = 0; side < 6; side++) {
      row.set(ambient.subarray(side * 3, side * 3 + 3), (3 + side) * 4);
    }

    // the influence: weight 1 inside the projection box, falling to 0 over the blend distance outside it
    row.set([boxMins[0], boxMins[1], boxMins[2], probe.blendDistance], 9 * 4);
    row.set([boxMaxs[0], boxMaxs[1], boxMaxs[2], 0], 10 * 4);

    EnvProbeAtlas.#data.bind(0);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, index, PROBE_DATA_TEXELS, 1, gl.RGBA, gl.FLOAT, row);
  }

  /**
   * Writes the rows of every probe, see {@link EnvProbeAtlas.writeRow}.
   * @param probes The probes of the map, in index order.
   */
  static writeRows(probes: readonly EnvProbe[]): void {
    for (const [index, probe] of probes.entries()) {
      EnvProbeAtlas.writeRow(index, probe);
    }
  }

  /**
   * Creates an empty texture that holds one bake outside the atlas: a 2D octahedral map of a layer's size, levels and
   * format.
   * @returns The texture.
   */
  static createBakeTexture(): GLRenderTexture {
    console.assert(EnvProbeAtlas.#format !== null, 'an atlas to take the size and format from required');

    const texture = new GLRenderTexture();

    texture.bind(0);
    gl.texStorage2D(gl.TEXTURE_2D, EnvProbeAtlas.#levels, EnvProbeAtlas.#format!.internal, EnvProbeAtlas.#edge, EnvProbeAtlas.#edge);
    EnvProbeAtlas.#setSampling(gl.TEXTURE_2D, EnvProbeAtlas.#levels);

    return texture;
  }

  /**
   * Attaches one level of a place as the only color attachment of a bound target.
   * @param target The target, bound.
   * @param place A layer or a bake's texture.
   * @param level The mip level.
   */
  static attach(target: RenderTarget, place: EnvProbeBakePlace, level: number): void {
    if (place instanceof GLRenderTexture) {
      target.attachColorTexture(place.texture, level);
    } else {
      target.attachColorLayer(EnvProbeAtlas.#array!.texture, place, level);
    }
  }

  /**
   * Copies every level of one bake to another place: a kept bake into a layer to show it, or the bake a layer shows out
   * into a texture to keep it. A blit per level; the target bound before is bound again afterwards.
   * @param from Where the bake is.
   * @param to Where it goes; not the same place.
   */
  static copy(from: EnvProbeBakePlace, to: EnvProbeBakePlace): void {
    console.assert(from !== to, 'a copy between two places required');

    const previous = RenderTarget.bound;
    const source = EnvProbeAtlas.#copySource ??= new RenderTarget({ name: 'envprobe-copy-source', color: [], depth: null });
    const target = EnvProbeAtlas.#copyTarget ??= new RenderTarget({ name: 'envprobe-copy', color: [], depth: null });

    Frame.beginPass('envprobe-copy', target);

    for (let level = 0; level < EnvProbeAtlas.#levels; level++) {
      const size = EnvProbeAtlas.#edge >> level;

      source.bind();
      EnvProbeAtlas.attach(source, from, level);
      target.bind();
      EnvProbeAtlas.attach(target, to, level);
      source.bindForRead();
      gl.blitFramebuffer(0, 0, size, size, 0, 0, size, size, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    }

    Frame.endPass();
    RenderTarget.bindOutput(previous);
  }

  /**
   * @returns Bytes of one bake: a layer, or a bake's own texture.
   */
  static get bakeBytes(): number {
    let texels = 0;

    for (let level = 0; level < EnvProbeAtlas.#levels; level++) {
      texels += (EnvProbeAtlas.#edge >> level) ** 2;
    }

    return texels * (EnvProbeAtlas.#format?.bytes ?? 0);
  }

  /**
   * @returns Bytes of the atlas and the data texture.
   */
  static get memoryBytes(): number {
    return EnvProbeAtlas.#layers * (EnvProbeAtlas.bakeBytes + PROBE_DATA_TEXELS * DATA_TEXEL_BYTES);
  }

  /**
   * Trilinear filtering within a layer, clamped at its edges, down to the last level a bake fills.
   * @param target `TEXTURE_2D_ARRAY` or `TEXTURE_2D`, bound on unit 0.
   * @param levels The levels.
   */
  static #setSampling(target: number, levels: number): void {
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(target, gl.TEXTURE_MAX_LEVEL, levels - 1);
  }
}

export default EnvProbeAtlas;

import { eventBus } from '../../../common/EventBus.ts';
import GL, { type GLRenderTexture } from '../../GL.ts';
import Frame from './Frame.ts';
import RenderTarget, { type ColorFormat } from './RenderTarget.ts';

let gl: WebGL2RenderingContext = null!;

eventBus.subscribe('gl.ready', () => {
  gl = GL.gl;
});

eventBus.subscribe('gl.shutdown', () => {
  gl = null!;
});

/** A picture whose mip levels a {@link MipDownsampler} fills, level 0 drawn. */
export interface MipChain {
  readonly width: number;
  readonly height: number;
  /** The highest level to fill. */
  readonly maxMipLevel: number;
  /** The picture as `Frame.beginPass` knows its textures, `null` for one no target owns. */
  readonly frameInput: GLRenderTexture | null;
  /**
   * Binds the picture, every level sampled, on a unit of the downsample program.
   * @param unit The unit of its `tSource`.
   */
  bind(unit: number): void;
  /**
   * Attaches one level of the picture as the only color attachment of a colorless target.
   * @param target The target, bound.
   * @param level The level.
   */
  attachLevel(target: RenderTarget, level: number): void;
  /**
   * Puts an empty texture of the picture's kind on the unit {@link MipChain.bind} used, once the levels are filled.
   * @param unit The unit.
   */
  release(unit: number): void;
}

/**
 * Fills the mip levels of the pictures reflections read at the level of their cone, each from the one below with the
 * 13-tap downsample (`include/downsample-13tap.glsl`): the planar pictures (`PlanarReflections`) and the picture the
 * forward march reads (`ScreenSpaceReflections`), so a level is the same blur in both. generateMipmap's 2 × 2 box made
 * a level less than half as wide, and the march's reflection went sharp where a planar picture faded to it.
 *
 * Each level is drawn into a scratch target, reading the one below at its LOD, and copied into the picture: drawing
 * into the picture while sampling it is a feedback loop, and narrowing the levels it samples instead
 * (`TEXTURE_BASE_LEVEL`, `TEXTURE_MAX_LEVEL`) makes ANGLE's Vulkan backend rebuild the texture at every change,
 * copying all of its levels: 2.3 ms more in the mirrored views and 3.5 more in the scene, measured on a map full of
 * glass panes. Leaves every level sampled.
 */
export default class MipDownsampler {
  /** Names the passes and the targets. */
  readonly #name: string;

  /** The program, with `tSource`, `uSourceLevel` and `uKaris`. */
  readonly #program: string;

  /** Where each level is drawn before it is copied in, at level 1's size. */
  #scratch: RenderTarget | null = null;

  /** Where a level is copied in: colorless, the level is attached to it. */
  #levelTarget: RenderTarget | null = null;

  /** The texel format the scratch target was made in. */
  #format: ColorFormat = 'rgba8';

  /**
   * @param name Names the passes (`<name>-downsample`, `<name>-level`) and the targets.
   * @param program The downsample program for the picture's kind of texture (`planar-downsample`, `ssr-downsample`).
   */
  constructor(name: string, program: string) {
    this.#name = name;
    this.#program = program;
  }

  /**
   * Fills levels 1 to the top of a picture whose level 0 is drawn. Binds targets of its own and leaves one bound; the
   * caller turns depth test, culling and blending off and unbinds any vertex array.
   * @param chain The picture.
   * @param format The picture's texel format, which the copies need the scratch target in: the same at every call.
   * @param karisFirstLevel Whether level 1 weights its taps by brightness, for a level 0 that is the sharp picture: a
   * plain average lets one glowing texel own its texel and every level above it.
   */
  fill(chain: MipChain, format: ColorFormat, karisFirstLevel: boolean): void {
    console.assert(this.#scratch === null || this.#format === format, `${this.#name}: one texel format for every picture`);
    this.#format = format;

    const scratch = this.#scratch ??= new RenderTarget({
      name: `${this.#name}-downsample`,
      color: [{ storage: 'texture', filter: 'nearest', format }],
      depth: null,
    });
    const target = this.#levelTarget ??= new RenderTarget({ name: `${this.#name}-level`, color: [], depth: null });
    const program = GL.UseProgram(this.#program)!;
    const scratchWidth = Math.max(1, chain.width >> 1);
    const scratchHeight = Math.max(1, chain.height >> 1);

    if (scratch.width !== scratchWidth || scratch.height !== scratchHeight) {
      scratch.resize(scratchWidth, scratchHeight);
    }

    for (let level = 1; level <= chain.maxMipLevel; level++) {
      const width = Math.max(1, chain.width >> level);
      const height = Math.max(1, chain.height >> level);

      Frame.beginPass(`${this.#name}-downsample`, scratch, chain.frameInput);
      scratch.bind();
      gl.viewport(0, 0, width, height);
      chain.bind(program.tSource!);
      gl.uniform1i(program.uSourceLevel!, level - 1);
      gl.uniform1f(program.uKaris!, karisFirstLevel && level === 1 ? 1.0 : 0.0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      Frame.endPass();

      Frame.beginPass(`${this.#name}-level`, target, scratch.colorTexture(0));
      target.bind();
      chain.attachLevel(target, level);
      scratch.bindForRead();
      gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      Frame.endPass();
    }

    chain.release(program.tSource!);
  }

  /** Frees the targets; they are made again on the next {@link MipDownsampler.fill}. */
  free(): void {
    this.#scratch?.free();
    this.#levelTarget?.free();
    this.forget();
  }

  /** Lets go of the targets without freeing them, for a context that is gone. */
  forget(): void {
    this.#scratch = null;
    this.#levelTarget = null;
  }
}

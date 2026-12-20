import { eventBus } from '../../../common/EventBus.ts';
import GL, { GLRenderTexture } from '../../GL.ts';
import { clientRuntimeState } from '../../ClientState.ts';
import rendererCvars from '../resources/RendererCvars.ts';
import { limits } from '../../../common/Def.ts';
import { CharacterCode } from '../../../../shared/CharacterCodes.ts';

/** Slots the client has lightstyles for. */
const LIGHTSTYLE_COUNT = limits.lightstyles;

let gl: WebGL2RenderingContext = null!;

eventBus.subscribe('gl.ready', () => {
  gl = GL.gl;
});

eventBus.subscribe('gl.shutdown', () => {
  gl = null!;
});

/**
 * The lightstyles (flickering and pulsing lights) of the 64 style slots: their value for the current and the next
 * 10 Hz step, and the two one-row textures the brush and turbulent shaders read them from.
 */
export class LightStyles {
  /** Intensity per style for the current step, `a` is 0, `m` (12) is normal, `z` is 25. */
  static lightstylevalue_a = new Uint8Array(LIGHTSTYLE_COUNT);

  /** Intensity per style for the next step, the shaders blend between the two. */
  static lightstylevalue_b = new Uint8Array(LIGHTSTYLE_COUNT);

  /** {@link LightStyles.lightstylevalue_a} as a 64x1 texture. */
  static lightstyle_texture_a: GLRenderTexture = null!;

  /** {@link LightStyles.lightstylevalue_b} as a 64x1 texture. */
  static lightstyle_texture_b: GLRenderTexture = null!;

  static #savedA: Uint8Array | null = null;
  static #savedB: Uint8Array | null = null;

  /**
   * Creates the two lightstyle textures. Needs a GL context.
   */
  static Init(): void {
    LightStyles.lightstyle_texture_a = new GLRenderTexture();
    LightStyles.lightstyle_texture_a.bind(0);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R8, LIGHTSTYLE_COUNT, 1);

    LightStyles.lightstyle_texture_b = new GLRenderTexture();
    LightStyles.lightstyle_texture_b.bind(0);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R8, LIGHTSTYLE_COUNT, 1);
  }

  /**
   * Resets every style to normal brightness, as for a map without lightstyles.
   */
  static Clear(): void {
    for (let i = 0; i < LIGHTSTYLE_COUNT; i++) {
      LightStyles.lightstylevalue_a[i] = 12;
      LightStyles.lightstylevalue_b[i] = 12;
    }
  }

  /**
   * Steps the styles to the client clock and uploads them to the textures. Every style is normal with `r_fullbright`.
   */
  static Animate(): void {
    if (rendererCvars.fullbright.value === 0) {
      const i = Math.floor(clientRuntimeState.time * 10.0);
      for (let j = 0; j < LIGHTSTYLE_COUNT; j++) {
        const ls = clientRuntimeState.clientEntities.lightstyle[j];
        if (ls.length === 0) {
          LightStyles.lightstylevalue_a[j] = 12;
          LightStyles.lightstylevalue_b[j] = 12;
          continue;
        }
        LightStyles.lightstylevalue_a[j] = ls.charCodeAt(i % ls.length) - CharacterCode.LOWERCASE_A;
        LightStyles.lightstylevalue_b[j] = ls.charCodeAt((i + 1) % ls.length) - CharacterCode.LOWERCASE_A;
      }
    } else {
      for (let j = 0; j < LIGHTSTYLE_COUNT; j++) {
        LightStyles.lightstylevalue_a[j] = 12;
        LightStyles.lightstylevalue_b[j] = 12;
      }
    }
    LightStyles.#upload();
  }

  /**
   * The brightness a style is baked at: the average of its string, so a flickering light is baked once at its mean.
   * @param style The style string of a slot; empty is normal brightness.
   * @returns The value in the range of `lightstylevalue_a`, `a` is 0 and `m` (normal) is 12.
   */
  static BakedValue(style: string): number {
    if (style.length === 0) {
      return 12;
    }

    let sum = 0;

    for (let index = 0; index < style.length; index++) {
      sum += style.charCodeAt(index) - CharacterCode.LOWERCASE_A;
    }

    return Math.round(sum / style.length);
  }

  /**
   * Switches every slot to the brightness its style is baked at, for a pass that renders a probe, and uploads it.
   * Run {@link LightStyles.EndBake} afterwards. `r_fullbright` makes every style normal, as in a frame.
   * @param styles The style strings of the 64 slots.
   */
  static BeginBake(styles: readonly string[]): void {
    console.assert(LightStyles.#savedA === null, 'LightStyles.BeginBake must be matched by EndBake');

    LightStyles.#savedA = LightStyles.lightstylevalue_a.slice();
    LightStyles.#savedB = LightStyles.lightstylevalue_b.slice();

    for (let slot = 0; slot < LIGHTSTYLE_COUNT; slot++) {
      const value = rendererCvars.fullbright.value === 0 ? LightStyles.BakedValue(styles[slot] ?? '') : 12;

      LightStyles.lightstylevalue_a[slot] = value;
      LightStyles.lightstylevalue_b[slot] = value;
    }

    LightStyles.#upload();
  }

  /** Puts back the values of the step that {@link LightStyles.BeginBake} replaced, and uploads them. */
  static EndBake(): void {
    if (LightStyles.#savedA === null || LightStyles.#savedB === null) {
      return;
    }

    LightStyles.lightstylevalue_a.set(LightStyles.#savedA);
    LightStyles.lightstylevalue_b.set(LightStyles.#savedB);
    LightStyles.#savedA = null;
    LightStyles.#savedB = null;
    LightStyles.#upload();
  }

  /** Writes both value arrays to their textures. */
  static #upload(): void {
    LightStyles.lightstyle_texture_a.bind(0);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, LIGHTSTYLE_COUNT, 1, gl.RED, gl.UNSIGNED_BYTE, LightStyles.lightstylevalue_a);
    LightStyles.lightstyle_texture_b.bind(0);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, LIGHTSTYLE_COUNT, 1, gl.RED, gl.UNSIGNED_BYTE, LightStyles.lightstylevalue_b);
  }
}

export default LightStyles;

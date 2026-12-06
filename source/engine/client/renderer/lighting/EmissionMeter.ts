import GL, { type GLTexture } from '../../GL.ts';
import { eventBus } from '../../../common/EventBus.ts';
import Frame from '../frame/Frame.ts';
import RenderTarget from '../frame/RenderTarget.ts';

let gl: WebGL2RenderingContext = null!;

eventBus.subscribe('gl.ready', () => {
  gl = GL.gl;
});

eventBus.subscribe('gl.shutdown', () => {
  EmissionMeter.Clear();
  gl = null!;
});

/** Edge of the target a texture is drawn into, in pixels. */
const MEASURE_SIZE = 32;

/** Pixels of the target. */
const PIXELS = MEASURE_SIZE * MEASURE_SIZE;

/**
 * Measures how much a texture glows: the average of what the lit programs write to their emissive output for it
 * (`texel.rgb * clamp(luminance.rgb + bias, 0, 1)`), found by drawing exactly that into a small target and reading it
 * back. Quake palette textures, qsmat images and model skins all go through the same measurement. It changes the
 * framebuffer, the viewport and the program, so it runs between frames (`EnvProbeBaker.Step` is run in the same spot).
 */
export class EmissionMeter {
  static #target: RenderTarget | null = null;
  static readonly #cache = new Map<GLTexture, Map<GLTexture, Map<number, readonly [number, number, number]>>>();
  static readonly #scratch = new Uint8Array(PIXELS * 4);

  /**
   * @param diffuse The color of the surface.
   * @param luminance Its luminance layer (the black texture for none).
   * @param bias What is added to the luminance: 1 for an entity with `EF_FULLBRIGHT` or `EF_MUZZLEFLASH`, else 0.
   * @returns The average emissive output, 0..1 per channel.
   */
  static Measure(diffuse: GLTexture, luminance: GLTexture, bias: number): readonly [number, number, number] {
    let byLuminance = EmissionMeter.#cache.get(diffuse);

    if (byLuminance === undefined) {
      byLuminance = new Map();
      EmissionMeter.#cache.set(diffuse, byLuminance);
    }

    let byBias = byLuminance.get(luminance);

    if (byBias === undefined) {
      byBias = new Map();
      byLuminance.set(luminance, byBias);
    }

    let result = byBias.get(bias);

    if (result === undefined) {
      result = EmissionMeter.#draw(diffuse, luminance, bias);
      byBias.set(bias, result);
    }

    return result;
  }

  /**
   * Forgets what was measured and frees the target; the next measurement draws again.
   */
  static Clear(): void {
    EmissionMeter.#cache.clear();
    EmissionMeter.#target?.free();
    EmissionMeter.#target = null;
  }

  /**
   * Forgets the measurements only, for a new map (the textures are new objects); keeps the target.
   */
  static ForgetMeasurements(): void {
    EmissionMeter.#cache.clear();
  }

  static #draw(diffuse: GLTexture, luminance: GLTexture, bias: number): readonly [number, number, number] {
    if (EmissionMeter.#target === null) {
      EmissionMeter.#target = new RenderTarget({
        name: 'emission-measure',
        color: [{ storage: 'texture', filter: 'nearest', format: 'rgba8' }],
        depth: null,
      });
      EmissionMeter.#target.resize(MEASURE_SIZE, MEASURE_SIZE);
    }

    const target = EmissionMeter.#target;
    const viewport = gl.getParameter(gl.VIEWPORT) as Int32Array;
    const depthTest = gl.isEnabled(gl.DEPTH_TEST);
    const cullFace = gl.isEnabled(gl.CULL_FACE);
    const blend = gl.isEnabled(gl.BLEND);
    const previous = RenderTarget.bound;

    Frame.beginPass('emission-measure', target);
    target.bind();
    gl.viewport(0, 0, MEASURE_SIZE, MEASURE_SIZE);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.BLEND);

    const program = GL.UseProgram('emission-measure')!;

    diffuse.bind(program.tDiffuse!);
    luminance.bind(program.tLuminance!);
    gl.uniform1f(program.uLuminanceBias!, bias);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.readPixels(0, 0, MEASURE_SIZE, MEASURE_SIZE, gl.RGBA, gl.UNSIGNED_BYTE, EmissionMeter.#scratch);
    Frame.endPass();

    RenderTarget.bindOutput(previous);

    gl.viewport(viewport[0], viewport[1], viewport[2], viewport[3]);
    EmissionMeter.#setEnabled(gl.DEPTH_TEST, depthTest);
    EmissionMeter.#setEnabled(gl.CULL_FACE, cullFace);
    EmissionMeter.#setEnabled(gl.BLEND, blend);

    const sum = [0, 0, 0];

    for (let pixel = 0; pixel < PIXELS; pixel++) {
      sum[0] += EmissionMeter.#scratch[pixel * 4];
      sum[1] += EmissionMeter.#scratch[pixel * 4 + 1];
      sum[2] += EmissionMeter.#scratch[pixel * 4 + 2];
    }

    return [sum[0] / (PIXELS * 255), sum[1] / (PIXELS * 255), sum[2] / (PIXELS * 255)];
  }

  static #setEnabled(capability: number, enabled: boolean): void {
    if (enabled) {
      gl.enable(capability);
    } else {
      gl.disable(capability);
    }
  }
}

export default EmissionMeter;

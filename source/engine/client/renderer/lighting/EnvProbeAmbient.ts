import GL, { type GLCubeTexture } from '../../GL.ts';
import { eventBus } from '../../../common/EventBus.ts';
import Frame from '../frame/Frame.ts';
import RenderTarget from '../frame/RenderTarget.ts';
import SavedDrawState from '../frame/SavedDrawState.ts';

let gl: WebGL2RenderingContext = null!;

eventBus.subscribe('gl.ready', () => {
  gl = GL.gl;
});

eventBus.subscribe('gl.shutdown', () => {
  EnvProbeAmbient.Forget();
  gl = null!;
});

/** The six directions of the cube: +X, -X, +Y, -Y, +Z, -Z. */
const AXIS_COUNT = 6;

/** Texels per face edge the shader sums over, `uSourceLod` is `log2(size / GRID)`. */
const GRID = 8;

/** A measurement the GPU has not finished yet. */
interface PendingReadback {
  readonly sync: WebGLSync;
  readonly buffer: WebGLBuffer;

  /** Whether the pixels are `FLOAT` (else `UNSIGNED_BYTE`). */
  readonly float: boolean;

  /** The 18 floats of the ambient cube that receive the result. */
  readonly out: Float32Array;
}

/**
 * Measures the ambient cube of a baked probe: the light a white surface facing each of +X, -X, +Y, -Y, +Z, -Z would
 * receive from the probe's picture (`envprobe-ambient` draws six pixels, one per axis). The result is read back without
 * ever stalling: the draw is followed by a fence, and {@link EnvProbeAmbient.Poll} collects what the GPU has finished,
 * a few frames later. Until then the cube holds what it held before (zeros for a probe never measured).
 */
export class EnvProbeAmbient {
  static #target: RenderTarget | null = null;
  static #targetIsFloat = false;
  static readonly #pending: PendingReadback[] = [];
  static readonly #floatPixels = new Float32Array(AXIS_COUNT * 4);
  static readonly #bytePixels = new Uint8Array(AXIS_COUNT * 4);
  static readonly #landed: Float32Array[] = [];

  /**
   * Draws the measurement of the scratch cube and queues its readback; puts back the framebuffer, viewport and draw
   * switches it changes, and leaves its program in use (`GL.UseProgram` keeps track of it). Run between frames (`EnvProbeBaker` runs it right after the filter, while the scratch still holds the
   * probe).
   * @param scratch The cube map the six faces of the probe were rendered into, with its mip chain made.
   * @param size Edge of a face of the scratch cube in texels, a power of two of at least 8.
   * @param hdr Whether the scratch cube is float (`rgba16f`); else `rgba8`, whose values clip at 1.
   * @param out Receives 18 floats (six RGB colors, +X first) once the GPU is done, see {@link EnvProbeAmbient.Poll}.
   */
  static Measure(scratch: GLCubeTexture, size: number, hdr: boolean, out: Float32Array): void {
    const target = EnvProbeAmbient.#ensureTarget(hdr);
    const saved = SavedDrawState.Save();

    Frame.beginPass('envprobe-ambient', target);
    target.bind();
    gl.viewport(0, 0, AXIS_COUNT, 1);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.BLEND);

    const program = GL.UseProgram('envprobe-ambient')!;

    scratch.bind(program.tSource!);
    gl.uniform1f(program.uSourceLod!, Math.max(Math.log2(size / GRID), 0));
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    const buffer = gl.createBuffer()!;

    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, AXIS_COUNT * 4 * (hdr ? 4 : 1), gl.STREAM_READ);
    // with a pack buffer bound the last argument is a byte offset, not an array
    gl.readPixels(0, 0, AXIS_COUNT, 1, gl.RGBA, hdr ? gl.FLOAT : gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);

    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)!;

    gl.flush();
    Frame.endPass();

    EnvProbeAmbient.#pending.push({ sync, buffer, float: hdr, out });

    saved.restore();
  }

  /**
   * Collects the measurements the GPU has finished, without waiting for the others.
   * @returns The arrays that received a result, oldest first (one array twice when both its measurements landed);
   * the caller writes the rows of the probes that show them again. Reused by the next call.
   */
  static Poll(): readonly Float32Array[] {
    const pending = EnvProbeAmbient.#pending;
    const landed = EnvProbeAmbient.#landed;
    let kept = 0;

    landed.length = 0;

    // oldest first: of two measurements of one probe that land together, the newer one has to be written last
    for (let index = 0; index < pending.length; index++) {
      const readback = pending[index];

      if (gl.getSyncParameter(readback.sync, gl.SYNC_STATUS) !== gl.SIGNALED) {
        pending[kept++] = readback;
        continue;
      }

      EnvProbeAmbient.#collect(readback);
      EnvProbeAmbient.#release(readback);
      landed.push(readback.out);
    }

    pending.length = kept;

    return landed;
  }

  /**
   * Deletes every measurement still in flight, for a new map and a changed probe size. What they would have written
   * belongs to probes that are gone.
   */
  static Cancel(): void {
    for (const readback of EnvProbeAmbient.#pending) {
      EnvProbeAmbient.#release(readback);
    }

    EnvProbeAmbient.#pending.length = 0;
  }

  /**
   * Cancels what is in flight and frees the target.
   */
  static Clear(): void {
    EnvProbeAmbient.Cancel();
    EnvProbeAmbient.#target?.free();
    EnvProbeAmbient.Forget();
  }

  /**
   * Drops what is in flight and the target without deleting them, for a context that is gone (`gl.shutdown`).
   */
  static Forget(): void {
    EnvProbeAmbient.#pending.length = 0;
    EnvProbeAmbient.#target = null;
  }

  static #collect(readback: PendingReadback): void {
    gl.bindBuffer(gl.COPY_READ_BUFFER, readback.buffer);

    if (readback.float) {
      gl.getBufferSubData(gl.COPY_READ_BUFFER, 0, EnvProbeAmbient.#floatPixels);
    } else {
      gl.getBufferSubData(gl.COPY_READ_BUFFER, 0, EnvProbeAmbient.#bytePixels);
    }

    gl.bindBuffer(gl.COPY_READ_BUFFER, null);

    for (let axis = 0; axis < AXIS_COUNT; axis++) {
      for (let channel = 0; channel < 3; channel++) {
        readback.out[axis * 3 + channel] = readback.float
          ? EnvProbeAmbient.#floatPixels[axis * 4 + channel]
          : EnvProbeAmbient.#bytePixels[axis * 4 + channel] / 255;
      }
    }
  }

  static #release(readback: PendingReadback): void {
    gl.deleteSync(readback.sync);
    gl.deleteBuffer(readback.buffer);
  }

  static #ensureTarget(hdr: boolean): RenderTarget {
    if (EnvProbeAmbient.#target !== null && EnvProbeAmbient.#targetIsFloat !== hdr) {
      EnvProbeAmbient.#target.free();
      EnvProbeAmbient.#target = null;
    }

    if (EnvProbeAmbient.#target === null) {
      EnvProbeAmbient.#target = new RenderTarget({
        name: 'envprobe-ambient',
        color: [{ storage: 'texture', filter: 'nearest', format: hdr ? 'rgba16f' : 'rgba8' }],
        depth: null,
      });
      EnvProbeAmbient.#target.resize(AXIS_COUNT, 1);
      EnvProbeAmbient.#targetIsFloat = hdr;
    }

    return EnvProbeAmbient.#target;
  }
}

export default EnvProbeAmbient;

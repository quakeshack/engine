import GL from '../../GL.ts';
import { eventBus } from '../../../common/EventBus.ts';
import RenderTarget from './RenderTarget.ts';

let gl: WebGL2RenderingContext = null!;

eventBus.subscribe('gl.ready', () => {
  gl = GL.gl;
});

eventBus.subscribe('gl.shutdown', () => {
  gl = null!;
});

/**
 * The draw state an off-screen pass in the middle of a frame changes, taken before it and put back after it: the bound
 * target, the viewport, depth test, face culling, blending and depth writes. For a pass that runs now and then (a probe
 * bake, a measurement); it reads the viewport back from GL, which allocates, so a pass of every frame that knows its
 * viewport sets it itself.
 */
export default class SavedDrawState {
  readonly #target: RenderTarget | null;
  readonly #viewport: Int32Array;
  readonly #depthTest: boolean;
  readonly #cullFace: boolean;
  readonly #blend: boolean;
  readonly #depthMask: boolean;

  private constructor() {
    this.#target = RenderTarget.bound;
    this.#viewport = gl.getParameter(gl.VIEWPORT) as Int32Array;
    this.#depthTest = gl.isEnabled(gl.DEPTH_TEST);
    this.#cullFace = gl.isEnabled(gl.CULL_FACE);
    this.#blend = gl.isEnabled(gl.BLEND);
    this.#depthMask = gl.getParameter(gl.DEPTH_WRITEMASK) as boolean;
  }

  /**
   * Takes the draw state as it is now.
   * @returns The state, for {@link SavedDrawState.restore}.
   */
  static Save(): SavedDrawState {
    return new SavedDrawState();
  }

  /**
   * Puts the state back as it was taken: binds the target again (the screen when there was none) and sets the viewport,
   * the switches and the depth writes.
   */
  restore(): void {
    RenderTarget.bindOutput(this.#target);
    gl.viewport(this.#viewport[0], this.#viewport[1], this.#viewport[2], this.#viewport[3]);
    SavedDrawState.#setSwitch(gl.DEPTH_TEST, this.#depthTest);
    SavedDrawState.#setSwitch(gl.CULL_FACE, this.#cullFace);
    SavedDrawState.#setSwitch(gl.BLEND, this.#blend);
    gl.depthMask(this.#depthMask);
  }

  /**
   * @param capability A GL capability.
   * @param on Whether it is enabled.
   */
  static #setSwitch(capability: number, on: boolean): void {
    if (on) {
      gl.enable(capability);
    } else {
      gl.disable(capability);
    }
  }
}

import Vector from '../../../../shared/Vector.ts';
import { eventBus } from '../../../common/EventBus.ts';
import GL from '../../GL.ts';
import Frame from '../frame/Frame.ts';
import RenderTarget from '../frame/RenderTarget.ts';
import EnvProbeBaker from '../lighting/EnvProbeBaker.ts';
import DefaultTextures from '../resources/DefaultTextures.ts';
import rendererCvars from '../resources/RendererCvars.ts';
import Camera from '../scene/Camera.ts';
import PostProcess from './PostProcess.ts';

let gl: WebGL2RenderingContext = null!;

eventBus.subscribe('gl.ready', () => {
  gl = GL.gl;
});

eventBus.subscribe('gl.shutdown', () => {
  // the context is going away with everything it owns, there is nothing to free
  ReflectionHistory.Forget();
  gl = null!;
});

/** The texture unit of `tReflectionHistory` in every program that reflects. */
const HISTORY_TEXTURE_UNIT = 17;

/** How much of the last history a capture keeps where it still shows the same surface (`r_ssr_temporal`): about ten frames. */
const TEMPORAL_BLEND = 0.9;

/**
 * The last frame's picture, at half resolution, that screen-space reflections march through. The forward shaders
 * reflect it instead of the current frame, which is not complete while they draw, so a reflection mixes with the
 * probe per fragment, exactly, with no second set of attachments to write.
 *
 * The color is in lit units, like the probes (display gamma undone, glow added again at `r_envprobe_emissive`), and
 * the alpha is the linear view depth of the nearest source texel, 0 where there is nothing to hit (the view model).
 * The halving weights each texel by 1 / (1 + luminance), so a lone bright speck cannot own a block and its mips and
 * blink in the reflections as the camera moves.
 * With `r_ssr_temporal` each capture is blended with the last one, reprojected by the two cameras and kept only where it
 * shows the same surface (depth) and within the range of the new frame's texels around it, so detail that crawls under
 * sub-texel camera moves does not flicker in the reflections. Two targets take turns: one is written while the other,
 * the last capture, is read. The depth in alpha is always the new frame's.
 * The history keeps the camera it was captured with: the shaders project with that one, so moving the camera needs no
 * special care, a ray that leaves the old view simply misses.
 *
 * Known over-brightening: the emissive output the glow is taken from also carries highlights, reflections and dynamic
 * light (`r_bloom_specular_strength`, `r_bloom_dlight_strength`), so in the history those are about
 * 1 + 0.33 × `r_envprobe_emissive` times too bright. A probe bake leaves them out of the emissive output; here the
 * emissive cannot tell glow from highlight without a third scene attachment, so it stays.
 */
export default class ReflectionHistory {
  /** The two half-resolution targets, mipmapped, created on the first capture; they take turns being written. */
  static readonly #targets: Array<RenderTarget | null> = [null, null];

  /** Which of `#targets` holds the latest capture. */
  static #latest = 0;

  /** Whether the target holds a frame that can be reflected. */
  static #valid = false;

  /** Where the camera was when the history was captured. */
  static readonly viewOrigin = new Vector();

  /** The rotation of the camera of the capture, 3 by 3. */
  static readonly viewAngles = new Float32Array(9);

  /** The projection of the camera of the capture, 4 by 4. */
  static readonly perspective = new Float32Array(16);

  /** The highest mip level of the history, the limit of the blur of a rough reflection. */
  static maxLod = 0;

  /**
   * Whether the frame should be captured and reflected: `r_ssr` and `r_envprobe` are on and the context renders to
   * float textures. Without that there is no SSR, the probes alone reflect.
   * @returns True when the history is wanted.
   */
  static wanted(): boolean {
    return rendererCvars.ssr.value !== 0 && rendererCvars.envProbe.value !== 0 && EnvProbeBaker.isHDR;
  }

  /**
   * @returns True when shaders may march through the history: it is wanted and holds a frame.
   */
  static get usable(): boolean {
    return ReflectionHistory.#valid && ReflectionHistory.wanted();
  }

  /**
   * Captures the scene that was just resolved, before the effects, the game's stack and the HUD touch it. When the
   * history is not wanted it only forgets the old picture, so turning `r_ssr` off and on again never shows a stale frame.
   */
  static capture(): void {
    if (!ReflectionHistory.wanted()) {
      ReflectionHistory.#valid = false;
      return;
    }

    const width = Math.max(1, Math.floor(PostProcess.width / 2));
    const height = Math.max(1, Math.floor(PostProcess.height / 2));
    const next = 1 - ReflectionHistory.#latest;
    const previous = ReflectionHistory.#ensureTarget(ReflectionHistory.#latest);
    const target = ReflectionHistory.#ensureTarget(next);

    for (const resized of [previous, target]) {
      if (resized.width !== width || resized.height !== height) {
        resized.resize(width, height);
        ReflectionHistory.#valid = false;
      }
    }

    // the last capture is of this place and size, or there is nothing to keep
    const blend = ReflectionHistory.#valid && rendererCvars.ssrTemporal.value !== 0 ? TEMPORAL_BLEND : 0;

    const color = PostProcess.colorTexture!;
    const emissive = PostProcess.emissiveTexture!;
    const depth = PostProcess.depthTexture!;
    const savedViewport = gl.getParameter(gl.VIEWPORT) as Int32Array;

    Frame.beginPass('reflection-history', target, color, [emissive, depth]);
    target.bind();
    gl.viewport(0, 0, width, height);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.BLEND);

    const program = GL.UseProgram('reflection-history')!;

    color.bind(program.tColor!);
    emissive.bind(program.tEmissive!);
    depth.bind(program.tDepth!);
    // never the target being written; the shader does not read it when the blend is 0
    previous.colorTexture(0).bind(program.tPrevious!);
    gl.uniform1f(program.uEmissiveScale!, rendererCvars.envProbeEmissive.value);
    gl.uniform1f(program.uTemporalBlend!, blend);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    Frame.endPass();

    target.colorTexture(0).bind(0);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    ReflectionHistory.maxLod = Math.floor(Math.log2(Math.max(width, height)));
    ReflectionHistory.#latest = next;

    ReflectionHistory.viewOrigin.set(Camera.refdef.vieworg);
    for (let i = 0; i < 9; i++) {
      ReflectionHistory.viewAngles[i] = Camera.rotation[i];
    }
    for (let i = 0; i < 16; i++) {
      ReflectionHistory.perspective[i] = Camera.perspective[i];
    }

    ReflectionHistory.#valid = true;

    RenderTarget.unbind();
    gl.viewport(savedViewport[0], savedViewport[1], savedViewport[2], savedViewport[3]);
  }

  /**
   * Binds the history to its texture unit for the frame, black when there is none to reflect.
   */
  static bindForFrame(): void {
    if (ReflectionHistory.usable) {
      ReflectionHistory.#targets[ReflectionHistory.#latest]!.colorTexture(0).bind(HISTORY_TEXTURE_UNIT);
      return;
    }

    DefaultTextures.blacktexture.bind(HISTORY_TEXTURE_UNIT);
  }

  /**
   * Forgets the captured frame: after a map change, the picture is of another place.
   */
  static invalidate(): void {
    ReflectionHistory.#valid = false;
  }

  /**
   * Lets go of the targets without freeing them, for a context that is gone.
   */
  static Forget(): void {
    ReflectionHistory.#targets.fill(null);
    ReflectionHistory.#valid = false;
  }

  /**
   * Frees the targets.
   */
  static Shutdown(): void {
    for (const target of ReflectionHistory.#targets) {
      target?.free();
    }

    ReflectionHistory.Forget();
  }

  /**
   * @param index Which of the two targets.
   * @returns The target, created when it is first needed.
   */
  static #ensureTarget(index: number): RenderTarget {
    ReflectionHistory.#targets[index] ??= new RenderTarget({
      name: `reflection-history-${index}`,
      color: [{ storage: 'texture', filter: 'linear', format: 'rgba16f' }],
      depth: null,
      persistent: true,
    });

    return ReflectionHistory.#targets[index];
  }
}

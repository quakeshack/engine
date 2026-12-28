import Vector from '../../../../shared/Vector.ts';
import { eventBus } from '../../../common/EventBus.ts';
import { BrushModel } from '../../../common/model/BSP.ts';
import { clientRuntimeState } from '../../ClientState.ts';
import FrameProfiler from '../../FrameProfiler.ts';
import GL, { GLRenderTexture, GLTextureArray, type GLProgramInfo } from '../../GL.ts';
import R from '../../R.ts';
import Frame from '../frame/Frame.ts';
import MipDownsampler from '../frame/MipDownsampler.ts';
import RenderTarget from '../frame/RenderTarget.ts';
import EnvProbeBaker from '../lighting/EnvProbeBaker.ts';
import type { BrushModelRenderer } from '../models/BrushModelRenderer.ts';
import { modelRendererRegistry } from '../models/ModelRendererRegistry.ts';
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
  ScreenSpaceReflections.Forget();
  gl = null!;
});

/**
 * How much of the last result the temporal pass keeps where it still applies: about twenty frames. At 0.9 the one ray a
 * pixel traces per frame still showed on rough floors as a shimmer, with the camera standing still as well.
 */
const HISTORY_WEIGHT = 0.95;

/**
 * How many frames the passes go on after the last surface that takes their result left the view. A frame that starts
 * without a last result shows the noise of one ray per pixel and takes about twenty frames to average it out, which would
 * show whenever a player turns away for a moment and back.
 */
const FRAMES_KEPT_RUNNING = 30;

/** What a color attachment of the small view is cleared to: no light, no reflection, and a fog factor that hides it all. */
const NOTHING_DRAWN = new Float32Array(4);

/** The layers of a result of the temporal pass, `TRACED_*_LAYER` in `screen-reflection.glsl`: the light, the ray. */
const TRACED_LAYERS = 2;

/**
 * Screen-space reflections, traced in a small view of their own before the scene is drawn (`docs/reflections.md`), so
 * what they cost depends on neither the scene's size nor its samples.
 *
 * The **small view** is the opaque scene drawn once more with the frame's camera, without MSAA and without the view
 * model, at twice the march's size and at most the scene's. Beside color and emissive its programs write what the color
 * holds of the probes' reflections and the surface it came from (`reflection-outputs.glsl`). Then full-screen passes run
 * on it ({@link ScreenSpaceReflections.Render}; the first draws once per level):
 *
 * 1. a depth pyramid of its depth (`ssr-hiz`), each level above the nearest of the four texels below;
 * 2. the march (`ssr-march`) at half its size (half the scene's, or `r_ssr_rows` rows where that is less): one reflected
 *    ray per block of pixels, drawn from the GGX lobe of a rough surface, traced through the pyramid, reading what it
 *    hits in the small view;
 * 3. the temporal pass (`ssr-resolve`), which blends the march with its last result, reprojected by where the
 *    reflection was, so the rays of many frames make one reflection and a hit that comes and goes is averaged.
 *
 * The opaque programs read that result while they shade the scene and put it in the place of their probe's reflection, in
 * proportion to the confidence, before gamma and fog (`screen-reflection.glsl`). They have it from
 * {@link ScreenSpaceReflections.BeginOpaquePass} to {@link ScreenSpaceReflections.EndOpaquePass} and nowhere else.
 *
 * Liquids and glass are drawn after this, blended, and march in their own fragments (`ssr.glsl`): through the same
 * pyramid, reading what they hit in a picture of the small view with the same swap made in it, at the march's resolution
 * and mipmapped as the planar pictures are (`ssr-source`, `ssr-downsample`), which the transparent pass asks for when it
 * has a liquid or glass that may march ({@link ScreenSpaceReflections.PrepareForwardMarch}).
 * The view model keeps its probe's reflection: it is drawn with a projection of its own.
 *
 * None of this runs while no surface in view takes the result (`BrushModelRenderer.takesScreenReflection`). Models take it
 * when it is there, but do not have the passes run: alone in view they keep their probe's reflection.
 */
export default class ScreenSpaceReflections {
  /** The small view: color, emissive, reflection and surface textures and a depth texture. */
  static #view: RenderTarget | null = null;

  /** Whether the small view is being drawn right now. */
  static #rendering = false;

  /** The depth pyramid: window depth, level 0 at the small view's size. */
  static #pyramid: GLRenderTexture | null = null;

  /** How many levels the pyramid has. */
  static #pyramidLevels = 0;

  /** The size the pyramid was created at. */
  static #pyramidWidth = 0;
  static #pyramidHeight = 0;

  /** Draws into one level of the pyramid at a time. */
  static #pyramidTarget: RenderTarget | null = null;

  /** The march's results, at the size of {@link ScreenSpaceReflections.#marchSize}: light times confidence and confidence, and the ray (`ssr-march.frag`). */
  static #march: RenderTarget | null = null;

  /**
   * The temporal pass's results, at the march's size: the light the rays found and the rays, a layer each. The two take
   * turns being written.
   */
  static readonly #resolved: Array<GLTextureArray | null> = [null, null];

  /** The size the results were created at. */
  static #resolvedWidth = 0;
  static #resolvedHeight = 0;

  /** Draws into both layers of one result. */
  static #resolveTarget: RenderTarget | null = null;

  /** Which of `#resolved` holds the latest result. */
  static #latest = 0;

  /** Whether the latest result is one the next frame may keep. */
  static #valid = false;

  /** The picture liquids and glass reflect: the march's size, mipmapped, lit units (`ssr-source.frag`). */
  static #source: RenderTarget | null = null;

  /** Whether the passes ran in this frame, so there is something for the opaque pass to show and to make `#source` from. */
  static #ranThisFrame = false;

  /** Fills the levels of `#source`, as the planar pictures' are filled, so a level is the same blur in both. */
  static readonly #sourceDownsampler = new MipDownsampler('ssr-source', 'ssr-downsample');

  /** Whether `#source` holds this frame's picture. */
  static #sourceReady = false;

  /** How many more frames the passes run without a surface in view that takes their result. */
  static #framesLeft = 0;

  /** Counts the frames, for the directions a rough surface draws. */
  static #frame = 0;

  /** The camera of the latest result, for the temporal pass of the next frame. */
  static readonly #previousViewOrigin = new Vector();
  static readonly #previousViewAngles = new Float32Array(9);
  static readonly #previousPerspective = new Float32Array(16);

  /**
   * Whether the frame may have screen-space reflections: `r_ssr` and `r_envprobe` are on and the probes are baked
   * into float textures. Without that the probes alone reflect, and no small view is drawn.
   * @returns True when the frame draws the small view and runs the passes if something in view takes their result, which
   * is only known once the visibility is. It has to capture the scene then.
   */
  static get wanted(): boolean {
    return rendererCvars.ssr.value !== 0 && rendererCvars.envProbe.value !== 0 && EnvProbeBaker.isHDR;
  }

  /**
   * Whether the small view is being drawn right now. Read where a pass draws for its own picture and not the frame's, as
   * `PlanarReflections.rendering` is: `brushBloomTermsWritten` (the emissive output holds the glow alone, since the march
   * adds it again like a probe does).
   * @returns True only while it is drawn.
   */
  static get rendering(): boolean {
    return ScreenSpaceReflections.#rendering;
  }

  /**
   * Draws the small view and runs the passes on it. Runs in `R.RenderScene` once everything the opaque scene is drawn
   * with is there (the visibility, the shadow maps, the dynamic lightmap, the planar pictures and the frame's uniforms)
   * and before `R.SetupGL`, which sets the viewport: only the target that was bound is put back. While they are off the
   * targets are freed; while nothing in view takes the result they are kept, and the last result is forgotten.
   * @param sceneWidth Width of the scene in pixels, as `R.SetupGL` sizes it.
   * @param sceneHeight Height of the scene in pixels.
   */
  static Render(sceneWidth: number, sceneHeight: number): void {
    ScreenSpaceReflections.#ranThisFrame = false;
    ScreenSpaceReflections.#sourceReady = false;

    if (!ScreenSpaceReflections.wanted) {
      // r_ssr or r_envprobe went off, or the targets went float-less: their memory is not kept for later
      ScreenSpaceReflections.#free();
      return;
    }

    if (!ScreenSpaceReflections.#needed()) {
      ScreenSpaceReflections.#valid = false;
      return;
    }

    const output = RenderTarget.bound;

    ScreenSpaceReflections.#ensureTargets(sceneWidth, sceneHeight);
    FrameProfiler.begin('small view');
    ScreenSpaceReflections.#drawView();
    FrameProfiler.end();

    ScreenSpaceReflections.#beginFullScreen();
    FrameProfiler.begin('depth pyramid');
    ScreenSpaceReflections.#buildPyramid();
    FrameProfiler.end();
    FrameProfiler.begin('march');
    ScreenSpaceReflections.#trace();
    FrameProfiler.end();
    FrameProfiler.begin('temporal');
    ScreenSpaceReflections.#resolve();
    FrameProfiler.end();

    ScreenSpaceReflections.#remember();

    RenderTarget.bindOutput(output);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
  }

  /**
   * Whether the passes run in this frame: a surface in view takes their result, or did within the last
   * {@link FRAMES_KEPT_RUNNING} frames. Called once per frame, it counts them.
   * @returns False when nothing would show the result.
   */
  static #needed(): boolean {
    const worldmodel = clientRuntimeState.worldmodel;
    const brushRenderer = modelRendererRegistry.getRendererForModelClass(BrushModel) as BrushModelRenderer | null;

    if (worldmodel !== null && brushRenderer !== null
      && brushRenderer.takesScreenReflection(worldmodel, clientRuntimeState.clientEntities.iterateVisibleEntities())) {
      ScreenSpaceReflections.#framesLeft = FRAMES_KEPT_RUNNING;
      return true;
    }

    if (ScreenSpaceReflections.#framesLeft === 0) {
      return false;
    }

    ScreenSpaceReflections.#framesLeft--;

    return true;
  }

  /**
   * Has the opaque programs show what the rays found, from here to {@link ScreenSpaceReflections.EndOpaquePass}: for the
   * world and the entities of the frame's own view, once its target is bound. Everything else that draws with them keeps
   * the probe alone: the small view itself, mirrored views, probe bakes, a model on the screen, the view model and what
   * is blended. Does nothing when the passes did not run in this frame.
   */
  static BeginOpaquePass(): void {
    if (!ScreenSpaceReflections.#ranThisFrame) {
      return;
    }

    console.assert(PostProcess.active, 'the scene is captured while the screen is reflected in it');

    ScreenSpaceReflections.#giveResult(ScreenSpaceReflections.#resolved[ScreenSpaceReflections.#latest]!, PostProcess.width, PostProcess.height, rendererCvars.ssrDebug.value);
  }

  /**
   * Takes the result back from the opaque programs, after {@link ScreenSpaceReflections.BeginOpaquePass}: a later frame
   * draws into it again.
   */
  static EndOpaquePass(): void {
    if (ScreenSpaceReflections.#ranThisFrame) {
      ScreenSpaceReflections.#giveResult(null, 0, 0, 0);
    }
  }

  /**
   * Sets what every program that reads the result has of it.
   * @param result The result, `null` for none.
   * @param width Width of the target the programs draw into.
   * @param height Height of that target.
   * @param debug What to show in place of the picture, `r_ssr_debug`.
   */
  static #giveResult(result: GLTextureArray | null, width: number, height: number, debug: number): void {
    GL.UnbindProgram();

    for (const program of GL.programs) {
      if (program.uTracedReflectionScale === undefined) {
        continue;
      }

      gl.useProgram(program.program);
      ScreenSpaceReflections.#bindResult(program, result, width, height);
      gl.uniform1i(program.uTracedReflectionDebug!, debug);
    }
  }

  /**
   * Gives a program the result for a target it draws into (`screen-reflection.glsl`).
   * @param program The program in use.
   * @param result The result, `null` for none.
   * @param width Width of the target.
   * @param height Height of the target.
   */
  static #bindResult(program: GLProgramInfo, result: GLTextureArray | null, width: number, height: number): void {
    if (result === null) {
      gl.uniform2f(program.uTracedReflectionScale!, 0.0, 0.0);
      DefaultTextures.emptyReflectionArray.bind(program.tTracedReflection!);
      return;
    }

    gl.uniform2f(program.uTracedReflectionScale!, ScreenSpaceReflections.#resolvedWidth / width, ScreenSpaceReflections.#resolvedHeight / height);
    result.bind(program.tTracedReflection!);
  }

  /**
   * Gets ready for passes that draw one triangle over the whole target: what is queued is drawn first, no vertex array
   * is bound, depth test, culling and blending are off.
   */
  static #beginFullScreen(): void {
    GL.StreamFlush();

    if (GL.currentVAO !== null) {
      GL.UnbindVAO();
    }

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.BLEND);
  }

  /**
   * Draws the opaque scene into the small view, with the camera and the uniforms of the frame.
   */
  static #drawView(): void {
    const target = ScreenSpaceReflections.#view!;

    Frame.beginPass('ssr-view', target);
    target.bind();
    gl.viewport(0, 0, target.width, target.height);
    gl.depthMask(true);
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);

    // color, emissive, reflection, surface: where nothing draws nothing reflects, and nothing can be seen in a reflection
    for (let i = 0; i < 4; i++) {
      gl.clearBufferfv(gl.COLOR, i, NOTHING_DRAWN);
    }

    gl.clear(gl.DEPTH_BUFFER_BIT);
    ScreenSpaceReflections.#rendering = true;

    try {
      R.RenderReflectedView();
      GL.StreamFlush();
    } finally {
      ScreenSpaceReflections.#rendering = false;
    }

    Frame.endPass();
  }

  /**
   * Makes sure the picture liquids and glass reflect is there for this frame (`ssr-source.frag`): the small view with
   * the screen's reflections in it, at the march's size, in the units of the probes and mipmapped. The transparent pass
   * asks for it before it draws anything, when it has something that may march (`TransparentPass.MayMarchScreen`), so a frame without
   * liquids or glass that march pays nothing. Made at most once a frame, then drawing goes back to the scene. Does
   * nothing when the passes did not run in this frame.
   */
  static PrepareForwardMarch(): void {
    if (!ScreenSpaceReflections.#ranThisFrame || ScreenSpaceReflections.#sourceReady) {
      return;
    }

    const output = RenderTarget.bound;

    ScreenSpaceReflections.#beginFullScreen();
    ScreenSpaceReflections.#makePicture();

    output!.bind();
    gl.viewport(0, 0, PostProcess.width, PostProcess.height);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
  }

  /**
   * Draws the picture of {@link ScreenSpaceReflections.PrepareForwardMarch} and its levels, leaving a target of its own
   * bound.
   * Depth test, culling and blending are off, no vertex array is bound.
   */
  static #makePicture(): void {
    const { width, height } = ScreenSpaceReflections.#march!;
    const view = ScreenSpaceReflections.#view!;
    const depth = view.depthTexture!;
    const [color, emissive, reflection, surface] = ScreenSpaceReflections.#viewTextures();

    ScreenSpaceReflections.#source ??= new RenderTarget({
      name: 'ssr-source',
      color: [{ storage: 'texture', filter: 'linear', format: 'rgba16f', mipmapped: true }],
      depth: null,
    });

    const target = ScreenSpaceReflections.#source;

    if (target.width !== width || target.height !== height) {
      target.resize(width, height);
    }

    const program = GL.UseProgram('ssr-source')!;

    Frame.beginPass('ssr-source', target, color, [emissive, depth, reflection, surface]);
    target.bind();
    gl.viewport(0, 0, width, height);

    color.bind(program.tColor!);
    emissive.bind(program.tEmissive!);
    depth.bind(program.tDepth!);
    reflection.bind(program.tReflection!);
    surface.bind(program.tSurface!);
    ScreenSpaceReflections.#bindResult(program, ScreenSpaceReflections.#resolved[ScreenSpaceReflections.#latest], view.width, view.height);
    gl.uniform1f(program.uEmissiveScale!, rendererCvars.envProbeEmissive.value);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    Frame.endPass();

    ScreenSpaceReflections.#releaseUnits(program.tColor!, program.tEmissive!, program.tDepth!, program.tReflection!, program.tSurface!);
    ScreenSpaceReflections.#bindResult(program, null, 0, 0);

    // level 0 weighted its pixels by brightness already (ssr-source.frag)
    const texture = target.openMipLevels();

    ScreenSpaceReflections.#sourceDownsampler.fill({
      width,
      height,
      maxMipLevel: target.maxMipLevel,
      frameInput: texture,
      bind: (unit: number) => {
        texture.bind(unit);
      },
      attachLevel: (levelTarget: RenderTarget, level: number) => {
        levelTarget.attachColorTexture(texture.texture, level);
      },
      release: (unit: number) => {
        DefaultTextures.null_texture.bind(unit);
      },
    }, 'rgba16f', false);
    ScreenSpaceReflections.#sourceReady = true;
  }

  /**
   * Gives a program that marches in its fragments (`turbulent`, `brush-refract`; `ssr.glsl`) the depth pyramid and the
   * picture of {@link ScreenSpaceReflections.PrepareForwardMarch}, and `uSSR` 1; without the picture (no screen
   * pass this frame, or it was not asked for) empty textures and `uSSR` 0, so the probes alone reflect.
   * @param program The program in use.
   */
  static bindForwardMarch(program: GLProgramInfo): void {
    if (!ScreenSpaceReflections.#sourceReady) {
      gl.uniform1f(program.uSSR!, 0.0);
      ScreenSpaceReflections.unbindForwardMarch(program);
      return;
    }

    gl.uniform1f(program.uSSR!, 1.0);
    gl.uniform1i(program.uHiZLevels!, ScreenSpaceReflections.#pyramidLevels);
    gl.uniform1f(program.uScreenReflectionMaxLod!, ScreenSpaceReflections.#source!.maxMipLevel);
    ScreenSpaceReflections.#pyramid!.bind(program.tHiZ!);
    ScreenSpaceReflections.#source!.colorTexture(0).bind(program.tScreenReflection!);
  }

  /**
   * Puts empty textures on the units of {@link ScreenSpaceReflections.bindForwardMarch}, so the pyramid and the
   * picture are not left where another program samples its own maps.
   * @param program The program the units belong to.
   */
  static unbindForwardMarch(program: GLProgramInfo): void {
    DefaultTextures.null_texture.bind(program.tHiZ!);
    DefaultTextures.null_texture.bind(program.tScreenReflection!);
  }

  /**
   * Forgets the last result: after a map change, or while the passes did not run.
   */
  static invalidate(): void {
    ScreenSpaceReflections.#valid = false;
    ScreenSpaceReflections.#framesLeft = 0;
    ScreenSpaceReflections.#ranThisFrame = false;
    ScreenSpaceReflections.#sourceReady = false;
  }

  /**
   * Lets go of the targets without freeing them, for a context that is gone.
   */
  static Forget(): void {
    ScreenSpaceReflections.#view = null;
    ScreenSpaceReflections.#pyramid = null;
    ScreenSpaceReflections.#pyramidTarget = null;
    ScreenSpaceReflections.#pyramidLevels = 0;
    ScreenSpaceReflections.#pyramidWidth = 0;
    ScreenSpaceReflections.#pyramidHeight = 0;
    ScreenSpaceReflections.#march = null;
    ScreenSpaceReflections.#resolved.fill(null);
    ScreenSpaceReflections.#resolvedWidth = 0;
    ScreenSpaceReflections.#resolvedHeight = 0;
    ScreenSpaceReflections.#resolveTarget = null;
    ScreenSpaceReflections.#source = null;
    ScreenSpaceReflections.#sourceDownsampler.forget();
    ScreenSpaceReflections.#valid = false;
    ScreenSpaceReflections.#framesLeft = 0;
    ScreenSpaceReflections.#ranThisFrame = false;
    ScreenSpaceReflections.#sourceReady = false;
  }

  /**
   * Frees the targets, when the frame has no screen-space reflections; they are made again when it has.
   */
  static #free(): void {
    ScreenSpaceReflections.#view?.free();
    ScreenSpaceReflections.#pyramid?.free();
    ScreenSpaceReflections.#pyramidTarget?.free();
    ScreenSpaceReflections.#march?.free();

    ScreenSpaceReflections.#resolveTarget?.free();

    for (const result of ScreenSpaceReflections.#resolved) {
      result?.free();
    }

    ScreenSpaceReflections.#source?.free();
    ScreenSpaceReflections.#sourceDownsampler.free();
    ScreenSpaceReflections.Forget();
  }

  /**
   * The size of the march, of the temporal pass and of the picture liquids and glass reflect: half the scene's, or
   * `r_ssr_rows` rows at the scene's proportions where that is less.
   * @param width The scene's width.
   * @param height The scene's height.
   * @returns The width and the height.
   */
  static #marchSize(width: number, height: number): [number, number] {
    const halfHeight = Math.max(1, Math.ceil(height / 2));
    const rows = rendererCvars.ssrRows.value;

    if (halfHeight <= rows) {
      return [Math.max(1, Math.ceil(width / 2)), halfHeight];
    }

    return [Math.max(1, Math.round(width * rows / height)), rows];
  }

  /**
   * Creates the targets on first use and sizes them to the scene; a new size forgets the last result.
   * @param width The scene's width.
   * @param height The scene's height.
   */
  static #ensureTargets(width: number, height: number): void {
    const [marchWidth, marchHeight] = ScreenSpaceReflections.#marchSize(width, height);

    // the size of the pyramid's level 0: finer than the march, so the outlines of what is hit are too
    const viewWidth = Math.min(width, marchWidth * 2);
    const viewHeight = Math.min(height, marchHeight * 2);

    // 8 bits as the scene's color: what is read from it is no brighter than what is seen
    ScreenSpaceReflections.#view ??= new RenderTarget({
      name: 'ssr-view',
      color: [
        { storage: 'texture', filter: 'linear' },
        { storage: 'texture', filter: 'linear' },
        { storage: 'texture', filter: 'nearest' },
        { storage: 'texture', filter: 'nearest' },
      ],
      depth: { storage: 'texture', filter: 'nearest' },
    });

    ScreenSpaceReflections.#march ??= new RenderTarget({
      name: 'ssr-march',
      color: [
        { storage: 'texture', filter: 'nearest', format: 'rgba16f' },
        { storage: 'texture', filter: 'nearest', format: 'rgba16f' },
      ],
      depth: null,
    });

    ScreenSpaceReflections.#resolveTarget ??= new RenderTarget({ name: 'ssr-resolved', color: [], depth: null });
    ScreenSpaceReflections.#pyramidTarget ??= new RenderTarget({ name: 'ssr-hiz', color: [], depth: null });

    ScreenSpaceReflections.#view.resize(viewWidth, viewHeight);
    ScreenSpaceReflections.#march.resize(marchWidth, marchHeight);

    if (ScreenSpaceReflections.#resolvedWidth !== marchWidth || ScreenSpaceReflections.#resolvedHeight !== marchHeight) {
      ScreenSpaceReflections.#createResults(marchWidth, marchHeight);
    }

    if (ScreenSpaceReflections.#pyramidWidth !== viewWidth || ScreenSpaceReflections.#pyramidHeight !== viewHeight) {
      ScreenSpaceReflections.#createPyramid(viewWidth, viewHeight);
    }
  }

  /**
   * What the passes read of the small view beside its depth.
   * @returns Its color, its emissive, what its color holds of the probes' reflections (in alpha how much what is
   * reflected weighs) and the surfaces it was taken from (normal, roughness, fog factor).
   */
  static #viewTextures(): [color: GLRenderTexture, emissive: GLRenderTexture, reflection: GLRenderTexture, surface: GLRenderTexture] {
    const view = ScreenSpaceReflections.#view!;

    return [view.colorTexture(0), view.colorTexture(1), view.colorTexture(2), view.colorTexture(3)];
  }

  /**
   * Creates the two textures the temporal pass writes in turn. They hold nothing yet, so there is no last result.
   * @param width The march's width.
   * @param height The march's height.
   */
  static #createResults(width: number, height: number): void {
    for (let i = 0; i < ScreenSpaceReflections.#resolved.length; i++) {
      ScreenSpaceReflections.#resolved[i]?.free();

      const result = new GLTextureArray();

      result.bind(0);
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA16F, width, height, TRACED_LAYERS);
      // filtered where the temporal pass reads the last result between texels, everything else reads texels
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      ScreenSpaceReflections.#resolved[i] = result;
    }

    ScreenSpaceReflections.#resolvedWidth = width;
    ScreenSpaceReflections.#resolvedHeight = height;
    ScreenSpaceReflections.#valid = false;
  }

  /**
   * Creates the pyramid's texture with every level down to 1 × 1, 32-bit float depth, sampled texel by texel.
   * @param width Level 0's width.
   * @param height Level 0's height.
   */
  static #createPyramid(width: number, height: number): void {
    ScreenSpaceReflections.#pyramid?.free();

    const pyramid = new GLRenderTexture();
    const levels = Math.floor(Math.log2(Math.max(width, height))) + 1;

    pyramid.bindForUpdate(0);
    gl.texStorage2D(gl.TEXTURE_2D, levels, gl.R32F, width, height);
    // a mipmapped filter, or texelFetch of a level above the base reads nothing; R32F is never filtered anyway
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST_MIPMAP_NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    ScreenSpaceReflections.#pyramid = pyramid;
    ScreenSpaceReflections.#pyramidLevels = levels;
    ScreenSpaceReflections.#pyramidWidth = width;
    ScreenSpaceReflections.#pyramidHeight = height;
  }

  /**
   * Fills the pyramid: level 0 from the small view's depth, then each level from the one below. While a level is drawn the
   * texture's base and top levels are the one below, so the level drawn into is never one that is sampled.
   */
  static #buildPyramid(): void {
    const width = ScreenSpaceReflections.#pyramidWidth;
    const height = ScreenSpaceReflections.#pyramidHeight;
    const pyramid = ScreenSpaceReflections.#pyramid!;
    const target = ScreenSpaceReflections.#pyramidTarget!;
    const depth = ScreenSpaceReflections.#view!.depthTexture!;
    const program = GL.UseProgram('ssr-hiz')!;

    Frame.beginPass('ssr-hiz', target, depth);
    target.bind();

    for (let level = 0; level < ScreenSpaceReflections.#pyramidLevels; level++) {
      if (level === 0) {
        depth.bind(program.tSource!);
      } else {
        pyramid.bindForUpdate(program.tSource!);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_BASE_LEVEL, level - 1);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, level - 1);
      }

      target.attachColorTexture(pyramid.texture, level);
      gl.viewport(0, 0, Math.max(1, width >> level), Math.max(1, height >> level));
      gl.uniform1i(program.uHalve!, level === 0 ? 0 : 1);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    pyramid.bindForUpdate(program.tSource!);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_BASE_LEVEL, 0);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, ScreenSpaceReflections.#pyramidLevels - 1);
    Frame.endPass();
  }

  /**
   * The march: one ray per 2 × 2 pixels of the small view.
   */
  static #trace(): void {
    const target = ScreenSpaceReflections.#march!;
    const depth = ScreenSpaceReflections.#view!.depthTexture!;
    const [color, emissive, reflection, surface] = ScreenSpaceReflections.#viewTextures();
    const program = GL.UseProgram('ssr-march')!;

    Frame.beginPass('ssr-march', target, color, [depth, emissive, reflection, surface]);
    target.bind();
    gl.viewport(0, 0, target.width, target.height);

    depth.bind(program.tDepth!);
    ScreenSpaceReflections.#pyramid!.bind(program.tHiZ!);
    color.bind(program.tColor!);
    emissive.bind(program.tEmissive!);
    reflection.bind(program.tReflection!);
    surface.bind(program.tSurface!);
    gl.uniform1f(program.uEmissiveScale!, rendererCvars.envProbeEmissive.value);
    gl.uniform1i(program.uHiZLevels!, ScreenSpaceReflections.#pyramidLevels);
    gl.uniform1i(program.uFrame!, ScreenSpaceReflections.#frame);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    Frame.endPass();

    ScreenSpaceReflections.#releaseUnits(program.tDepth!, program.tColor!, program.tEmissive!, program.tReflection!, program.tSurface!);
  }

  /**
   * The temporal pass: the march blended with the last result, into the other one of the two. The results are array
   * textures, which the frame's record does not know: that the one read is never the one drawn into is up to `#latest`.
   */
  static #resolve(): void {
    const next = 1 - ScreenSpaceReflections.#latest;
    const previous = ScreenSpaceReflections.#resolved[ScreenSpaceReflections.#latest]!;
    const target = ScreenSpaceReflections.#resolveTarget!;
    const march = ScreenSpaceReflections.#march!;
    const program = GL.UseProgram('ssr-resolve')!;

    Frame.beginPass('ssr-resolve', target, march.colorTexture(0), [march.colorTexture(1)]);
    target.bind();
    target.attachColorLayers(ScreenSpaceReflections.#resolved[next]!.texture, 0, TRACED_LAYERS);
    gl.viewport(0, 0, march.width, march.height);

    march.colorTexture(0).bind(program.tHit!);
    march.colorTexture(1).bind(program.tRay!);
    previous.bind(program.tHistory!);
    gl.uniform1f(program.uHistoryWeight!, ScreenSpaceReflections.#valid ? HISTORY_WEIGHT : 0.0);
    gl.uniform3fv(program.uPreviousViewOrigin!, ScreenSpaceReflections.#previousViewOrigin);
    gl.uniformMatrix3fv(program.uPreviousViewAngles!, false, ScreenSpaceReflections.#previousViewAngles);
    gl.uniformMatrix4fv(program.uPreviousPerspective!, false, ScreenSpaceReflections.#previousPerspective);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    Frame.endPass();

    ScreenSpaceReflections.#latest = next;
  }

  /**
   * Puts the empty texture on the units a pass read a target's attachments on: that target is drawn into again (the
   * small view by the next frame), and a program that samples one of those units without binding it would read what it
   * draws into.
   * @param units The units.
   */
  static #releaseUnits(...units: number[]): void {
    for (const unit of units) {
      DefaultTextures.null_texture.bind(unit);
    }
  }

  /**
   * Keeps the camera of this frame for the temporal pass of the next one, counts the frame and notes that the passes
   * ran, so the opaque pass can show their result and the picture of the forward march made from what they left.
   */
  static #remember(): void {
    ScreenSpaceReflections.#previousViewOrigin.set(Camera.refdef.vieworg);

    for (let i = 0; i < 9; i++) {
      ScreenSpaceReflections.#previousViewAngles[i] = Camera.rotation[i];
    }

    for (let i = 0; i < 16; i++) {
      ScreenSpaceReflections.#previousPerspective[i] = Camera.perspective[i];
    }

    ScreenSpaceReflections.#valid = true;
    ScreenSpaceReflections.#ranThisFrame = true;
    ScreenSpaceReflections.#frame = (ScreenSpaceReflections.#frame + 1) % 1024;
  }
}

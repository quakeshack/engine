import GL, { GLRenderTexture } from '../../GL.ts';
import Cvar from '../../../common/Cvar.ts';
import VID from '../../VID.ts';
import Host from '../../../common/Host.ts';
import PostProcessEffect, { type PostProcessOutput } from './PostProcessEffect.ts';
import PostProcessEntries, { type ResolvedPostProcessEntry } from './PostProcessEntries.ts';
import Frame from '../frame/Frame.ts';
import RenderTarget from '../frame/RenderTarget.ts';
import { eventBus } from '../../../common/EventBus.ts';
import type { ScreenRect } from '../scene/Camera.ts';
import FrameProfiler from '../../FrameProfiler.ts';
import RenderStats from '../scene/RenderStats.ts';
import type { PostProcessPulseDescriptor, PostProcessPulseOptions, PostProcessStack, PostProcessStackOptions } from '../../../../shared/GameInterfaces.ts';

let gl: WebGL2RenderingContext = null!;

eventBus.subscribe('gl.ready', () => {
  gl = GL.gl;
});

eventBus.subscribe('gl.shutdown', () => {
  gl = null!;
});

/** A scene of more pixels than this counts as high resolution for `gl_msaa_highres`: more than 2560 × 1440. */
const HIGH_RESOLUTION_PIXELS = 2560 * 1440;

/**
 * Post-process rendering infrastructure with an effect pipeline.
 *
 * Manages a scene framebuffer with color and depth texture attachments,
 * enabling depth-aware effects like volumetric fog during scene rendering.
 *
 * After scene rendering, registered effects (warp, motion blur, flash, etc.)
 * are applied in order via a ping-pong FBO resolve chain. Each effect reads
 * from one texture and writes to another, with the final result blitted to
 * the default framebuffer (screen).
 *
 * Passes that need the depth of the scene while it is drawn (turbulent surfaces, fog volumes) sample the copy that
 * {@link PostProcess.sceneDepthCopy} keeps, and passes that refract what is behind them sample the copy of its color
 * that {@link PostProcess.copySceneColor} makes. Neither is part of the post-resolve effect pipeline.
 */
export default class PostProcess {
  // ─── Scene target (depth-aware rendering) ────────────────────────

  /**
   * The scene: color and emissive textures and a depth texture, drawn into when nothing is multisampled, and while
   * {@link PostProcess.requestSurfaceOutputs} asks for them the reflection and surface textures of the opaque pass.
   */
  static scene: RenderTarget | null = null;

  /**
   * Depth-only target whose texture holds a copy of the depth of what is being drawn into the scene, made by
   * {@link PostProcess.copySceneDepth}. A pass samples this one, never the depth texture of the scene itself, which
   * is attached to the framebuffer that is drawn into.
   */
  static depthCopy: RenderTarget | null = null;

  /** Whether {@link PostProcess.depthCopy} still holds the depth of the scene, see {@link PostProcess.sceneDepthCopy}. */
  static #depthCopyCurrent = false;

  /**
   * Color target whose texture holds a copy of the color drawn into the scene so far, made by
   * {@link PostProcess.copySceneColor} for the passes that refract what is behind them.
   */
  static colorCopy: RenderTarget | null = null;

  /** Current scene FBO width in pixels. */
  static width = 0;

  /** Current scene FBO height in pixels. */
  static height = 0;

  /** Whether the PostProcess system is currently active (FBO bound). */
  static active = false;

  // ─── MSAA (multisampled scene FBO) ───────────────────────────────

  /** MSAA sample count (0 = off, 2/4/8). */
  static msaa: Cvar | null = null;

  /** Most MSAA samples of a scene of more than {@link HIGH_RESOLUTION_PIXELS} (0 = as many as `gl_msaa` says). */
  static msaaHighResolution: Cvar | null = null;

  /**
   * Multisampled scene target: color renderbuffers in the order of the attachments of {@link PostProcess.scene}
   * (color, emissive, and the optional reflection and surface) and a depth renderbuffer.
   */
  static msaaTarget: RenderTarget | null = null;

  /** Current MSAA sample count (0 = disabled). */
  static msaaSamples = 0;

  /** Whether the frame wants the reflection and surface outputs, see {@link PostProcess.requestSurfaceOutputs}. */
  static #surfaceOutputsRequested = false;

  /** Whether this frame's multisampled scene was resolved after the opaque pass, see {@link PostProcess.resolveSurfaceOutputs}. */
  static #surfaceOutputsResolved = false;

  // ─── Turbulent boundary depth FBO (underwater fog) ───────────────

  /**
   * Depth-only target for capturing turbulent surface depths before the main
   * scene render. Used by the underwater fog effect to determine where the
   * water surface boundary is per-pixel.
   */
  static turbulentBoundary: RenderTarget | null = null;

  // ─── Ping-pong targets for effect chaining ───────────────────────

  /** Ping target for effect chaining. */
  static ping: RenderTarget | null = null;

  /** Pong target for effect chaining. */
  static pong: RenderTarget | null = null;

  /** Ping-pong FBO width. */
  static ppWidth = 0;

  /** Ping-pong FBO height. */
  static ppHeight = 0;

  // ─── Effect pipeline ─────────────────────────────────────────────

  /** Registered effects, applied in order. */
  static effects: PostProcessEffect[] = [];

  /**
   * The gameplay-driven entries: the stack of each channel, with its fades, and the pulses. The entries name
   * effects of {@link PostProcess.effects} by id.
   */
  static readonly entries = new PostProcessEntries((id) => PostProcess.getEffect(id));

  /** The clock reading of the last {@link PostProcess.advance}, `null` before the first. */
  static #lastAdvanceTime: number | null = null;

  /** What the chain tells an effect about where it draws; one object for all of them, see {@link PostProcessOutput}. */
  static readonly #output: PostProcessOutput = { target: null, viewport: new Int32Array(4) };

  /**
   * Color texture of the scene.
   * @returns The texture, `null` before {@link PostProcess.init}.
   */
  static get colorTexture(): GLRenderTexture | null {
    return PostProcess.scene?.colorTexture(0) ?? null;
  }

  /**
   * Emissive texture of the scene, the second color attachment.
   * @returns The texture, `null` before {@link PostProcess.init}.
   */
  static get emissiveTexture(): GLRenderTexture | null {
    return PostProcess.scene?.colorTexture(1) ?? null;
  }

  /**
   * What the opaque pass reflects: in RGB the reflection its color holds (added before gamma and fog, so already
   * weighted, and like the color no brighter than 1), in A that weight, 0 where nothing reflects. Resolved with the
   * scene. The sky and the opaque pass write every pixel they draw and nothing clears it: where neither drew (the
   * depth at the far plane, the void outside the map) it holds what an earlier frame left.
   * @returns The texture, `null` while the frame does not draw it (see {@link PostProcess.requestSurfaceOutputs}).
   */
  static get reflectionTexture(): GLRenderTexture | null {
    return PostProcess.scene?.optionalAttached ? PostProcess.scene.colorTexture(2) : null;
  }

  /**
   * The surfaces of the opaque pass: in RG the normal the reflection was taken along (world space, octahedral as
   * `encodeSurfaceNormal` in `surface-encoding.glsl` stores it), in B the roughness, in A the fog factor (1 without
   * fog). Where the reflection's weight is 0 it says nothing. Resolved with the scene: an edge pixel holds the average
   * of its samples.
   * @returns The texture, `null` while the frame does not draw it (see {@link PostProcess.requestSurfaceOutputs}).
   */
  static get surfaceTexture(): GLRenderTexture | null {
    return PostProcess.scene?.optionalAttached ? PostProcess.scene.colorTexture(3) : null;
  }

  /**
   * Depth texture of the scene. Once the scene is resolved it is what the effects of the chain read; while the scene
   * is drawn it is attached to the framebuffer (unless the frame is multisampled), so a pass samples
   * {@link PostProcess.sceneDepthCopy} instead. A multisampled frame resolves it at its end only when an effect that
   * is applied lists it in its {@link PostProcessEffect.sampledTextures}: an effect that reads it has to.
   * @returns The texture, `null` before {@link PostProcess.init}.
   */
  static get depthTexture(): GLRenderTexture | null {
    return PostProcess.scene?.depthTexture ?? null;
  }

  /**
   * Depth texture of the turbulent boundary pass.
   * @returns The texture, `null` before {@link PostProcess.init}.
   */
  static get turbulentBoundaryDepthTexture(): GLRenderTexture | null {
    return PostProcess.turbulentBoundary?.depthTexture ?? null;
  }

  /**
   * Register a post-process effect. Effects are applied in the order
   * they are added. Each effect's {@link PostProcessEffect.init} is
   * called during registration.
   */
  static addEffect(effect: PostProcessEffect): void {
    effect.init();
    PostProcess.effects.push(effect);
  }

  /**
   * Replaces the stack of a channel. It is applied from the next rendered frame on.
   * @param stack The entries in the order they are applied.
   * @param options The channel, and the seconds to cross-fade from the previous stack of that channel.
   */
  static setStack(stack: PostProcessStack, options?: PostProcessStackOptions): void {
    PostProcess.entries.setStack(stack, options);
  }

  /**
   * Removes the stack of a channel at once; pulses that are running end on their own.
   * @param channel The channel, every channel when left out.
   */
  static clearStack(channel?: string): void {
    PostProcess.entries.clearStack(channel);
  }

  /**
   * Starts an entry that lives for the time its timing says and then removes itself. A pulse that is running
   * under the same key starts over.
   * @param descriptor The entry and its timing.
   * @param options The channel it is composed with.
   */
  static pulse(descriptor: PostProcessPulseDescriptor, options?: PostProcessPulseOptions): void {
    PostProcess.entries.pulse(descriptor, options);
  }

  /**
   * Whether a game has set a stack that is meant to stay.
   * @param channel The channel, any channel when left out.
   * @returns True when there is such an entry. Pulses and entries that fade out do not count.
   */
  static hasStack(channel?: string): boolean {
    return PostProcess.entries.hasStack(channel);
  }

  /**
   * Whether the game drives anything this frame: a stack, an entry that fades out, or a pulse.
   * @returns True when {@link PostProcess.resolveGameplayStack} or the resolve have something to apply.
   */
  static hasGameplayStack(): boolean {
    return PostProcess.entries.hasEntries();
  }

  /**
   * Lets the time since the previous call pass for the fades and pulses. Called once per rendered frame, on the
   * real clock: a fade keeps going over a paused game, where a menu blur is wanted most. A stalled frame moves
   * time by at most 0.1 s, so it does not skip a fade.
   */
  static advance(): void {
    const now = Host.realtime;
    const elapsed = PostProcess.#lastAdvanceTime === null ? 0 : now - PostProcess.#lastAdvanceTime;

    PostProcess.#lastAdvanceTime = now;
    PostProcess.entries.advance(elapsed);
  }

  /**
   * Get a registered effect by name.
   * @returns The effect with the given name, or undefined if not registered.
   */
  static getEffect(name: string): PostProcessEffect | undefined {
    return PostProcess.effects.find((e) => e.name === name);
  }

  /**
   * Whether any post-process effect is currently active.
   * @returns True when at least one registered effect is active.
   */
  static hasActiveEffects(): boolean {
    return PostProcess.effects.some((e) => e.active) || PostProcess.entries.hasEntries();
  }

  /** Whether the frame preparation asked for the scene to be captured, see {@link PostProcess.requestSceneCapture}. */
  static #sceneCaptureRequested = false;

  /**
   * Tells the post-process system whether something in the scene needs to sample the captured color or depth
   * (turbulent surfaces, fog volumes, underwater fog, refracting materials), independent of whether a screen-space
   * effect is active.
   * The frame preparation calls it every frame; the request stays until it is called again.
   */
  static requestSceneCapture(required: boolean): void {
    PostProcess.#sceneCaptureRequested = required;
  }

  /**
   * Whether the scene is rendered into the capture FBO this frame and resolved from it afterwards: something
   * asked for it with {@link PostProcess.requestSceneCapture}, or a screen-space effect needs the capture.
   * The single predicate for `R.SetupGL` (begin) and `ScreenFrame` (end and resolve).
   * @returns True when the frame goes through the capture FBO.
   */
  static needsSceneCapture(): boolean {
    return PostProcess.#sceneCaptureRequested || PostProcess.hasActiveEffects();
  }

  /**
   * Initialize the post-process system.
   * Creates the scene target, the MSAA target (storage is allocated when it is enabled), and ping-pong targets.
   */
  static init(): void {
    PostProcess.msaa = new Cvar('gl_msaa', '4', Cvar.FLAG.ARCHIVE, 'MSAA sample count (0 = off, 2/4/8), see gl_msaa_highres.');
    // a variable of its own, not another default of gl_msaa: that one is archived, so every configuration holds a 4
    PostProcess.msaaHighResolution = new Cvar('gl_msaa_highres', '2', Cvar.FLAG.ARCHIVE, 'Most MSAA samples of a picture larger than 2560 x 1440 pixels, where each one costs the most and shows the least. 0 = no limit, gl_msaa alone decides.', { min: 0, max: 16, integer: true });

    // the reflection and surface outputs of the opaque pass are there only while a frame asks for them
    PostProcess.scene = new RenderTarget({
      name: 'scene',
      color: [
        { storage: 'texture', filter: 'linear' },
        { storage: 'texture', filter: 'linear' },
        // 8 bits as the color: the reflection the color holds is no brighter than the color, and every touch of a
        // multisampled 1080p target costs milliseconds on an integrated GPU
        { storage: 'texture', filter: 'linear', optional: true },
        { storage: 'texture', filter: 'nearest', optional: true },
      ],
      depth: { storage: 'texture', filter: 'nearest' },
    });

    // Where the depth of the scene is copied to for the passes that sample it, see copySceneDepth().
    PostProcess.depthCopy = new RenderTarget({
      name: 'scene-depth-copy',
      color: [],
      depth: { storage: 'texture', filter: 'nearest' },
    });

    // Where the color of the scene is copied to for the passes that refract, see copySceneColor().
    PostProcess.colorCopy = new RenderTarget({
      name: 'scene-color-copy',
      color: [{ storage: 'texture', filter: 'linear' }],
      depth: null,
    });

    // Turbulent boundary depth target — depth-only, resized in resize().
    PostProcess.turbulentBoundary = new RenderTarget({
      name: 'turbulent-boundary',
      color: [],
      depth: { storage: 'texture', filter: 'nearest' },
    });

    // MSAA target with multisampled renderbuffers (storage allocated in resize()).
    PostProcess.msaaTarget = new RenderTarget({
      name: 'scene-msaa',
      color: [
        { storage: 'renderbuffer' },
        { storage: 'renderbuffer' },
        { storage: 'renderbuffer', optional: true },
        { storage: 'renderbuffer', optional: true },
      ],
      depth: { storage: 'renderbuffer' },
    });

    // Ping-pong targets for effect chaining
    PostProcess.ping = new RenderTarget({ name: 'post-process-ping', color: [{ storage: 'texture', filter: 'linear' }], depth: null });
    PostProcess.pong = new RenderTarget({ name: 'post-process-pong', color: [{ storage: 'texture', filter: 'linear' }], depth: null });
  }

  /**
   * Resize the scene targets to match the viewport dimensions, and follow `gl_msaa` and `gl_msaa_highres`: a change of
   * a variable is taken up here, the next time the scene is captured.
   */
  static resize(width: number, height: number): void {
    PostProcess.width = width;
    PostProcess.height = height;

    PostProcess.scene!.resize(width, height);
    PostProcess.depthCopy!.resize(width, height);
    PostProcess.colorCopy!.resize(width, height);
    PostProcess.turbulentBoundary!.resize(width, height);

    // Multisampled renderbuffers (if enabled)
    const samples = PostProcess.#samplesFor(width, height);

    PostProcess.msaaSamples = samples;

    if (samples > 0) {
      PostProcess.msaaTarget!.resize(width, height, samples);
    } else {
      // nothing is drawn into it, so it does not keep the memory
      PostProcess.msaaTarget!.resize(0, 0, 0);
    }

    PostProcess.scene!.attachOptional(PostProcess.#surfaceOutputsRequested);
    PostProcess.msaaTarget!.attachOptional(PostProcess.#surfaceOutputsRequested && samples > 0);
  }

  /**
   * The sample count of a scene: `gl_msaa`, for a large one at most `gl_msaa_highres`, and what the context supports.
   * @param width The scene's width.
   * @param height The scene's height.
   * @returns The samples, 0 for none.
   */
  static #samplesFor(width: number, height: number): number {
    const requested = Math.max(0, PostProcess.msaa!.value >> 0);
    const highResolutionLimit = PostProcess.msaaHighResolution!.value;
    const limited = highResolutionLimit > 0 && width * height > HIGH_RESOLUTION_PIXELS ? Math.min(requested, highResolutionLimit) : requested;

    return Math.min(limited, RenderTarget.limits.maxSamples);
  }

  /**
   * Says whether the frame's opaque pass is to write its reflection and surface outputs (for screen-space
   * reflections), set before the scene is captured. Their attachments take memory only while asked for: the next
   * {@link PostProcess.resize} attaches them at the scene's size, and they are released at once when not wanted (a
   * frame that does not capture the scene does not resize it).
   * @param required Whether the frame wants them.
   */
  static requestSurfaceOutputs(required: boolean): void {
    PostProcess.#surfaceOutputsRequested = required;

    if (!required) {
      PostProcess.scene?.attachOptional(false);
      PostProcess.msaaTarget?.attachOptional(false);
    }
  }

  /**
   * Draws the sky and the opaque pass into the reflection and surface outputs as well, when the frame captures the
   * scene and has them. Every program drawn until {@link PostProcess.endSurfaceOutputs} writes all four outputs
   * (`reflection-outputs.glsl`; the sky a weight of 0), since nothing clears them; the blended passes after draw into
   * color and emissive only.
   */
  static beginSurfaceOutputs(): void {
    const target = RenderTarget.bound;

    if (PostProcess.active && target !== null && target.optionalAttached) {
      target.drawToOptional(true);
    }
  }

  /** Back to drawing into color and emissive only, see {@link PostProcess.beginSurfaceOutputs}. */
  static endSurfaceOutputs(): void {
    const target = RenderTarget.bound;

    if (PostProcess.active && target !== null && target.optionalAttached) {
      target.drawToOptional(false);
    }
  }

  /**
   * Begin the turbulent boundary depth pre-pass.
   * Binds the depth-only boundary FBO, clears it to the far plane, and sets
   * the GL state needed to capture turbulent surface depths from both faces.
   * Call endTurbulentBoundaryPass when the pass is complete.
   */
  static beginTurbulentBoundaryPass(): void {
    PostProcess.turbulentBoundary!.bind();
    Frame.beginPass('turbulent-boundary', PostProcess.turbulentBoundary);
    gl.viewport(0, 0, PostProcess.width, PostProcess.height);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.depthFunc(gl.LESS);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);
    gl.clear(gl.DEPTH_BUFFER_BIT);
  }

  /**
   * End the turbulent boundary depth pre-pass and restore the scene FBO.
   */
  static endTurbulentBoundaryPass(): void {
    Frame.endPass();
    gl.enable(gl.CULL_FACE);
    // Restore whichever scene FBO was active before the pre-pass.
    (PostProcess.msaaSamples > 0 ? PostProcess.msaaTarget! : PostProcess.scene!).bind();
    gl.viewport(0, 0, PostProcess.width, PostProcess.height);
  }

  /**
   * Resize the ping-pong FBOs used for effect chaining.
   */
  static resizePingPong(width: number, height: number): void {
    if (PostProcess.ppWidth === width && PostProcess.ppHeight === height) {
      return;
    }

    PostProcess.ppWidth = width;
    PostProcess.ppHeight = height;

    PostProcess.ping!.resize(width, height);
    PostProcess.pong!.resize(width, height);

    // Notify effects of the new dimensions
    for (const effect of PostProcess.effects) {
      effect.resize(width, height);
    }
  }

  /**
   * Begin rendering the scene to the post-process FBO.
   * When MSAA is enabled, binds the multisampled FBO instead so the scene
   * is rendered with anti-aliasing. The MSAA FBO is resolved to the
   * texture FBO before depth sampling or at `end()`.
   */
  static begin(): void {
    const target = PostProcess.msaaSamples > 0 ? PostProcess.msaaTarget! : PostProcess.scene!;

    target.bind();

    gl.viewport(0, 0, PostProcess.width, PostProcess.height);
    gl.clearBufferfv(gl.COLOR, 0, [0.0, 0.0, 0.0, 0.0]);
    gl.clearBufferfv(gl.COLOR, 1, [0.0, 0.0, 0.0, 0.0]);
    // the reflection and surface outputs are not cleared: the sky and the opaque pass write every pixel they draw, and
    // a clear of them cost about 3 ms a frame multisampled at 1080p on an integrated GPU (see reflectionTexture)
    gl.clear(gl.DEPTH_BUFFER_BIT);
    PostProcess.active = true;
    PostProcess.#depthCopyCurrent = false;
    PostProcess.#surfaceOutputsResolved = false;
    Frame.beginPass('scene', target);
  }

  /**
   * Copies the depth of what is being drawn into the scene so far into a texture that a pass can sample while it goes
   * on drawing. The copy comes from the multisampled target when the frame is multisampled (the blit resolves it)
   * and from the scene otherwise, and the frame stays in the target it was in: the transparent geometry that follows
   * is multisampled as the opaque one is, and the scene is resolved once, by `end()`.
   *
   * The copy is made now: a pass that depends on depth drawn after this call asks again. Bind the returned texture
   * to a sampler unit, and put another texture on that unit when the pass is done if the unit is one that a later
   * draw expects to hold something of its own (unit 7, for one, is `tSpecular` of the brush shader). Development builds
   * assert that no pass samples a texture attached to its target; `r_framegraph` shows the pass that did.
   * @returns The depth texture of {@link PostProcess.depthCopy}.
   */
  static copySceneDepth(): GLRenderTexture {
    const source = RenderTarget.bound;
    const copy = PostProcess.depthCopy!;

    console.assert(source !== null && (source === PostProcess.scene || source === PostProcess.msaaTarget), 'the scene is the target while its depth is copied');

    // a multisampled scene has its depth in a renderbuffer, which is not a texture and is not an input of the pass
    Frame.beginPass('scene-depth-copy', copy, source === PostProcess.scene ? PostProcess.depthTexture : null);
    source!.bindForRead();
    copy.bindForDraw();
    gl.blitFramebuffer(0, 0, PostProcess.width, PostProcess.height, 0, 0, PostProcess.width, PostProcess.height, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
    Frame.endPass();
    RenderStats.c_scene_depth_copies++;

    source!.bind();
    PostProcess.#depthCopyCurrent = true;

    return copy.depthTexture!;
  }

  /**
   * The copy of the depth of the scene, made by {@link PostProcess.copySceneDepth} only when depth may have been
   * drawn since the last copy. A full-screen depth blit is expensive (more so multisampled), and the transparent
   * pass, which is where the copy is sampled, hardly ever writes depth: every pass that samples it can ask for it.
   *
   * The copy counts as stale once the frame begins and after {@link PostProcess.invalidateSceneDepthCopy}: whoever
   * writes depth after the copy may have been taken (an opaque liquid in the transparent pass, a pass that starts
   * after opaque geometry was drawn) says so, or the copy goes on showing the depth from before. The contract of
   * {@link PostProcess.copySceneDepth} on binding the texture applies.
   * @returns The depth texture of {@link PostProcess.depthCopy}.
   */
  static sceneDepthCopy(): GLRenderTexture {
    if (PostProcess.#depthCopyCurrent) {
      return PostProcess.depthCopy!.depthTexture!;
    }

    return PostProcess.copySceneDepth();
  }

  /**
   * Tells {@link PostProcess.sceneDepthCopy} that the depth of the scene may have changed since its last copy, so the
   * next pass that asks for it gets a new one.
   */
  static invalidateSceneDepthCopy(): void {
    PostProcess.#depthCopyCurrent = false;
  }

  /**
   * Copies the color of what is being drawn into the scene so far into the texture of {@link PostProcess.colorCopy},
   * so a pass can sample what is behind it while it goes on drawing. Like {@link PostProcess.copySceneDepth}, the
   * copy comes from the multisampled target when the frame is multisampled (the blit resolves it), the frame stays in
   * the target it was in, and the copy is a snapshot: a pass that has to see what was drawn after this call asks
   * again. Put another texture on the unit the copy was bound to when the pass is done if a later draw expects
   * something of its own there.
   *
   * The emissive is not copied: a refracting surface blends its own over it unshifted, which bloom blurs anyway, and
   * a second full-screen blit per copy is what made refraction expensive.
   *
   * Only `rect` is copied, a little more for filtering. Outside of it the copy still holds whatever was there before,
   * an older copy or the last frame, so a pass must not sample beyond the rectangle it asked for: it has to include
   * what the pass can reach by shifting.
   * @param rect The part of the scene that is sampled, the whole of it when left out.
   * @returns The target whose `colorTexture(0)` holds the color.
   */
  static copySceneColor(rect: ScreenRect | null = null): RenderTarget {
    const source = RenderTarget.bound;
    const copy = PostProcess.colorCopy!;
    const width = PostProcess.width;
    const height = PostProcess.height;

    // whole pixels around the rectangle, and one more: a linear sample at its edge reads the next pixel as well
    const x0 = rect === null ? 0 : Math.min(Math.max(Math.floor(rect.x0 * width) - 1, 0), width);
    const y0 = rect === null ? 0 : Math.min(Math.max(Math.floor(rect.y0 * height) - 1, 0), height);
    const x1 = rect === null ? width : Math.min(Math.max(Math.ceil(rect.x1 * width) + 1, x0), width);
    const y1 = rect === null ? height : Math.min(Math.max(Math.ceil(rect.y1 * height) + 1, y0), height);

    console.assert(source !== null && (source === PostProcess.scene || source === PostProcess.msaaTarget), 'the scene is the target while its color is copied');

    // a multisampled scene has its color in renderbuffers, which are not textures and not inputs of the pass
    Frame.beginPass('scene-color-copy', copy, source === PostProcess.scene ? PostProcess.colorTexture : null);
    source!.bindForRead();
    copy.bindForDraw();

    // the read buffer is state of the source framebuffer, and resolveMSAA() leaves the last attachment it read selected
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.blitFramebuffer(x0, y0, x1, y1, x0, y0, x1, y1, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    Frame.endPass();
    RenderStats.c_scene_color_copies++;

    source!.bind();

    return copy;
  }

  /**
   * Blit one color attachment of the read framebuffer into a texture-backed attachment 0 of the draw framebuffer,
   * resolving it when the source is multisampled. Some browsers reject `drawBuffers([COLOR_ATTACHMENT1])` during
   * blits, so the destination texture is temporarily rebound to slot 0, and the other slots are emptied, so that no
   * texture is attached twice; the caller puts the attachments back.
   * @param readAttachment Source color attachment.
   * @param targetTexture Destination texture.
   * @param width Resolve width in pixels.
   * @param height Resolve height in pixels.
   * @param attachments How many color attachments the draw framebuffer has.
   */
  static _resolveMSAAColorAttachment(readAttachment: GLenum, targetTexture: GLRenderTexture, width: number, height: number, attachments: number): void {
    gl.readBuffer(readAttachment);

    for (let i = 1; i < attachments; i++) {
      gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, null, 0);
    }

    targetTexture.attachToFramebuffer(gl.COLOR_ATTACHMENT0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
  }

  /**
   * Resolve the multisampled FBO to the texture-backed scene FBO.
   * Blits color and emissive, and the depth when an effect that is applied samples it, so the texture FBO has what the
   * effect pipeline reads. After this call, the texture FBO is bound as the active FRAMEBUFFER.
   */
  static resolveMSAA(): void {
    const scene = PostProcess.scene!;

    // the reflection and surface outputs only once a frame: nothing draws into them after the opaque pass; the depth
    // only for an effect that samples it, every other pass of the frame is over (about 0.3 to 0.6 ms multisampled at
    // 1080p on an integrated GPU)
    PostProcess.#resolveInto('msaa-resolve', scene.optionalAttached && !PostProcess.#surfaceOutputsResolved ? 4 : 2, PostProcess.#effectsSampleDepth());

    // the part of the frame that was multisampled is over: what is drawn from here on goes into the resolved scene
    Frame.continueIn(scene);
  }

  /**
   * Resolves the multisampled scene into the scene's textures after the opaque pass, for the passes that read it before
   * anything blended is drawn (`ScreenSpaceReflections`): color, emissive, the reflection and surface outputs, depth.
   * The frame goes on drawing into the multisampled target, which is bound again; {@link PostProcess.end} resolves
   * color, emissive and depth once more and leaves the two outputs as they are. A frame that is not multisampled
   * draws into the textures themselves and has nothing to resolve.
   */
  static resolveSurfaceOutputs(): void {
    console.assert(PostProcess.active, 'the scene is being drawn while it is resolved');

    if (PostProcess.msaaSamples === 0 || !PostProcess.scene!.optionalAttached) {
      return;
    }

    PostProcess.#resolveInto('msaa-resolve-opaque', 4, true);
    PostProcess.msaaTarget!.bind();
    PostProcess.#surfaceOutputsResolved = true;
  }

  /**
   * Whether an effect that may be applied to this frame's scene samples its depth ({@link PostProcessEffect.sampledTextures}):
   * one of the renderer's that is active, or one the game can stack while the game has a stack. Nothing else reads
   * the resolved depth once the scene is drawn.
   * @returns True when the end of the scene has to resolve the depth as well.
   */
  static #effectsSampleDepth(): boolean {
    const depth = PostProcess.depthTexture;
    const stacked = PostProcess.entries.hasEntries();

    for (const effect of PostProcess.effects) {
      if ((effect.active || (effect.stackable && stacked)) && effect.sampledTextures.includes(depth!)) {
        return true;
      }
    }

    return false;
  }

  /**
   * Blits the first color attachments, and the depth when asked, of the multisampled target into the scene's textures,
   * as a pass of its own, and leaves the scene bound.
   * @param pass What the pass is called in the frame's record.
   * @param attachments How many color attachments, from the first.
   * @param depth Whether the depth is resolved too.
   */
  static #resolveInto(pass: string, attachments: number, depth: boolean): void {
    const w = PostProcess.width;
    const h = PostProcess.height;
    const scene = PostProcess.scene!;
    // a scene with the optional outputs has four attachments to empty while one is blitted, whether all are resolved
    const present = scene.optionalAttached ? 4 : 2;

    Frame.beginPass(pass, scene);
    PostProcess.msaaTarget!.bindForRead();
    scene.bindForDraw();

    for (let i = 0; i < attachments; i++) {
      PostProcess._resolveMSAAColorAttachment(gl.COLOR_ATTACHMENT0 + i, scene.colorTexture(i), w, h, present);
    }

    scene.reattach();

    if (depth) {
      gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
    }

    scene.bind();
    Frame.endPass();
  }

  /**
   * End scene rendering. If MSAA is active, resolves the multisampled scene to the
   * texture FBO, once, so the color texture is available for the effect pipeline.
   * Then unbinds the FBO.
   *
   * A frame in which the scene was not drawn (a map that is loading, the console forced up) still ends the scene
   * and resolves it to the screen, which shows the picture of the last frame that drew it: there is nothing to
   * resolve and no framebuffer to leave then.
   */
  static end(): void {
    if (!PostProcess.active) {
      Frame.reuse(PostProcess.scene!);
      // The underwater fog of the picture samples the boundary depth of the frame that drew it, and it is still
      // active when the world is gone (a host error on the way to a disconnect), as the effects are decided by the
      // frame preparation, which does not run for a frame without a world.
      Frame.reuse(PostProcess.turbulentBoundary!);
      return;
    }

    if (PostProcess.msaaSamples > 0) {
      FrameProfiler.begin('msaa resolve');
      PostProcess.resolveMSAA();
      FrameProfiler.end();
    }
    Frame.endPass();
    RenderTarget.unbind();
    PostProcess.active = false;
  }

  /**
   * Resolve the scene to the screen, applying all active effects in order.
   * When no effects are active, performs a simple blit. When effects are
   * active, chains them using ping-pong FBOs.
   */
  static resolve(x: number, y: number, width: number, height: number, sceneTexture: GLRenderTexture): void {
    // the renderer's own effects in registration order, then what the game put in the final stage
    const activeEffects: Array<{ effect: PostProcessEffect; settings: object | null }> = PostProcess.effects
      .filter((e) => e.active)
      .map((effect) => ({ effect, settings: null }));

    for (const entry of PostProcess.entries.collect('final')) {
      const effect = PostProcess.getEffect(entry.id);

      if (effect !== undefined) {
        activeEffects.push({ effect, settings: entry.settings });
      }
    }

    if (activeEffects.length === 0) {
      // No effects — simple blit to screen
      Frame.beginPass('present', null, sceneTexture);
      PostProcess._blitToScreen(sceneTexture, x, y, width, height);
      Frame.endPass();
      return;
    }

    // Ensure ping-pong FBOs are sized correctly
    const pixelWidth = (width * VID.pixelRatio) >> 0;
    const pixelHeight = (height * VID.pixelRatio) >> 0;
    PostProcess.resizePingPong(pixelWidth, pixelHeight);

    // Save the current viewport (GL.Set2D has already set up 2D rendering)
    const savedViewport = gl.getParameter(gl.VIEWPORT) as Int32Array;

    gl.disable(gl.BLEND);

    let inputTexture = sceneTexture;
    const targets = [PostProcess.ping!, PostProcess.pong!];
    const output = PostProcess.#output;

    for (let i = 0; i < activeEffects.length; i++) {
      const isLast = (i === activeEffects.length - 1);
      const { effect, settings } = activeEffects[i];

      if (isLast) {
        // Last effect renders directly to screen
        RenderTarget.unbind();
        gl.viewport(savedViewport[0], savedViewport[1], savedViewport[2], savedViewport[3]);
        output.target = null;
        output.viewport.set(savedViewport);
        Frame.beginPass(effect.passName, null, inputTexture, effect.sampledTextures);
        FrameProfiler.begin(effect.passName);
        effect.apply(inputTexture, x, y, width, height, settings, output);
        FrameProfiler.end();
        Frame.endPass();
      } else {
        // Intermediate effects render to the next ping-pong FBO
        const target = targets[i % 2];
        target.bind();
        gl.viewport(0, 0, pixelWidth, pixelHeight);
        output.target = target;
        output.viewport[0] = 0;
        output.viewport[1] = 0;
        output.viewport[2] = pixelWidth;
        output.viewport[3] = pixelHeight;
        Frame.beginPass(effect.passName, target, inputTexture, effect.sampledTextures);
        FrameProfiler.begin(effect.passName);
        // Draw at ortho-space dimensions (VID.width/height) so the ortho matrix works
        effect.apply(inputTexture, 0, 0, VID.width, VID.height, settings, output);
        FrameProfiler.end();
        Frame.endPass();
        inputTexture = target.colorTexture(0);
      }
    }

    gl.enable(gl.BLEND);
  }

  /**
   * Apply the game-driven effect stack to the scene texture.
   * Chains each effect through ping-pong FBOs, then writes the final
   * result back into {@link PostProcess.colorTexture} so {@link PostProcess.resolve} can use
   * it without an FBO read/write hazard.
   */
  static resolveGameplayStack(): void {
    const entries: Array<{ effect: PostProcessEffect; settings: ResolvedPostProcessEntry['settings'] }> = [];

    for (const entry of PostProcess.entries.collect('scene')) {
      const effect = PostProcess.getEffect(entry.id);

      if (effect !== undefined) {
        entries.push({ effect, settings: entry.settings });
      }
    }

    if (entries.length === 0) {
      return;
    }

    const w = PostProcess.width;
    const h = PostProcess.height;
    PostProcess.resizePingPong(w, h);

    // the caller draws to the screen next, at the viewport it set up before
    const savedViewport = gl.getParameter(gl.VIEWPORT) as Int32Array;

    gl.disable(gl.BLEND);

    let input: GLRenderTexture = PostProcess.colorTexture!;
    const targets = [PostProcess.ping!, PostProcess.pong!];
    const output = PostProcess.#output;

    for (let i = 0; i < entries.length; i++) {
      const { effect, settings } = entries[i];
      const target = targets[i % 2];

      target.bind();
      gl.viewport(0, 0, w, h);
      output.target = target;
      output.viewport[0] = 0;
      output.viewport[1] = 0;
      output.viewport[2] = w;
      output.viewport[3] = h;
      Frame.beginPass(effect.passName, target, input, effect.sampledTextures);
      FrameProfiler.begin(effect.passName);
      effect.apply(input, 0, 0, VID.width, VID.height, settings, output);
      FrameProfiler.end();
      Frame.endPass();
      input = target.colorTexture(0);
    }

    // Write the final result back into COLOR_ATTACHMENT0 of the scene FBO so
    // that PostProcess.resolve() reads from colorTexture without a ping-pong
    // read/write hazard.
    PostProcess.scene!.bind();
    Frame.beginPass('gameplay-stack-writeback', PostProcess.scene, input);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
    gl.viewport(0, 0, w, h);
    PostProcess._blitToScreen(input, 0, 0, VID.width, VID.height);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    Frame.endPass();

    // Back to the screen, as `end()` left it. `resolve()` without an effect of the renderer blits to whatever is
    // bound, which was the scene FBO: nothing reached the screen and the HUD was drawn into the FBO.
    RenderTarget.unbind();
    gl.viewport(savedViewport[0], savedViewport[1], savedViewport[2], savedViewport[3]);

    gl.enable(gl.BLEND);
  }

  /**
   * Blit a texture to the screen using the 'pic' shader.
   */
  static _blitToScreen(texture: GLRenderTexture, x: number, y: number, width: number, height: number): void {
    gl.disable(gl.BLEND);

    const program = GL.UseProgram('pic')!;
    gl.uniform3f(program!.uColor!, 1.0, 1.0, 1.0);
    texture.bind(program!.tTexture!);
    // FBO texture has (0,0) at bottom-left; 2D screen has (0,0) at top-left.
    GL.StreamDrawTexturedQuad(x, y, width, height, 0.0, 1.0, 1.0, 0.0);
    GL.StreamFlush();

    gl.enable(gl.BLEND);
  }

  /**
   * Clean up all GPU resources.
   */
  static shutdown(): void {
    PostProcess.entries.reset();
    PostProcess.#lastAdvanceTime = null;

    // Shut down all effects
    for (const effect of PostProcess.effects) {
      effect.shutdown();
    }
    PostProcess.effects.length = 0;

    // Scene targets
    PostProcess.depthCopy?.free();
    PostProcess.depthCopy = null;
    PostProcess.colorCopy?.free();
    PostProcess.colorCopy = null;
    PostProcess.scene?.free();
    PostProcess.scene = null;

    PostProcess.turbulentBoundary?.free();
    PostProcess.turbulentBoundary = null;

    PostProcess.msaaTarget?.free();
    PostProcess.msaaTarget = null;
    PostProcess.msaaSamples = 0;
    PostProcess.#surfaceOutputsRequested = false;

    // Ping-pong targets
    PostProcess.ping?.free();
    PostProcess.ping = null;
    PostProcess.pong?.free();
    PostProcess.pong = null;

    PostProcess.width = 0;
    PostProcess.height = 0;
    PostProcess.ppWidth = 0;
    PostProcess.ppHeight = 0;
    PostProcess.active = false;
  }
}

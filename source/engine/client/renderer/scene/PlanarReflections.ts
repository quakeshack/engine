import { content } from '../../../../shared/Defs.ts';
import { eventBus } from '../../../common/EventBus.ts';
import Host from '../../../common/Host.ts';
import { BrushModel, Visibility as VisibilityData } from '../../../common/model/BSP.ts';
import type { Plane } from '../../../common/model/BaseModel.ts';
import type { ClientEdict } from '../../ClientEntities.ts';
import { clientRuntimeState } from '../../ClientState.ts';
import FrameProfiler from '../../FrameProfiler.ts';
import GL, { type GLProgramInfo } from '../../GL.ts';
import R from '../../R.ts';
import Frame from '../frame/Frame.ts';
import RenderTarget from '../frame/RenderTarget.ts';
import EnvProbeBaker from '../lighting/EnvProbeBaker.ts';
import EnvProbes from '../lighting/EnvProbes.ts';
import type { BrushModelRenderer } from '../models/BrushModelRenderer.ts';
import { modelRendererRegistry } from '../models/ModelRendererRegistry.ts';
import DefaultTextures from '../resources/DefaultTextures.ts';
import rendererCvars from '../resources/RendererCvars.ts';
import Camera from './Camera.ts';
import PostProcess from '../postprocess/PostProcess.ts';
import FrameUniforms, { type FrameUniformOverrides } from './FrameUniforms.ts';
import PlanarOcclusion from './PlanarOcclusion.ts';
import PlanarSelection, { type PlanarCandidate, type PlanarFade, type PlanarFadeRange, type PlanarSurface } from './PlanarSelection.ts';
import Visibility, { type VisibilityMarking } from './Visibility.ts';

let gl: WebGL2RenderingContext = null!;

eventBus.subscribe('gl.ready', () => {
  gl = GL.gl;
});

eventBus.subscribe('gl.shutdown', () => {
  // the context is going away with everything it owns, there is nothing to free
  PlanarReflections.Forget();
  gl = null!;
});

/** The longest time step a fade takes in one frame, in seconds: after a hitch or a pause of the render it goes on. */
const MAX_FADE_STEP = 0.1;

/** Smallest and largest share of the scene's size `r_refractreflect_scale` is clamped to. */
const MIN_SCALE = 0.125;
const MAX_SCALE = 1.0;

/**
 * What a mirrored view draws with: linear light and no fog, the units a probe sample has, so its picture replaces
 * one in the liquid's shader one for one. Unlike a probe bake it shows the moment: shadows, dynamic lights and the
 * highlights of static lights as seen from the mirrored eye.
 */
const PLANAR_REFLECTION_UNIFORMS: FrameUniformOverrides = { gamma: 1.0, fog: false, shadows: true, pointLights: true, staticHighlight: true };

/**
 * Planar reflections (`docs/reflections.md`): a liquid, and a mirror or glass whose material has the `mirrorDistort`
 * key, reflects a picture of the scene mirrored about its plane instead of its probe (`include/planar-reflection.glsl`).
 * The probe stays where the picture has nothing, beyond `r_planar_reflections_distance` (the picture fades to it over
 * the last quarter before it), and on every plane the budget leaves out; screen-space reflections refine the probe's
 * share where they meet what is on screen, not the picture (the forward march of `turbulent.frag` and
 * `brush-refract.frag`, the screen pass over opaque mirrors).
 *
 * Once a frame, after the view's visibility and before its opaque pass ({@link PlanarReflections.Render}): the
 * surfaces in view that may reflect and are nearer than the distance are grouped by plane (their batches and chains lie
 * on one plane each, a brush entity's moved with it), the eye has to be in front of it, and the planes that cover most
 * of the screen times their reflectance get the `r_planar_reflections` pictures, but none the opaque scene hides: after
 * the opaque pass the boxes of every candidate's surfaces are drawn in an occlusion query, read a frame or more later
 * ({@link PlanarReflections.TestOcclusion}, `PlanarOcclusion`). A plane that has the picture keeps it until another
 * clearly outscores it, and a picture fades in and out ({@link PlanarSelection.AdvanceFades}): the plane that lost it
 * keeps it while it fades, if it stays in view.
 *
 * For each, the camera is mirrored about the plane (`Camera.BeginMirror`: the plane is the near plane, so nothing
 * behind the mirror shows), the leafs the surfaces' own leafs see are marked, and what a probe bake draws is drawn
 * (`R.RenderMirroredScene`: the sky, the opaque world and entities, the player's own body), then the sprites, blended,
 * at `r_refractreflect_scale` of the scene's size. That is joined with its glow into one picture
 * (`planar-compose.frag`) and mipmapped, each level from the one below with the bloom's 13-tap downsample (level 1
 * weighted by brightness): a surface reads it at the level of its roughness, the cone the screen march blurs what it
 * hits with. A draw finds the picture of its plane by the plane's equation ({@link PlanarReflections.bind}).
 */
export default class PlanarReflections {
  /** Whether a mirrored view is being drawn right now. */
  static #rendering = false;

  /** What the mirrors seen this frame see, by the list of their surfaces' leafs ({@link PlanarReflections.#visibilityOf}). */
  static #visibilityNow = new Map<string, VisibilityData>();

  /** What the mirrors of the last frame saw, for this frame to take over. */
  static #visibilityBefore = new Map<string, VisibilityData>();

  /** What a mirrored view is drawn into: color, emissive and depth, at the pictures' size. */
  static #sceneTarget: RenderTarget | null = null;

  /** The pictures, one per plane the budget allows and one for a plane that fades out, kept across frames. */
  static readonly #pictureTargets: RenderTarget[] = [];

  /** Where a level of a picture is copied in: colorless, the level is attached to it. */
  static #levelTarget: RenderTarget | null = null;

  /**
   * Where the blur draws each level of a picture before it is copied in, at level 1's size: drawing into the picture
   * while sampling it is a feedback loop, and narrowing the levels it samples instead makes ANGLE rebuild its image.
   */
  static #downsampleTarget: RenderTarget | null = null;

  /**
   * The planes that have a picture this frame, the chosen ones first: each one's is in `#pictureTargets` at its index.
   * Kept across frames for the fades.
   */
  static readonly #fades: PlanarFade[] = [];

  /** Where the pictures of the frame fade to the probe, by `r_planar_reflections_distance`. */
  static #fadeRange: PlanarFadeRange = PlanarSelection.FadeRange(0);

  /** When the fades last moved on, `Host.realtime`; `null` until they first do. */
  static #fadeTime: number | null = null;

  /** The surfaces the candidates of the frame are gathered from. */
  static readonly #surfaces: PlanarSurface[] = [];

  /** The candidates of the frame that cover some of the screen, hidden or not, for {@link PlanarReflections.TestOcclusion}. */
  static readonly #candidates: PlanarCandidate[] = [];

  /** The view's own marking, kept aside while the mirrored views mark what they see. */
  static readonly #viewMarking: VisibilityMarking = { leafs: [], skyVisible: false, viewleaf: null };

  /** What the mirrored views of the frame draw besides the world. */
  static readonly #entities: ClientEdict[] = [];

  /**
   * Whether a mirrored view is being drawn right now. Read where a pass draws for its own picture and not the
   * frame's, as `EnvProbeBaker.baking` is: `brushBloomTermsWritten` (the emissive output holds the glow alone, since
   * the picture adds it again like a probe does).
   * @returns True only while one is drawn.
   */
  static get rendering(): boolean {
    return PlanarReflections.#rendering;
  }

  /**
   * Asks which of the frame's candidates the opaque scene hides, for the next frames' choice: draws the boxes of their
   * surfaces against its depth (`PlanarOcclusion.Test`). Runs in `R.RenderScene` once the opaque pass is drawn, while
   * its target is bound.
   */
  static TestOcclusion(): void {
    PlanarOcclusion.Test(PlanarReflections.#candidates, Camera.refdef.vieworg);
    PlanarReflections.#candidates.length = 0;
  }

  /**
   * Renders the pictures of the frame. Runs in `R.RenderScene` once the view's leafs are marked and the shadow maps and
   * the dynamic lightmap are made, before `R.SetupGL`: it marks the leafs of its mirrored views and the view's again
   * afterwards, and leaves the frame uniforms for `SetupGL` to write. The camera, the bound target and the viewport are
   * put back. A frame that is not captured has no pictures (liquids find their place in one through the captured
   * scene): its fades end and the targets are freed, so nothing shows a picture of an older frame.
   * @param sceneWidth Width of the scene in pixels, as `R.SetupGL` sizes it.
   * @param sceneHeight Height of the scene in pixels.
   */
  static Render(sceneWidth: number, sceneHeight: number): void {
    const budget = PostProcess.needsSceneCapture() ? PlanarSelection.Budget(rendererCvars.planarReflections.value) : 0;
    // a plane that loses its picture in view keeps it while it fades: one mirrored view over the budget meanwhile
    const limit = budget > 0 ? budget + 1 : 0;
    const fades = PlanarReflections.#fades;

    PlanarReflections.#fadeRange = PlanarSelection.FadeRange(rendererCvars.planarReflectionsDistance.value);
    PlanarReflections.#freeBeyond(limit);
    PlanarReflections.#choosePlanes(budget, limit);

    if (fades.length === 0) {
      return;
    }

    const scale = PlanarReflections.#scaleOf(rendererCvars.refractReflectScale.value);
    const width = Math.max(1, Math.round(sceneWidth * scale));
    const height = Math.max(1, Math.round(sceneHeight * scale));
    const output = RenderTarget.bound;
    const viewport = gl.getParameter(gl.VIEWPORT) as Int32Array;

    PlanarReflections.#ensureSceneTarget(width, height);
    PlanarReflections.#collectEntities();
    PlanarReflections.#ageVisibilityCache();
    Visibility.SaveMarking(PlanarReflections.#viewMarking);

    for (let i = 0; i < fades.length; i++) {
      const picture = PlanarReflections.#pictureTarget(i, width, height);

      FrameProfiler.begin('mirrored view');
      PlanarReflections.#renderMirroredView(fades[i].candidate, width, height);
      FrameProfiler.end();

      FrameProfiler.begin('compose');
      PlanarReflections.#compose(picture, width, height);
      FrameProfiler.end();
    }

    // the view's own marking, for the passes that follow; the probe lists were bound for the mirrored views
    Visibility.RestoreMarking(PlanarReflections.#viewMarking);
    EnvProbes.resetBinds();
    PlanarReflections.#entities.length = 0;

    RenderTarget.bindOutput(output);
    gl.viewport(viewport[0], viewport[1], viewport[2], viewport[3]);
  }

  /**
   * @param value The value of `r_refractreflect_scale`.
   * @returns The size of the pictures as a share of the scene's, clamped to what they may be; the smallest for NaN.
   */
  static #scaleOf(value: number): number {
    return Number.isNaN(value) ? MIN_SCALE : Math.min(MAX_SCALE, Math.max(MIN_SCALE, value));
  }

  /**
   * Gives a program that reads the picture (`turbulent`, `brush`, `brush-refract`) the picture of a plane for its next
   * draw, with how much of the reflection it is (its fade) and where it fades to the probe with the distance; or none:
   * for a plane without one this frame, and in a view that is not the frame's own (a mirrored view, a probe bake),
   * which the pictures were not drawn for.
   * @param program The program in use.
   * @param plane The plane the draw's surfaces lie on, in world space, `null` for one that has none.
   */
  static bind(program: GLProgramInfo, plane: Plane | null): void {
    const index = plane !== null ? PlanarReflections.#fadeOf(plane) : -1;
    const range = PlanarReflections.#fadeRange;

    gl.uniform1i(program.uPlanarReflectionDebug!, rendererCvars.planarReflectionsDebug.value === 1 ? 1 : 0);
    gl.uniform2f(program.uPlanarReflectionFade!, range.start, range.end);

    if (index < 0) {
      gl.uniform1f(program.uPlanarReflection!, 0.0);
      DefaultTextures.null_texture.bind(program.tPlanarReflection!);
      return;
    }

    gl.uniform1f(program.uPlanarReflection!, PlanarReflections.#fades[index].weight);
    PlanarReflections.#pictureTargets[index].colorTexture(0).bind(program.tPlanarReflection!);
  }

  /**
   * Puts an empty texture on the unit of {@link PlanarReflections.bind}, so a picture is not left bound.
   * @param program The program the unit belongs to.
   */
  static unbind(program: GLProgramInfo): void {
    DefaultTextures.null_texture.bind(program.tPlanarReflection!);
  }

  /**
   * Forgets the planes, their fades, what their mirrors see and the frame's surfaces, keeping the targets: on a map change, a disconnect and a
   * lost context, which all leave the planes the pictures were made for behind.
   */
  static invalidate(): void {
    PlanarReflections.#visibilityNow.clear();
    PlanarReflections.#visibilityBefore.clear();
    PlanarReflections.#fades.length = 0;
    PlanarReflections.#fadeTime = null;
    PlanarReflections.#surfaces.length = 0;
    PlanarReflections.#candidates.length = 0;
    PlanarReflections.#entities.length = 0;
    PlanarOcclusion.invalidate();
  }

  /**
   * Whether a plane's picture is all of its reflection this frame: it has faded in, and none of the plane's surfaces
   * reaches to where it fades to the probe with the distance. A surface takes no screen-space reflection over its
   * picture (the march added streaks where the picture shows the mirror image), only
   * over the probe where the picture leaves some to it, so the transparent pass asks for the forward march's picture
   * only for surfaces on a plane that it does not cover.
   * @param plane The plane, world space.
   * @returns True when {@link PlanarReflections.bind} gives a draw on it a picture at its full weight, everywhere nearer
   * than the distance fade.
   */
  static pictureCovers(plane: Plane): boolean {
    const index = PlanarReflections.#fadeOf(plane);

    return index >= 0 && PlanarSelection.Covers(PlanarReflections.#fades[index], PlanarReflections.#fadeRange);
  }

  /**
   * The fade of the frame of a plane, the index of its picture: none in a view that is not the frame's own (a mirrored
   * view, a probe bake), which the pictures were not drawn for.
   * @param plane The plane, world space.
   * @returns The index in `#fades` and `#pictureTargets`, -1 when the plane has no picture.
   */
  static #fadeOf(plane: Plane): number {
    if (PlanarReflections.#rendering || EnvProbeBaker.baking) {
      return -1;
    }

    const fades = PlanarReflections.#fades;

    for (let i = 0; i < fades.length; i++) {
      if (PlanarSelection.SamePlane(fades[i].candidate.plane, plane)) {
        return i;
      }
    }

    return -1;
  }

  /**
   * Lets go of the targets without freeing them, for a context that is gone.
   */
  static Forget(): void {
    PlanarReflections.#sceneTarget = null;
    PlanarReflections.#levelTarget = null;
    PlanarReflections.#downsampleTarget = null;
    PlanarReflections.#pictureTargets.length = 0;
    PlanarReflections.invalidate();
  }

  /**
   * Chooses the planes of this frame and moves their fades on ({@link PlanarSelection.AdvanceFades}): none while
   * `r_envprobe` (which every reflection needs) is off or the budget is 0; no liquid while the view is under one; none
   * the last answer of its occlusion query found hidden, and none all of whose surfaces are beyond the distance fade.
   * Every candidate that covers some of the screen is kept to be asked about after the opaque pass.
   * @param budget What {@link PlanarSelection.Budget} allows.
   * @param limit The most planes that keep a picture, those that fade out included.
   */
  static #choosePlanes(budget: number, limit: number): void {
    const worldmodel = clientRuntimeState.worldmodel;
    const brushRenderer = modelRendererRegistry.getRendererForModelClass(BrushModel) as BrushModelRenderer | null;
    const candidates = PlanarReflections.#candidates;
    const fades = PlanarReflections.#fades;
    const seconds = PlanarReflections.#fadeSeconds();

    candidates.length = 0;

    if (budget === 0 || worldmodel === null || brushRenderer === null || rendererCvars.envProbe.value === 0) {
      fades.length = 0;
      return;
    }

    const surfaces = PlanarReflections.#surfaces;

    surfaces.length = 0;
    brushRenderer.collectPlanarSurfaces(worldmodel, clientRuntimeState.clientEntities.getVisibleEntities(), !PlanarReflections.#viewUnderLiquid(worldmodel), surfaces);

    for (const candidate of PlanarSelection.GatherCandidates(surfaces, Camera.refdef.vieworg, PlanarReflections.#fadeRange.end)) {
      if (candidate.area > 0.0) {
        candidates.push(candidate);
      }
    }

    // do not keep the batches and entities of a map alive after it is gone
    surfaces.length = 0;

    PlanarOcclusion.Collect();

    const isHidden = (plane: Plane): boolean => PlanarOcclusion.IsHidden(plane);
    const isHeld = (plane: Plane): boolean => fades.some((fade) => fade.chosen && PlanarSelection.SamePlane(fade.candidate.plane, plane));
    const chosen = PlanarSelection.SelectPlanes(candidates, budget, isHidden, isHeld);
    const inView = candidates.filter((candidate) => !isHidden(candidate.plane));

    PlanarSelection.AdvanceFades(fades, chosen, inView, seconds, limit);
  }

  /**
   * How long the frame took for the fades: none the first time, and at most {@link MAX_FADE_STEP}, so a fade goes on
   * after a hitch instead of jumping to its end.
   * @returns Seconds.
   */
  static #fadeSeconds(): number {
    const last = PlanarReflections.#fadeTime;

    PlanarReflections.#fadeTime = Host.realtime;

    return last === null ? 0.0 : Math.min(MAX_FADE_STEP, Math.max(0.0, Host.realtime - last));
  }

  /**
   * Whether the view leaf is in a liquid, as `Visibility.MarkLeafs` tells it. From under the water the surface keeps its
   * probe: its underside has a plane of its own that faces the eye there,
   * and the mirrored view would show the water's inside without the fog that hides it. Mirrors and glass keep theirs.
   * @param worldmodel The map.
   * @returns True under water, slime or lava.
   */
  static #viewUnderLiquid(worldmodel: BrushModel): boolean {
    const viewleaf = Visibility.viewleaf;

    return viewleaf !== null && worldmodel.leafTable.contents[viewleaf] <= content.CONTENT_WATER;
  }

  /**
   * Draws the scene mirrored about a candidate's plane into the scene target.
   * @param candidate The plane and the leafs its visible surfaces lie in.
   * @param width The pictures' width.
   * @param height The pictures' height.
   */
  static #renderMirroredView(candidate: PlanarCandidate, width: number, height: number): void {
    const target = PlanarReflections.#sceneTarget!;
    const { plane } = candidate;

    Camera.BeginMirror(plane.normal, plane.dist);
    PlanarReflections.#rendering = true;

    try {
      Visibility.MarkRevealed(PlanarReflections.#visibilityOf(clientRuntimeState.worldmodel!, candidate.leafs));

      Frame.beginPass('planar-reflection', target);
      target.bind();
      gl.viewport(0, 0, width, height);
      gl.depthMask(true);
      gl.enable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 0]);
      gl.clearBufferfv(gl.COLOR, 1, [0, 0, 0, 0]);
      gl.clearBufferfv(gl.DEPTH, 0, [1]);

      // the mirrored rotation turns every triangle around on the screen
      gl.frontFace(gl.CW);

      FrameUniforms.Upload(PLANAR_REFLECTION_UNIFORMS);
      EnvProbes.resetBinds();
      R.RenderMirroredScene(PlanarReflections.#entities);
      GL.StreamFlush();
      Frame.endPass();
    } finally {
      gl.frontFace(gl.CCW);
      PlanarReflections.#rendering = false;
      Camera.EndMirror();
    }
  }

  /**
   * Joins the scene target's color and glow into a picture (`planar-compose.frag`), and fills its mip levels: a rough
   * surface reads a blurrier one (`include/planar-reflection.glsl`).
   * @param picture The plane's picture.
   * @param width Its width.
   * @param height Its height.
   */
  static #compose(picture: RenderTarget, width: number, height: number): void {
    const scene = PlanarReflections.#sceneTarget!;
    const color = scene.colorTexture(0);
    const emissive = scene.colorTexture(1);
    const depth = scene.depthTexture!;

    // the pass draws without vertex arrays
    if (GL.currentVAO !== null) {
      GL.UnbindVAO();
    }

    Frame.beginPass('planar-compose', picture, color, [emissive, depth]);
    picture.bind();
    gl.viewport(0, 0, width, height);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.BLEND);

    const program = GL.UseProgram('planar-compose')!;

    color.bind(program.tColor!);
    emissive.bind(program.tEmissive!);
    depth.bind(program.tDepth!);
    gl.uniform1f(program.uEmissiveScale!, EnvProbeBaker.isHDR ? rendererCvars.envProbeEmissive.value : 0.0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    Frame.endPass();

    // a rough surface reads a blurrier level
    if (picture.maxMipLevel > 0) {
      PlanarReflections.#downsampleLevels(picture);
    }

    // the pass leaves sampling to the liquids: the scene target is drawn into again for the next plane
    DefaultTextures.null_texture.bind(program.tColor!);
    DefaultTextures.null_texture.bind(program.tEmissive!);
    DefaultTextures.null_texture.bind(program.tDepth!);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
  }

  /**
   * Makes every level of a picture from the one below with the bloom's 13-tap downsample (`planar-downsample.frag`),
   * level 1 weighted by brightness so a speck of light does not own every level above it: a texel of a level shares
   * most of its taps with its neighbors, so a line of light sliding across the grid brightens them gradually, where
   * generateMipmap's 2 × 2 box hands it from one to the next in a step and the blurred reflection pulses.
   *
   * Each level is drawn into `#downsampleTarget`, reading the one below at its LOD, and copied into the picture:
   * drawing into the picture while sampling it is a feedback loop, and narrowing the levels it samples instead
   * (`TEXTURE_BASE_LEVEL`, `TEXTURE_MAX_LEVEL`) makes ANGLE's Vulkan backend rebuild the texture at every change, which
   * cost several milliseconds a frame. Leaves every level sampled.
   * @param picture The plane's picture, with level 0 drawn.
   */
  static #downsampleLevels(picture: RenderTarget): void {
    const format = EnvProbeBaker.isHDR ? 'rgba16f' : 'rgba8';
    const scratch = PlanarReflections.#downsampleTarget ??= new RenderTarget({
      name: 'planar-picture-downsample',
      color: [{ storage: 'texture', filter: 'nearest', format }],
      depth: null,
    });
    const target = PlanarReflections.#levelTarget ??= new RenderTarget({ name: 'planar-picture-level', color: [], depth: null });
    const program = GL.UseProgram('planar-downsample')!;

    scratch.resize(Math.max(1, picture.width >> 1), Math.max(1, picture.height >> 1));

    // Every level stays sampled throughout. A base and top level narrowed to the one read would also do, but each
    // change of them makes ANGLE's Vulkan backend rebuild a texture whose levels come from texImage2D, copying all of
    // them: 2.3 ms more in the mirrored views and 3.5 more in the scene, measured on a map full of glass panes.
    const texture = picture.openMipLevels();

    for (let level = 1; level <= picture.maxMipLevel; level++) {
      const width = Math.max(1, picture.width >> level);
      const height = Math.max(1, picture.height >> level);

      Frame.beginPass('planar-picture-downsample', scratch, texture);
      scratch.bind();
      gl.viewport(0, 0, width, height);
      texture.bind(program.tSource!);
      gl.uniform1i(program.uSourceLevel!, level - 1);
      gl.uniform1f(program.uKaris!, level === 1 ? 1.0 : 0.0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      Frame.endPass();

      Frame.beginPass('planar-picture-level', target, scratch.colorTexture(0));
      target.bind();
      target.attachColorTexture(texture.texture, level);
      scratch.bindForRead();
      gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      Frame.endPass();
    }

    DefaultTextures.null_texture.bind(program.tSource!);
  }

  /**
   * What a mirror sees: the PVS of every leaf one of its visible surfaces lies in (a liquid's or a pane's are on both
   * sides of it; what is behind it is clipped). Not the PVS of the mirrored eye, which is mostly in rock, nor of the
   * view leaf, which misses what only the surface sees.
   * @param worldmodel The map.
   * @param leafs The leafs of the visible surfaces on the plane, each once.
   * @returns The union of their PVS.
   */
  static #visibilityOf(worldmodel: BrushModel, leafs: readonly number[]): VisibilityData {
    const key = leafs.join(',');
    const known = PlanarReflections.#visibilityNow.get(key) ?? PlanarReflections.#visibilityBefore.get(key);

    if (known !== undefined) {
      PlanarReflections.#visibilityNow.set(key, known);
      return known;
    }

    const vis = new VisibilityData(worldmodel);

    for (const leaf of leafs) {
      vis.mergeFrom(worldmodel.getPvsByLeaf(leaf));
    }

    PlanarReflections.#visibilityNow.set(key, vis);

    return vis;
  }

  /**
   * Starts a frame of {@link PlanarReflections.#visibilityOf}'s cache: what the last frame used is kept for this one,
   * what it did not is dropped, so the cache holds no more than the planes of two frames.
   */
  static #ageVisibilityCache(): void {
    const before = PlanarReflections.#visibilityBefore;

    before.clear();
    PlanarReflections.#visibilityBefore = PlanarReflections.#visibilityNow;
    PlanarReflections.#visibilityNow = before;
  }

  /**
   * Collects what the mirrored views draw besides the world: what the view draws, and the player's own body with what
   * hangs on it (a held weapon), which the view leaves out in first person and a mirror shows.
   */
  static #collectEntities(): void {
    const entities = PlanarReflections.#entities;
    const clientEntities = clientRuntimeState.clientEntities;

    entities.length = 0;

    for (const entity of clientEntities.getVisibleEntities()) {
      entities.push(entity);
    }

    for (const entity of clientEntities.getHiddenBodyEntities()) {
      entities.push(entity);
    }
  }

  /**
   * Creates the target the mirrored views are drawn into and sizes it.
   * @param width The pictures' width.
   * @param height The pictures' height.
   */
  static #ensureSceneTarget(width: number, height: number): void {
    const format = EnvProbeBaker.isHDR ? 'rgba16f' : 'rgba8';

    PlanarReflections.#sceneTarget ??= new RenderTarget({
      name: 'planar-reflection',
      color: [{ storage: 'texture', filter: 'nearest', format }, { storage: 'texture', filter: 'nearest', format }],
      depth: { storage: 'texture', filter: 'nearest' },
    });
    PlanarReflections.#sceneTarget.resize(width, height);
  }

  /**
   * The picture of the plane at a rank, created on first use and sized.
   * @param index The rank of the plane's fade, below the budget plus the one plane that may be fading out.
   * @param width Its width.
   * @param height Its height.
   * @returns The target.
   */
  static #pictureTarget(index: number, width: number, height: number): RenderTarget {
    const targets = PlanarReflections.#pictureTargets;

    while (targets.length <= index) {
      targets.push(new RenderTarget({
        name: `planar-picture-${targets.length}`,
        color: [{ storage: 'texture', filter: 'linear', format: EnvProbeBaker.isHDR ? 'rgba16f' : 'rgba8', mipmapped: true }],
        depth: null,
      }));
    }

    targets[index].resize(width, height);

    return targets[index];
  }

  /**
   * Frees the pictures the budget no longer allows, and the scene target with the last of them.
   * @param limit How many pictures the budget allows, the one of a plane that fades out included.
   */
  static #freeBeyond(limit: number): void {
    const targets = PlanarReflections.#pictureTargets;

    while (targets.length > limit) {
      targets.pop()!.free();
    }

    if (limit === 0 && PlanarReflections.#sceneTarget !== null) {
      PlanarReflections.#sceneTarget.free();
      PlanarReflections.#sceneTarget = null;
      PlanarReflections.#levelTarget?.free();
      PlanarReflections.#levelTarget = null;
      PlanarReflections.#downsampleTarget?.free();
      PlanarReflections.#downsampleTarget = null;
    }
  }
}

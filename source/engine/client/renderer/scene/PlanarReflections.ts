import type Vector from '../../../../shared/Vector.ts';
import { content, effect } from '../../../../shared/Defs.ts';
import { eventBus } from '../../../common/EventBus.ts';
import { BrushModel, Visibility as VisibilityData } from '../../../common/model/BSP.ts';
import type { Plane } from '../../../common/model/BaseModel.ts';
import Chase from '../../Chase.ts';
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
import Camera, { type ScreenRect } from './Camera.ts';
import FrameUniforms, { type FrameUniformOverrides } from './FrameUniforms.ts';
import PlanarOcclusion, { type OcclusionBox, type OcclusionSubject } from './PlanarOcclusion.ts';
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

/** Most planes `r_planar_reflections` lets a frame render, each a view of the opaque scene. */
export const MAX_PLANAR_REFLECTIONS = 4;

/** Smallest and largest share of the scene's size `r_refractreflect_scale` is clamped to. */
const MIN_SCALE = 0.125;
const MAX_SCALE = 1.0;

/**
 * How far the eye has to be in front of a plane, in units, for its mirror to be drawn. Closer, the near plane of the
 * mirrored view passes through its eye and has no depth left to resolve; the surface takes its probe there, as a
 * liquid does from below.
 */
const MIN_EYE_DISTANCE = 1.0;

/**
 * How close two planes have to be to share a picture: their normals within about 0.8° and their distances within a
 * quarter unit. A brush entity's planes are moved with it every frame and come out a little off the world's.
 */
const SAME_PLANE_NORMAL_EPSILON = 1e-4;
const SAME_PLANE_DIST_EPSILON = 0.25;

/**
 * What a mirrored view draws with: linear light and no fog, the units a probe sample has, so its picture replaces
 * one in the liquid's shader one for one. Unlike a probe bake it shows the moment: shadows, dynamic lights and the
 * highlights of static lights as seen from the mirrored eye.
 */
export const PLANAR_REFLECTION_UNIFORMS: FrameUniformOverrides = { gamma: 1.0, fog: false, shadows: true, pointLights: true, staticHighlight: true };

/**
 * A surface in view that may reflect a picture of its plane: a liquid, or a mirror or glass whose material has the
 * `reflect` key, of the world or of a brush entity (`BrushModelRenderer.collectPlanarSurfaces`).
 */
export interface PlanarSurface {
  /** The plane it lies on, in world space, facing the way it faces. */
  readonly plane: Plane;

  /** Its reflectance (F0), 0 when it does not reflect. */
  readonly reflectance: number;

  /** The leafs it lies in: the mirrored view of its plane sees what they see. */
  readonly leafs: readonly number[];

  /** The rectangle of the view it covers, 0 to 1. */
  readonly rect: ScreenRect;

  /** The box of its faces, world space: drawn to find out whether the opaque scene hides it (`PlanarOcclusion`). */
  readonly mins: Vector;
  readonly maxs: Vector;
}

/** A plane the frame could render the mirrored view of, with what ranks it. */
export interface PlanarCandidate extends OcclusionSubject {
  /** The plane, facing the eye. */
  readonly plane: Plane;

  /** Share of the view the screen rectangle around its visible surfaces covers, 0 to 1. */
  area: number;

  /** The strongest reflectance (F0) of its visible surfaces. */
  reflectance: number;

  /** The leafs its visible surfaces lie in, each once. */
  readonly leafs: number[];

  /** The boxes of its visible surfaces. */
  readonly boxes: OcclusionBox[];
}

/**
 * Planar reflections (`plans/reflections-rework.md`, Design I): a liquid, and a mirror or glass whose material has the
 * `reflect` key, reflects a picture of the scene mirrored about its plane instead of its probe, and screen-space
 * reflections refine that where they meet what is on screen (the forward march of `turbulent.frag` and
 * `brush-refract.frag`, the screen pass over opaque mirrors; `include/planar-reflection.glsl`). The probe stays where
 * the picture has nothing, and on every plane the budget leaves out.
 *
 * Once a frame, after the view's visibility and before its opaque pass ({@link PlanarReflections.Render}): the
 * surfaces in view that may reflect are grouped by plane (their batches and chains lie on one plane each, a brush
 * entity's moved with it), the eye has to be in front of it, and the planes that cover most of the screen times their
 * reflectance get the `r_planar_reflections` pictures, but none the opaque scene hides: after the opaque pass the boxes
 * of every candidate's surfaces are drawn in an occlusion query, read a frame or more later
 * ({@link PlanarReflections.TestOcclusion}, `PlanarOcclusion`). For each, the camera is mirrored about the plane
 * (`Camera.BeginMirror`: the plane is the near plane, so nothing behind the mirror shows), the leafs the surfaces' own
 * leafs see are marked, and what a probe bake draws is drawn (`R.RenderMirroredScene`: the sky, the opaque world and
 * entities, the player's own body) at `r_refractreflect_scale` of the scene's size, then joined with its glow into one
 * picture (`planar-compose.frag`), mipmapped while `r_planar_reflections_blur` is on: a surface then reads it at the
 * level of its roughness, the cone the screen march blurs what it hits with, and level 0 otherwise. A draw finds the picture of its plane by the plane's equation
 * ({@link PlanarReflections.bind}).
 */
export default class PlanarReflections {
  /** Whether a mirrored view is being drawn right now. */
  static #rendering = false;

  /** What a mirrored view is drawn into: color, emissive and depth, at the pictures' size. */
  static #sceneTarget: RenderTarget | null = null;

  /** The pictures, one per plane the budget allows, kept across frames. */
  static readonly #pictureTargets: RenderTarget[] = [];

  /** The planes that have a picture this frame: the one in `#pictureTargets` at the same index. */
  static readonly #picturePlanes: Plane[] = [];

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
   * How many planes a value of `r_planar_reflections` allows.
   * @param value The cvar's value.
   * @returns 0 to {@link MAX_PLANAR_REFLECTIONS}.
   */
  static Budget(value: number): number {
    return Number.isFinite(value) ? Math.min(MAX_PLANAR_REFLECTIONS, Math.max(0, Math.floor(value))) : 0;
  }

  /**
   * Whether two planes are one mirror, so they share a picture: the same object, or the same equation within what a
   * brush entity's planes, moved with it every frame, are off by.
   * @returns True for one plane facing one way.
   */
  static SamePlane(a: Plane, b: Plane): boolean {
    return a === b || (a.normal.dot(b.normal) >= 1.0 - SAME_PLANE_NORMAL_EPSILON && Math.abs(a.dist - b.dist) <= SAME_PLANE_DIST_EPSILON);
  }

  /**
   * Groups the reflecting surfaces the view shows by the plane they lie on, the ones whose plane the eye is in front
   * of.
   * @param surfaces The surfaces in view that may reflect a picture of their plane.
   * @param eye Where the eye is.
   * @returns One candidate per plane, in the order their first surface came.
   */
  static GatherCandidates(surfaces: Iterable<PlanarSurface>, eye: Vector): PlanarCandidate[] {
    const candidates: (PlanarCandidate & { readonly rect: ScreenRect })[] = [];

    for (const surface of surfaces) {
      const { plane, reflectance, rect } = surface;

      if (reflectance <= 0.0 || plane.normal.dot(eye) - plane.dist <= MIN_EYE_DISTANCE) {
        continue;
      }

      let candidate = candidates.find((existing) => PlanarReflections.SamePlane(existing.plane, plane));

      if (candidate === undefined) {
        candidate = { plane, area: 0.0, reflectance: 0.0, leafs: [], boxes: [], rect: { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity } };
        candidates.push(candidate);
      }

      candidate.boxes.push({ mins: surface.mins, maxs: surface.maxs });

      for (const leaf of surface.leafs) {
        if (!candidate.leafs.includes(leaf)) {
          candidate.leafs.push(leaf);
        }
      }

      candidate.reflectance = Math.max(candidate.reflectance, reflectance);
      candidate.rect.x0 = Math.min(candidate.rect.x0, rect.x0);
      candidate.rect.y0 = Math.min(candidate.rect.y0, rect.y0);
      candidate.rect.x1 = Math.max(candidate.rect.x1, rect.x1);
      candidate.rect.y1 = Math.max(candidate.rect.y1, rect.y1);
      candidate.area = Math.max(0.0, candidate.rect.x1 - candidate.rect.x0) * Math.max(0.0, candidate.rect.y1 - candidate.rect.y0);
    }

    return candidates.map(({ plane, area, reflectance, leafs, boxes }) => ({ plane, area, reflectance, leafs, boxes }));
  }

  /**
   * The candidates the budget renders: the ones whose screen area times reflectance is largest, none that covers
   * nothing and none the opaque scene hides.
   * @param candidates From {@link PlanarReflections.GatherCandidates}.
   * @param budget How many, see {@link PlanarReflections.Budget}.
   * @param isHidden Whether a plane is hidden, by the last answer of its occlusion query (`PlanarOcclusion.IsHidden`).
   * @returns At most `budget` candidates, the strongest first.
   */
  static SelectPlanes(candidates: readonly PlanarCandidate[], budget: number, isHidden: (plane: Plane) => boolean = () => false): PlanarCandidate[] {
    return candidates
      .filter((candidate) => candidate.area > 0.0 && !isHidden(candidate.plane))
      .sort((a, b) => b.area * b.reflectance - a.area * a.reflectance)
      .slice(0, budget);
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
   * put back.
   * @param sceneWidth Width of the scene in pixels, as `R.SetupGL` sizes it.
   * @param sceneHeight Height of the scene in pixels.
   */
  static Render(sceneWidth: number, sceneHeight: number): void {
    PlanarReflections.#picturePlanes.length = 0;

    const budget = PlanarReflections.Budget(rendererCvars.planarReflections.value);

    PlanarReflections.#freeBeyond(budget);

    const chosen = PlanarReflections.#choosePlanes(budget);

    if (chosen.length === 0) {
      return;
    }

    const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, rendererCvars.refractReflectScale.value || 0.5));
    const width = Math.max(1, Math.round(sceneWidth * scale));
    const height = Math.max(1, Math.round(sceneHeight * scale));
    const output = RenderTarget.bound;
    const viewport = gl.getParameter(gl.VIEWPORT) as Int32Array;

    PlanarReflections.#ensureSceneTarget(width, height);
    PlanarReflections.#collectEntities();
    Visibility.SaveMarking(PlanarReflections.#viewMarking);

    for (let i = 0; i < chosen.length; i++) {
      const picture = PlanarReflections.#pictureTarget(i, width, height);

      FrameProfiler.begin('mirrored view');
      PlanarReflections.#renderMirroredView(chosen[i], width, height);
      FrameProfiler.end();

      FrameProfiler.begin('compose');
      PlanarReflections.#compose(picture, width, height);
      FrameProfiler.end();

      PlanarReflections.#picturePlanes.push(chosen[i].plane);
    }

    // the view's own marking, for the passes that follow; the probe lists were bound for the mirrored views
    Visibility.RestoreMarking(PlanarReflections.#viewMarking);
    EnvProbes.resetBinds();
    PlanarReflections.#entities.length = 0;

    RenderTarget.bindOutput(output);
    gl.viewport(viewport[0], viewport[1], viewport[2], viewport[3]);
  }

  /**
   * Gives a program that reads the picture (`turbulent`, `brush`, `brush-refract`) the picture of a plane for its next
   * draw, or none: for a plane without one this frame, and in a view that is not the frame's own (a mirrored view, a
   * probe bake), which the pictures were not drawn for.
   * @param program The program in use.
   * @param plane The plane the draw's surfaces lie on, in world space, `null` for one that has none.
   */
  static bind(program: GLProgramInfo, plane: Plane | null): void {
    const picture = plane !== null && !PlanarReflections.#rendering && !EnvProbeBaker.baking ? PlanarReflections.#pictureOf(plane) : null;

    gl.uniform1i(program.uPlanarReflectionDebug!, rendererCvars.planarReflectionsDebug.value === 1 ? 1 : 0);
    gl.uniform1f(program.uPlanarReflectionBlur!, PlanarReflections.#blurred() ? 1.0 : 0.0);

    if (picture === null) {
      gl.uniform1f(program.uPlanarReflection!, 0.0);
      DefaultTextures.null_texture.bind(program.tPlanarReflection!);
      return;
    }

    gl.uniform1f(program.uPlanarReflection!, 1.0);
    picture.colorTexture(0).bind(program.tPlanarReflection!);
  }

  /**
   * Puts an empty texture on the unit of {@link PlanarReflections.bind}, so a picture is not left bound.
   * @param program The program the unit belongs to.
   */
  static unbind(program: GLProgramInfo): void {
    DefaultTextures.null_texture.bind(program.tPlanarReflection!);
  }

  /**
   * Forgets the pictures of the frame: after a map change, which also leaves the planes they were made for behind.
   */
  static invalidate(): void {
    PlanarReflections.#picturePlanes.length = 0;
    PlanarReflections.#surfaces.length = 0;
    PlanarReflections.#candidates.length = 0;
    PlanarReflections.#entities.length = 0;
    PlanarOcclusion.invalidate();
  }

  /**
   * Whether a plane has a picture this frame. A surface on such a plane takes the picture as its reflection and no
   * screen-space reflection on top (`plans/reflections-rework.md`, R9a: the march added streaks where the picture shows
   * the mirror image), so the transparent pass asks for the forward march's picture only for surfaces without one.
   * @param plane The plane, world space.
   * @returns True when {@link PlanarReflections.bind} would give a draw on it a picture.
   */
  static hasPicture(plane: Plane): boolean {
    return !PlanarReflections.#rendering && !EnvProbeBaker.baking && PlanarReflections.#pictureOf(plane) !== null;
  }

  /**
   * Whether surfaces read the pictures blurred by their roughness (`r_planar_reflections_blur`), which needs their mip
   * levels. Off by default since 2026-12-15: the developer suspects the blurred levels of making planar reflections
   * flicker (`plans/reflections-rework.md`, R9a).
   * @returns True when the pictures are mipmapped and read at the level of a surface's roughness.
   */
  static #blurred(): boolean {
    return rendererCvars.planarReflectionsBlur.value !== 0;
  }

  /**
   * The picture of the frame made for a plane.
   * @param plane The plane, world space.
   * @returns The picture, `null` when the plane has none.
   */
  static #pictureOf(plane: Plane): RenderTarget | null {
    const planes = PlanarReflections.#picturePlanes;

    for (let i = 0; i < planes.length; i++) {
      if (PlanarReflections.SamePlane(planes[i], plane)) {
        return PlanarReflections.#pictureTargets[i];
      }
    }

    return null;
  }

  /**
   * Lets go of the targets without freeing them, for a context that is gone.
   */
  static Forget(): void {
    PlanarReflections.#sceneTarget = null;
    PlanarReflections.#pictureTargets.length = 0;
    PlanarReflections.invalidate();
  }

  /**
   * Frees the targets.
   */
  static Shutdown(): void {
    PlanarReflections.#sceneTarget?.free();

    for (const target of PlanarReflections.#pictureTargets) {
      target.free();
    }

    PlanarOcclusion.Shutdown();
    PlanarReflections.Forget();
  }

  /**
   * The planes this frame renders: none while `r_envprobe` (which every reflection needs) is off or the budget is 0;
   * no liquid while the view is under one; none the last answer of its occlusion query found hidden. Every candidate
   * that covers some of the screen is kept to be asked about after the opaque pass.
   * @param budget What {@link PlanarReflections.Budget} allows.
   * @returns The candidates to render, strongest first.
   */
  static #choosePlanes(budget: number): PlanarCandidate[] {
    const worldmodel = clientRuntimeState.worldmodel;
    const brushRenderer = modelRendererRegistry.getRendererForModelClass(BrushModel) as BrushModelRenderer | null;
    const candidates = PlanarReflections.#candidates;

    candidates.length = 0;

    if (budget === 0 || worldmodel === null || brushRenderer === null || rendererCvars.envProbe.value === 0) {
      return [];
    }

    const surfaces = PlanarReflections.#surfaces;

    surfaces.length = 0;
    brushRenderer.collectPlanarSurfaces(worldmodel, clientRuntimeState.clientEntities.getVisibleEntities(), !PlanarReflections.#viewUnderLiquid(worldmodel), surfaces);

    for (const candidate of PlanarReflections.GatherCandidates(surfaces, Camera.refdef.vieworg)) {
      if (candidate.area > 0.0) {
        candidates.push(candidate);
      }
    }

    // do not keep the batches and entities of a map alive after it is gone
    surfaces.length = 0;

    PlanarOcclusion.Collect();

    return PlanarReflections.SelectPlanes(candidates, budget, (plane: Plane) => PlanarOcclusion.IsHidden(plane));
  }

  /**
   * Whether the view leaf is in a liquid, as `Visibility.MarkLeafs` tells it. From under the water the surface keeps its
   * probe (Design I.1 of `plans/reflections-rework.md`): its underside has a plane of its own that faces the eye there,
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
   * @param candidate The plane and its visible batches.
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

    // the levels are read only for the blur
    if (PlanarReflections.#blurred()) {
      picture.generateMipmaps();
    }

    // the pass leaves sampling to the liquids: the scene target is drawn into again for the next plane
    DefaultTextures.null_texture.bind(program.tColor!);
    DefaultTextures.null_texture.bind(program.tEmissive!);
    DefaultTextures.null_texture.bind(program.tDepth!);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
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
    const vis = new VisibilityData(worldmodel);

    for (const leaf of leafs) {
      vis.mergeFrom(worldmodel.getPvsByLeaf(leaf));
    }

    return vis;
  }

  /**
   * Collects what the mirrored views draw besides the world: what the view draws, and the player's own body, which the
   * view leaves out in first person and a mirror shows.
   */
  static #collectEntities(): void {
    const entities = PlanarReflections.#entities;
    const clientEntities = clientRuntimeState.clientEntities;

    entities.length = 0;

    for (const entity of clientEntities.getVisibleEntities()) {
      entities.push(entity);
    }

    // in the chase view the body is drawn, and listed, already
    if (Chase.active.value !== 0) {
      return;
    }

    const body = clientRuntimeState.playerentity;

    if (body !== null && !body.free && body.model !== null && body.updatecount > 0 && (body.effects & effect.EF_NODRAW) === 0) {
      entities.push(body);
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
   * @param index The rank, below the budget.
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
   * @param budget What {@link PlanarReflections.Budget} allows.
   */
  static #freeBeyond(budget: number): void {
    const targets = PlanarReflections.#pictureTargets;

    while (targets.length > budget) {
      targets.pop()!.free();
    }

    if (budget === 0 && PlanarReflections.#sceneTarget !== null) {
      PlanarReflections.#sceneTarget.free();
      PlanarReflections.#sceneTarget = null;
    }
  }
}

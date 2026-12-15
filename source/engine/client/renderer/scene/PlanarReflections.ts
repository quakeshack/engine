import type Vector from '../../../../shared/Vector.ts';
import { content, effect } from '../../../../shared/Defs.ts';
import { eventBus } from '../../../common/EventBus.ts';
import { BrushModel, Visibility as VisibilityData, type WorldSurfaceBatch } from '../../../common/model/BSP.ts';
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
import Visibility from './Visibility.ts';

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
 * mirrored view passes through its eye and has no depth left to resolve; the liquid takes its probe there, as it does
 * from below.
 */
const MIN_EYE_DISTANCE = 1.0;

/**
 * What a mirrored view draws with: linear light and no fog, the units a probe sample has, so its picture replaces
 * one in the liquid's shader one for one. Unlike a probe bake it shows the moment: shadows, dynamic lights and the
 * highlights of static lights as seen from the mirrored eye.
 */
export const PLANAR_REFLECTION_UNIFORMS: FrameUniformOverrides = { gamma: 1.0, fog: false, shadows: true, pointLights: true, staticHighlight: true };

/** A plane the frame could render the mirrored view of, with what ranks it. */
export interface PlanarCandidate {
  /** The plane, facing the eye. */
  readonly plane: Plane;

  /** Share of the view the screen rectangle around its visible batches covers, 0 to 1. */
  area: number;

  /** The strongest reflectance (F0) of its visible batches. */
  reflectance: number;

  /** Its batches the view shows that reflect. */
  readonly batches: WorldSurfaceBatch[];
}

/**
 * Planar reflections (`plans/reflections-rework.md`, Design I): a liquid of the world reflects a picture of the scene
 * mirrored about its plane instead of its probe, and the forward march of screen-space reflections refines that
 * where it meets what is on screen (`turbulent.frag`, `include/planar-reflection.glsl`). The probe stays where the
 * picture has nothing, and on every plane the budget leaves out.
 *
 * Once a frame, after the view's visibility and before its opaque pass ({@link PlanarReflections.Render}): the
 * reflecting liquids the view shows are grouped by plane (the world's liquid batches lie on one plane each), the
 * eye has to be in front of it, and the planes that cover most of the screen times their reflectance get the
 * `r_planar_reflections` pictures. For each, the camera is mirrored about the plane (`Camera.BeginMirror`: the plane
 * is the near plane, so nothing below the water shows), the leafs the batches' own leafs see are marked, and what a
 * probe bake draws is drawn (`R.RenderMirroredScene`: the sky, the opaque world and entities, the player's own body)
 * at `r_refractreflect_scale` of the scene's size, then joined with its glow into one picture
 * (`planar-compose.frag`).
 */
export default class PlanarReflections {
  /** Whether a mirrored view is being drawn right now. */
  static #rendering = false;

  /** What a mirrored view is drawn into: color, emissive and depth, at the pictures' size. */
  static #sceneTarget: RenderTarget | null = null;

  /** The pictures, one per plane the budget allows, kept across frames. */
  static readonly #pictureTargets: RenderTarget[] = [];

  /** The planes that have a picture this frame, with it. */
  static readonly #pictures = new Map<Plane, RenderTarget>();

  /** What the mirrored views of the frame draw besides the world. */
  static readonly #entities: ClientEdict[] = [];

  /** The screen bounds of a batch while the candidates are gathered. */
  static readonly #bounds: ScreenRect = { x0: 0.0, y0: 0.0, x1: 0.0, y1: 0.0 };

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
   * Groups the reflecting batches the view shows by the plane they lie on, the ones whose plane the eye is in front of.
   * @param batches The liquid batches of the world in the view.
   * @param eye Where the eye is.
   * @param reflectanceOf F0 of a batch, 0 when it does not reflect.
   * @param boundsOf Fills in the screen rectangle of a batch.
   * @returns One candidate per plane, in the order their first batch came.
   */
  static GatherCandidates(
    batches: Iterable<WorldSurfaceBatch>,
    eye: Vector,
    reflectanceOf: (batch: WorldSurfaceBatch) => number,
    boundsOf: (batch: WorldSurfaceBatch, out: ScreenRect) => void,
  ): PlanarCandidate[] {
    const candidates = new Map<Plane, PlanarCandidate & { rect: ScreenRect }>();
    const bounds = PlanarReflections.#bounds;

    for (const batch of batches) {
      const { plane } = batch;

      if (plane === null || plane.normal.dot(eye) - plane.dist <= MIN_EYE_DISTANCE) {
        continue;
      }

      const reflectance = reflectanceOf(batch);

      if (reflectance <= 0.0) {
        continue;
      }

      boundsOf(batch, bounds);

      let candidate = candidates.get(plane);

      if (candidate === undefined) {
        candidate = { plane, area: 0.0, reflectance: 0.0, batches: [], rect: { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity } };
        candidates.set(plane, candidate);
      }

      candidate.batches.push(batch);
      candidate.reflectance = Math.max(candidate.reflectance, reflectance);
      candidate.rect.x0 = Math.min(candidate.rect.x0, bounds.x0);
      candidate.rect.y0 = Math.min(candidate.rect.y0, bounds.y0);
      candidate.rect.x1 = Math.max(candidate.rect.x1, bounds.x1);
      candidate.rect.y1 = Math.max(candidate.rect.y1, bounds.y1);
      candidate.area = Math.max(0.0, candidate.rect.x1 - candidate.rect.x0) * Math.max(0.0, candidate.rect.y1 - candidate.rect.y0);
    }

    return [...candidates.values()].map(({ plane, area, reflectance, batches: onPlane }) => ({ plane, area, reflectance, batches: onPlane }));
  }

  /**
   * The candidates the budget renders: the ones whose screen area times reflectance is largest, and none that covers
   * nothing.
   * @param candidates From {@link PlanarReflections.GatherCandidates}.
   * @param budget How many, see {@link PlanarReflections.Budget}.
   * @returns At most `budget` candidates, the strongest first.
   */
  static SelectPlanes(candidates: readonly PlanarCandidate[], budget: number): PlanarCandidate[] {
    return candidates
      .filter((candidate) => candidate.area > 0.0)
      .sort((a, b) => b.area * b.reflectance - a.area * a.reflectance)
      .slice(0, budget);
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
    PlanarReflections.#pictures.clear();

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

    for (let i = 0; i < chosen.length; i++) {
      const picture = PlanarReflections.#pictureTarget(i, width, height);

      FrameProfiler.begin('mirrored view');
      PlanarReflections.#renderMirroredView(chosen[i], width, height);
      FrameProfiler.end();

      FrameProfiler.begin('compose');
      PlanarReflections.#compose(picture, width, height);
      FrameProfiler.end();

      PlanarReflections.#pictures.set(chosen[i].plane, picture);
    }

    // the view's own marking, for the passes that follow; the probe lists were bound for the mirrored views
    Visibility.oldviewleaf = null;
    Visibility.MarkLeafs();
    EnvProbes.resetBinds();
    PlanarReflections.#entities.length = 0;

    RenderTarget.bindOutput(output);
    gl.viewport(viewport[0], viewport[1], viewport[2], viewport[3]);
  }

  /**
   * Gives the `turbulent` program the picture of a plane for its next draw, or none.
   * @param program The program in use.
   * @param plane The plane the draw's surfaces lie on, `null` for one that has none (a brush entity's liquid).
   */
  static bind(program: GLProgramInfo, plane: Plane | null): void {
    const picture = plane !== null ? PlanarReflections.#pictures.get(plane) ?? null : null;

    gl.uniform1i(program.uPlanarReflectionDebug!, rendererCvars.planarReflectionsDebug.value === 1 ? 1 : 0);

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
    PlanarReflections.#pictures.clear();
    PlanarReflections.#entities.length = 0;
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

    PlanarReflections.Forget();
  }

  /**
   * The planes this frame renders: none while a pass that has to be on is off (`r_drawturbulents`, `r_envprobe`, which
   * liquid reflections need), the budget is 0 or the view is under a liquid.
   * @param budget What {@link PlanarReflections.Budget} allows.
   * @returns The candidates to render, strongest first.
   */
  static #choosePlanes(budget: number): PlanarCandidate[] {
    const worldmodel = clientRuntimeState.worldmodel;
    const brushRenderer = modelRendererRegistry.getRendererForModelClass(BrushModel) as BrushModelRenderer | null;

    if (budget === 0 || worldmodel === null || brushRenderer === null
      || rendererCvars.drawturbulents.value === 0 || rendererCvars.envProbe.value === 0
      || PlanarReflections.#viewUnderLiquid(worldmodel)) {
      return [];
    }

    const visible = brushRenderer.getWorldTurbulentChains(worldmodel, Camera.refdef.vieworg);
    const candidates = PlanarReflections.GatherCandidates(
      visible.map((item) => item.batch),
      Camera.refdef.vieworg,
      (batch) => brushRenderer.reflectionOfWorldTurbulentChain(worldmodel, batch),
      (batch, out) => { Camera.ScreenBounds(batch.mins, batch.maxs, out); },
    );

    return PlanarReflections.SelectPlanes(candidates, budget);
  }

  /**
   * Whether the view leaf is in a liquid, as `Visibility.MarkLeafs` tells it. From under the water the surface keeps its
   * probe (Design I.1 of `plans/reflections-rework.md`): its underside has a plane of its own that faces the eye there,
   * and the mirrored view would show the water's inside without the fog that hides it.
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
      Visibility.MarkRevealed(PlanarReflections.#visibilityOf(clientRuntimeState.worldmodel!, candidate.batches));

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
   * Joins the scene target's color and glow into a picture (`planar-compose.frag`).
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

    // the pass leaves sampling to the liquids: the scene target is drawn into again for the next plane
    DefaultTextures.null_texture.bind(program.tColor!);
    DefaultTextures.null_texture.bind(program.tEmissive!);
    DefaultTextures.null_texture.bind(program.tDepth!);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
  }

  /**
   * What a mirror sees: the PVS of every leaf that lists one of its visible batches, the leafs on both sides of the
   * surface (what is behind it is clipped). Not the PVS of the mirrored eye, which is mostly in rock, nor of the view
   * leaf, which misses what only the surface sees.
   * @param worldmodel The map.
   * @param batches The visible batches on the plane.
   * @returns The union of their leafs' PVS.
   */
  static #visibilityOf(worldmodel: BrushModel, batches: readonly WorldSurfaceBatch[]): VisibilityData {
    const vis = new VisibilityData(worldmodel);
    const seen = new Set<number>();

    for (const batch of batches) {
      for (const leaf of batch.leafs) {
        if (seen.has(leaf)) {
          continue;
        }

        seen.add(leaf);
        vis.mergeFrom(worldmodel.getPvsByLeaf(leaf));
      }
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
        color: [{ storage: 'texture', filter: 'linear', format: EnvProbeBaker.isHDR ? 'rgba16f' : 'rgba8' }],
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

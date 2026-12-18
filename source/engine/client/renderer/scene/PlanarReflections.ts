import type Vector from '../../../../shared/Vector.ts';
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

/**
 * Most planes `r_planar_reflections` lets a frame choose, each a view of the opaque scene. One more may keep its
 * picture while it fades out (`PlanarReflections.AdvanceFades`).
 */
export const MAX_PLANAR_REFLECTIONS = 4;

/** How long a plane's picture takes to fade in when it gets the picture, and out when it loses it in view, in seconds. */
export const PLANAR_FADE_SECONDS = 0.3;

/**
 * How much a plane that had the picture last frame outranks the others for the budget: a challenger has to be this
 * many times stronger to take it, so two planes of about the same strength do not swap it back and forth.
 */
export const PLANAR_HOLD_ADVANTAGE = 1.5;

/** The share of `r_planar_reflections_distance` at which the picture begins to fade to the probe. */
const FADE_START_SHARE = 0.75;

/** The longest time step a fade takes in one frame, in seconds: after a hitch or a pause of the render it goes on. */
const MAX_FADE_STEP = 0.1;

/**
 * A fade range that never fades, for `r_planar_reflections_distance` 0: farther than any map reaches, and start below
 * end, which the shader's smoothstep needs.
 */
const NO_FADE: PlanarFadeRange = { start: 1e6, end: 2e6 };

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
 * `mirrorDistort` key, of the world or of a brush entity (`BrushModelRenderer.collectPlanarSurfaces`).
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

  /**
   * How far from the eye the farthest corner of the box of any of its surfaces is, those beyond the fade's end included:
   * nearer than where the fade starts, the picture is all of the plane's reflection ({@link PlanarReflections.pictureCovers}).
   */
  readonly farthest: number;

  /** Share of the view the screen rectangle around its visible surfaces covers, 0 to 1. */
  area: number;

  /** The strongest reflectance (F0) of its visible surfaces. */
  reflectance: number;

  /** The leafs its visible surfaces lie in, each once. */
  readonly leafs: number[];

  /** The boxes of its visible surfaces. */
  readonly boxes: OcclusionBox[];
}

/** Where a picture fades to the probe, in units from the eye: whole up to `start`, gone from `end` on. */
export interface PlanarFadeRange {
  readonly start: number;
  readonly end: number;
}

/** A plane that has a picture this frame, and how much of its reflection the picture is. */
export interface PlanarFade {
  /** The candidate of the plane this frame: its plane (a brush entity's is a new object every frame) and its leafs. */
  candidate: PlanarCandidate;

  /** How much of its reflection the picture is, 0 to 1: rising while the budget chooses the plane, falling otherwise. */
  weight: number;

  /** Whether the budget chose the plane this frame; one that is not fades out, still in view. */
  chosen: boolean;
}

/**
 * Planar reflections (`plans/reflections-rework.md`, Design I): a liquid, and a mirror or glass whose material has the
 * `mirrorDistort` key, reflects a picture of the scene mirrored about its plane instead of its probe
 * (`include/planar-reflection.glsl`). The probe stays where the picture has nothing, beyond
 * `r_planar_reflections_distance` (the picture fades to it over the last quarter before it), and on every plane the
 * budget leaves out; screen-space reflections refine the probe's share where they meet what is on screen, not the
 * picture (the forward march of `turbulent.frag` and `brush-refract.frag`, the screen pass over opaque mirrors).
 *
 * Once a frame, after the view's visibility and before its opaque pass ({@link PlanarReflections.Render}): the
 * surfaces in view that may reflect and are nearer than the distance are grouped by plane (their batches and chains lie
 * on one plane each, a brush entity's moved with it), the eye has to be in front of it, and the planes that cover most
 * of the screen times their reflectance get the `r_planar_reflections` pictures, but none the opaque scene hides: after
 * the opaque pass the boxes of every candidate's surfaces are drawn in an occlusion query, read a frame or more later
 * ({@link PlanarReflections.TestOcclusion}, `PlanarOcclusion`). A plane that has the picture keeps it until another
 * clearly outscores it, and a picture fades in and out ({@link PlanarReflections.AdvanceFades}): the plane that lost it
 * keeps it while it fades, if it stays in view. For each, the camera is mirrored about the plane
 * (`Camera.BeginMirror`: the plane is the near plane, so nothing behind the mirror shows), the leafs the surfaces' own
 * leafs see are marked, and what a probe bake draws is drawn (`R.RenderMirroredScene`: the sky, the opaque world and
 * entities, the player's own body), then the sprites, blended, at `r_refractreflect_scale` of the scene's size, then
 * joined with its glow into one picture (`planar-compose.frag`), mipmapped while `r_planar_reflections_blur` is on (each level from the one below
 * with the bloom's 13-tap downsample, level 1 weighted by brightness): a surface then reads it at the level of its roughness, the
 * cone the screen march blurs what it hits with, and level 0 otherwise. A draw finds the picture of its plane by the
 * plane's equation ({@link PlanarReflections.bind}).
 */
export default class PlanarReflections {
  /** Whether a mirrored view is being drawn right now. */
  static #rendering = false;

  /** What a mirrored view is drawn into: color, emissive and depth, at the pictures' size. */
  static #sceneTarget: RenderTarget | null = null;

  /** The pictures, one per plane the budget allows and one for a plane that fades out, kept across frames. */
  static readonly #pictureTargets: RenderTarget[] = [];

  /** Where a level of a picture is copied in while `r_planar_reflections_blur` is on: colorless, the level is attached to it. */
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
  static #fadeRange: PlanarFadeRange = NO_FADE;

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
   * of. A surface whose box is entirely beyond `maxDistance` (where its picture has faded to the probe) adds nothing
   * but its distance, and a plane all of whose surfaces are is no candidate.
   * @param surfaces The surfaces in view that may reflect a picture of their plane.
   * @param eye Where the eye is.
   * @param maxDistance Where the picture has faded out, units from the eye (`PlanarFadeRange.end`).
   * @returns One candidate per plane, in the order their first surface came.
   */
  static GatherCandidates(surfaces: Iterable<PlanarSurface>, eye: Vector, maxDistance: number = Infinity): PlanarCandidate[] {
    const candidates: (PlanarCandidate & { farthest: number; near: boolean; readonly rect: ScreenRect })[] = [];

    for (const surface of surfaces) {
      const { plane, reflectance, rect } = surface;

      if (reflectance <= 0.0 || plane.normal.dot(eye) - plane.dist <= MIN_EYE_DISTANCE) {
        continue;
      }

      let candidate = candidates.find((existing) => PlanarReflections.SamePlane(existing.plane, plane));

      if (candidate === undefined) {
        candidate = { plane, farthest: 0.0, near: false, area: 0.0, reflectance: 0.0, leafs: [], boxes: [], rect: { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity } };
        candidates.push(candidate);
      }

      candidate.farthest = Math.max(candidate.farthest, PlanarReflections.#farthestOfBox(eye, surface.mins, surface.maxs));

      if (PlanarReflections.#nearestOfBox(eye, surface.mins, surface.maxs) >= maxDistance) {
        continue;
      }

      candidate.near = true;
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

    return candidates
      .filter((candidate) => candidate.near)
      .map(({ plane, farthest, area, reflectance, leafs, boxes }) => ({ plane, farthest, area, reflectance, leafs, boxes }));
  }

  /**
   * How far from a point the nearest point of a box is: where a surface in it may start to reflect its picture.
   * @returns Units, 0 inside it.
   */
  static #nearestOfBox(point: Vector, mins: Vector, maxs: Vector): number {
    const x = Math.max(mins[0] - point[0], 0.0, point[0] - maxs[0]);
    const y = Math.max(mins[1] - point[1], 0.0, point[1] - maxs[1]);
    const z = Math.max(mins[2] - point[2], 0.0, point[2] - maxs[2]);

    return Math.sqrt(x * x + y * y + z * z);
  }

  /**
   * How far from a point the farthest corner of a box is: up to where a surface in it may reflect its picture.
   * @returns Units.
   */
  static #farthestOfBox(point: Vector, mins: Vector, maxs: Vector): number {
    const x = Math.max(point[0] - mins[0], maxs[0] - point[0]);
    const y = Math.max(point[1] - mins[1], maxs[1] - point[1]);
    const z = Math.max(point[2] - mins[2], maxs[2] - point[2]);

    return Math.sqrt(x * x + y * y + z * z);
  }

  /**
   * The candidates the budget renders: the ones whose screen area times reflectance is largest, none that covers
   * nothing and none the opaque scene hides. A plane that had the picture last frame counts
   * {@link PLANAR_HOLD_ADVANTAGE} times as strong.
   * @param candidates From {@link PlanarReflections.GatherCandidates}.
   * @param budget How many, see {@link PlanarReflections.Budget}.
   * @param isHidden Whether a plane is hidden, by the last answer of its occlusion query (`PlanarOcclusion.IsHidden`).
   * @param isHeld Whether the budget chose a plane last frame.
   * @returns At most `budget` candidates, the strongest first.
   */
  static SelectPlanes(candidates: readonly PlanarCandidate[], budget: number, isHidden: (plane: Plane) => boolean = () => false, isHeld: (plane: Plane) => boolean = () => false): PlanarCandidate[] {
    const score = (candidate: PlanarCandidate): number => candidate.area * candidate.reflectance * (isHeld(candidate.plane) ? PLANAR_HOLD_ADVANTAGE : 1.0);

    return candidates
      .filter((candidate) => candidate.area > 0.0 && !isHidden(candidate.plane))
      .sort((a, b) => score(b) - score(a))
      .slice(0, budget);
  }

  /**
   * Moves the fades of the planes on by a frame. A plane the budget chooses fades in over {@link PLANAR_FADE_SECONDS}
   * (from nothing when it is new); one it no longer chooses fades out over as long, keeping its picture meanwhile, as
   * long as it is still in view. One that left the view (the frustum, an occlusion answer, the distance) has nothing
   * to fade and goes at once.
   * @param fades The fades of the last frame, changed in place: the chosen planes first, then the fading ones, each
   * with this frame's candidate of its plane.
   * @param chosen The candidates the budget chose this frame ({@link PlanarReflections.SelectPlanes}).
   * @param inView The candidates that cover some of the view and are not hidden: a fading plane stays while among them.
   * @param seconds How long the frame took.
   * @param limit The most fades kept, at least the budget: the faintest fading ones go first.
   */
  static AdvanceFades(fades: PlanarFade[], chosen: readonly PlanarCandidate[], inView: readonly PlanarCandidate[], seconds: number, limit: number): void {
    const step = seconds / PLANAR_FADE_SECONDS;

    for (const fade of fades) {
      fade.chosen = false;
    }

    for (const candidate of chosen) {
      let fade = fades.find((existing) => PlanarReflections.SamePlane(existing.candidate.plane, candidate.plane));

      if (fade === undefined) {
        fade = { candidate, weight: 0.0, chosen: true };
        fades.push(fade);
      }

      fade.candidate = candidate;
      fade.chosen = true;
      fade.weight = Math.min(1.0, fade.weight + step);
    }

    for (let index = fades.length - 1; index >= 0; index--) {
      const fade = fades[index];

      if (fade.chosen) {
        continue;
      }

      const candidate = inView.find((existing) => PlanarReflections.SamePlane(existing.plane, fade.candidate.plane));

      fade.weight -= step;

      if (candidate === undefined || fade.weight <= 0.0) {
        fades.splice(index, 1);
        continue;
      }

      fade.candidate = candidate;
    }

    fades.sort((a, b) => Number(b.chosen) - Number(a.chosen) || b.weight - a.weight);
    fades.length = Math.min(fades.length, limit);
  }

  /**
   * Where the pictures fade to the probe, by `r_planar_reflections_distance`.
   * @param value The cvar's value: the distance from the eye at which a surface reflects its probe alone.
   * @returns From the last quarter before it to it; never for 0 or nonsense.
   */
  static FadeRange(value: number): PlanarFadeRange {
    return Number.isFinite(value) && value > 0.0 ? { start: value * FADE_START_SHARE, end: value } : NO_FADE;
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
    const budget = PlanarReflections.Budget(rendererCvars.planarReflections.value);
    // a plane that loses its picture in view keeps it while it fades: one mirrored view over the budget meanwhile
    const limit = budget > 0 ? budget + 1 : 0;
    const fades = PlanarReflections.#fades;

    PlanarReflections.#fadeRange = PlanarReflections.FadeRange(rendererCvars.planarReflectionsDistance.value);
    PlanarReflections.#freeBeyond(limit);
    PlanarReflections.#choosePlanes(budget, limit);

    if (fades.length === 0) {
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
    gl.uniform1f(program.uPlanarReflectionBlur!, PlanarReflections.#blurred() ? 1.0 : 0.0);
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
   * Forgets the pictures of the frame: after a map change, which also leaves the planes they were made for behind.
   */
  static invalidate(): void {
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
   * picture (`plans/reflections-rework.md`, R9a: the march added streaks where the picture shows the mirror image), only
   * over the probe where the picture leaves some to it, so the transparent pass asks for the forward march's picture
   * only for surfaces on a plane that it does not cover.
   * @param plane The plane, world space.
   * @returns True when {@link PlanarReflections.bind} gives a draw on it a picture at its full weight, everywhere nearer
   * than the distance fade.
   */
  static pictureCovers(plane: Plane): boolean {
    const index = PlanarReflections.#fadeOf(plane);

    return index >= 0 && PlanarReflections.Covers(PlanarReflections.#fades[index], PlanarReflections.#fadeRange);
  }

  /**
   * Whether a picture is all of its plane's reflection, see {@link PlanarReflections.pictureCovers}.
   * @param fade The plane's fade.
   * @param range Where pictures fade to the probe with the distance.
   * @returns True when it has faded in and none of the plane's surfaces reaches to where it fades out.
   */
  static Covers(fade: PlanarFade, range: PlanarFadeRange): boolean {
    return fade.weight >= 1.0 && fade.candidate.farthest <= range.start;
  }

  /**
   * Whether surfaces read the pictures blurred by their roughness (`r_planar_reflections_blur`), which needs their mip
   * levels. On by default again since 2026-12-18, when the levels came to be made with the bloom's downsample: with
   * generateMipmap's box they made planar reflections flicker (`plans/reflections-rework.md`, R9a to R9d).
   * @returns True when the pictures are mipmapped and read at the level of a surface's roughness.
   */
  static #blurred(): boolean {
    return rendererCvars.planarReflectionsBlur.value !== 0;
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
      if (PlanarReflections.SamePlane(fades[i].candidate.plane, plane)) {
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
   * Frees the targets.
   */
  static Shutdown(): void {
    PlanarReflections.#sceneTarget?.free();
    PlanarReflections.#levelTarget?.free();
    PlanarReflections.#downsampleTarget?.free();

    for (const target of PlanarReflections.#pictureTargets) {
      target.free();
    }

    PlanarOcclusion.Shutdown();
    PlanarReflections.Forget();
  }

  /**
   * Chooses the planes of this frame and moves their fades on ({@link PlanarReflections.AdvanceFades}): none while
   * `r_envprobe` (which every reflection needs) is off or the budget is 0; no liquid while the view is under one; none
   * the last answer of its occlusion query found hidden, and none all of whose surfaces are beyond the distance fade.
   * Every candidate that covers some of the screen is kept to be asked about after the opaque pass.
   * @param budget What {@link PlanarReflections.Budget} allows.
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

    for (const candidate of PlanarReflections.GatherCandidates(surfaces, Camera.refdef.vieworg, PlanarReflections.#fadeRange.end)) {
      if (candidate.area > 0.0) {
        candidates.push(candidate);
      }
    }

    // do not keep the batches and entities of a map alive after it is gone
    surfaces.length = 0;

    PlanarOcclusion.Collect();

    const isHidden = (plane: Plane): boolean => PlanarOcclusion.IsHidden(plane);
    const isHeld = (plane: Plane): boolean => fades.some((fade) => fade.chosen && PlanarReflections.SamePlane(fade.candidate.plane, plane));
    const chosen = PlanarReflections.SelectPlanes(candidates, budget, isHidden, isHeld);
    const inView = candidates.filter((candidate) => !isHidden(candidate.plane));

    PlanarReflections.AdvanceFades(fades, chosen, inView, seconds, limit);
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
    if (PlanarReflections.#blurred() && picture.maxMipLevel > 0) {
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
   * generateMipmap's 2 × 2 box handed it from one to the next in a step and the blurred reflection pulsed
   * (`plans/reflections-rework.md`, R9d). Each level is drawn into `#downsampleTarget`, reading the one below at its
   * LOD, and copied into the picture. Leaves every level sampled.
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
    // them: 2.3 ms more in the mirrored views and 3.5 more in the scene at hw_doom's panes (R9d).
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
    const vis = new VisibilityData(worldmodel);

    for (const leaf of leafs) {
      vis.mergeFrom(worldmodel.getPvsByLeaf(leaf));
    }

    return vis;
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
